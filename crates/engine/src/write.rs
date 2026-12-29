use std::fs::{self, File};
use std::io::Write;
use std::path::Path;

use rusqlite::Connection;
use tempfile::NamedTempFile;

use crate::diff::{Project, Target};
use crate::recovery::{self, Outcome};
use crate::{Result, fingerprint, source};

const CHANGED: &str = "The file changed. Review the latest source before restoring.";
const STALE_UNDO: &str = "The file changed since restore. Undo would overwrite newer edits.";

// Serialize Pentomi writers across Vite processes, even while replacing the source inode.
// Other editors don't take this lock, so always check the live bytes again before rename.
fn lock_project(conn: &Connection) -> Result<File> {
    let db = conn
        .path()
        .filter(|p| !p.is_empty())
        .ok_or("No local recovery database")?;
    let lock = File::options()
        .create(true)
        .append(true)
        .open(Path::new(db).with_file_name("restore.lock"))?;
    lock.try_lock()
        .map_err(|_| "Another Pentomi write is in progress. Try again.")?;
    Ok(lock)
}

#[derive(Default)]
pub struct UndoStatus {
    pub id: Option<String>,
    pub target: Option<String>,
    pub depth: i64,
    pub stale: bool,
}

// The lock holder is the only process allowed to settle a pending write.
// Recover metadata only. Never replay a write against the developer's file.
fn reconcile(conn: &mut Connection, file: &str, code: &str) -> Result<()> {
    let Some(pending) = recovery::pending(conn, file)? else {
        return Ok(());
    };
    let hash = fingerprint(code.as_bytes());
    let styles;
    let outcome = if hash == pending.before {
        Outcome::Unchanged
    } else if hash == pending.after {
        styles = source::styles(code, &[pending.component])?;
        Outcome::Applied(&hash, &styles)
    } else {
        Outcome::Diverged
    };
    recovery::finish(conn, file, outcome)?;
    Ok(())
}

impl Project {
    pub fn undo_status(&self, conn: &mut Connection, file: &str, name: &str) -> Result<UndoStatus> {
        if recovery::pending(conn, file)?.is_some() {
            // A second server may be mid-write. Never hand out a provisional
            // token or discard a copy while the publisher still holds the lock.
            let Ok(_lock) = lock_project(conn) else {
                return Ok(UndoStatus::default());
            };
            reconcile(conn, file, &self.read_source(file)?)?;
        }
        let Some(point) = recovery::top(conn, file)? else {
            return Ok(UndoStatus::default());
        };
        let stale = !self
            .read_source(file)
            .is_ok_and(|s| fingerprint(s.as_bytes()) == point.restored_hash);
        Ok(UndoStatus {
            id: (!stale && point.component == name).then_some(point.id),
            target: Some(point.component),
            depth: point.depth,
            stale,
        })
    }

    pub fn restore(
        &self,
        conn: &mut Connection,
        target_id: &str,
        version_id: i64,
        reviewed: &str,
    ) -> Result<String> {
        let _lock = lock_project(conn)?;
        let target = self.target(target_id)?;
        let original = self.read_source(&target.file)?;
        reconcile(conn, &target.file, &original)?;
        if fingerprint(original.as_bytes()) != reviewed {
            return Err(CHANGED.into());
        }
        let (_, proposed) = target.proposal(conn, version_id, &original)?;
        let after = fingerprint(proposed.as_bytes());
        let id = recovery::backup(
            conn,
            &target.file,
            &target.name,
            &original,
            reviewed,
            &after,
        )?;
        if let Err(error) = self.replace(&target.file, &original, &proposed, CHANGED) {
            recovery::finish(conn, &target.file, Outcome::Unchanged)?;
            return Err(error);
        }
        self.verify(conn, target, &proposed)?;
        Ok(id)
    }

    pub fn undo(&self, conn: &mut Connection, target_id: &str, undo_id: &str) -> Result<()> {
        let _lock = lock_project(conn)?;
        let target = self.target(target_id)?;
        let current = self.read_source(&target.file)?;
        reconcile(conn, &target.file, &current)?;
        let copy = recovery::copy(conn, &target.file, &target.name, undo_id)?
            .ok_or("This restore is no longer available to undo.")?;
        if fingerprint(current.as_bytes()) != copy.restored_hash {
            return Err(STALE_UNDO.into());
        }
        // Even a damaged recovery copy must never change anything outside the literal.
        let live = target.locate(&current)?;
        let old = target.locate(&copy.original)?;
        if fingerprint(copy.original.as_bytes()) != copy.original_hash
            || current[..live.start] != copy.original[..old.start]
            || current[live.end..] != copy.original[old.end..]
        {
            return Err("Cannot verify the saved recovery copy.".into());
        }
        recovery::begin_undo(conn, &target.file, undo_id)?;
        if let Err(error) = self.replace(&target.file, &current, &copy.original, STALE_UNDO) {
            recovery::finish(conn, &target.file, Outcome::Unchanged)?;
            return Err(error);
        }
        self.verify(conn, target, &copy.original)
    }

    fn replace(&self, file: &str, expected: &str, next: &str, stale: &str) -> Result<()> {
        let path = self.source_path(file)?;
        let metadata = fs::metadata(&path)?;
        if metadata.permissions().readonly() {
            return Err("The source file is read-only.".into());
        }
        #[cfg(unix)]
        if std::os::unix::fs::MetadataExt::nlink(&metadata) != 1 {
            return Err("Cannot safely replace a hard-linked source file.".into());
        }
        // Stage on the same filesystem. A failed write or full disk leaves the live file intact.
        let mut stage = NamedTempFile::new_in(path.parent().ok_or("Missing source directory")?)?;
        stage.write_all(next.as_bytes())?;
        stage.as_file().set_permissions(metadata.permissions())?;
        stage.as_file().sync_all()?;
        if self.read_source(file)? != expected {
            return Err(stale.into());
        }
        stage.persist(path).map_err(|e| e.error)?;
        Ok(())
    }

    fn verify(&self, conn: &mut Connection, target: &Target, expected: &str) -> Result<()> {
        // After rename, never roll back over an intervening editor save.
        let code = self.read_source(&target.file)?;
        if code != expected {
            return Err(
                "The file changed immediately after writing. Check the latest source.".into(),
            );
        }
        let styles = source::styles(&code, std::slice::from_ref(&target.name))?;
        let hash = fingerprint(code.as_bytes());
        recovery::finish(conn, &target.file, Outcome::Applied(&hash, &styles)).map_err(
            |_| "Source updated, but local history could not be saved. Check available storage.",
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history;

    const FILE: &str = "Player.tsx";
    const REGISTRY: &str = r#"{"play":{"file":"Player.tsx","name":"PlayButton"}}"#;
    const CURRENT: &str = r#"function PlayButton() { return <button className="square" /> }"#;

    fn seed(conn: &mut Connection, code: &str) -> Result<i64> {
        let styles = source::styles(code, &["PlayButton".into()])?;
        history::record(conn, FILE, &fingerprint(code.as_bytes()), &styles)?;
        Ok(history::versions(conn, FILE, "PlayButton")?
            .last()
            .unwrap()
            .id)
    }

    #[test]
    fn opens_a_legacy_single_point_and_extends_it_without_losing_the_original() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let db = root.join("history.sqlite3");
        let legacy = Connection::open(&db)?;
        legacy.execute_batch(
            "CREATE TABLE recovery (
                id INTEGER PRIMARY KEY,
                undo_id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))),
                file TEXT NOT NULL, component TEXT NOT NULL, original TEXT NOT NULL,
                original_hash TEXT NOT NULL, restored_hash TEXT NOT NULL
            )",
        )?;
        let old = CURRENT.replace("square", "round");
        let original = fingerprint(CURRENT.as_bytes());
        let published = fingerprint(old.as_bytes());
        let id: String = legacy.query_row(
            "INSERT INTO recovery (file,component,original,original_hash,restored_hash)
             VALUES (?1,'PlayButton',?2,?3,?4) RETURNING undo_id",
            rusqlite::params![FILE, CURRENT, original, published],
            |row| row.get(0),
        )?;
        drop(legacy);
        fs::write(root.join(FILE), &old)?;
        let project = Project::new(root.clone(), REGISTRY)?;
        let mut conn = history::open(&db)?;
        let undo = project.undo_status(&mut conn, FILE, "PlayButton")?;
        assert_eq!(undo.id.as_ref(), Some(&id));
        let next = seed(&mut conn, &CURRENT.replace("square", "pill"))?;
        let newer = project.restore(&mut conn, "play", next, &published)?;
        project.undo(&mut conn, "play", &newer)?;
        let refreshed = project
            .undo_status(&mut conn, FILE, "PlayButton")?
            .id
            .unwrap();
        assert_ne!(id, refreshed);
        project.undo(&mut conn, "play", &refreshed)?;
        assert_eq!(fs::read_to_string(root.join(FILE))?, CURRENT);
        Ok(())
    }

    #[test]
    fn interrupted_restore_and_undo_settle_by_live_bytes_without_replaying_writes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let db = root.join("history.sqlite3");
        let path = root.join(FILE);
        let project = Project::new(root, REGISTRY)?;
        let mut conn = history::open(&db)?;
        fs::write(&path, CURRENT)?;
        let round = CURRENT.replace("square", "round");
        let pill = CURRENT.replace("square", "pill");
        let first = seed(&mut conn, &round)?;
        let second = seed(&mut conn, &pill)?;
        seed(&mut conn, CURRENT)?;
        let first_id =
            project.restore(&mut conn, "play", first, &fingerprint(CURRENT.as_bytes()))?;
        let before = fingerprint(round.as_bytes());
        let after = fingerprint(pill.as_bytes());

        // Drop the publisher after the backup commit, before rename. Neither
        // another server nor restart should surface the unpublished backup.
        let lock = lock_project(&conn)?;
        recovery::backup(&mut conn, FILE, "PlayButton", &round, &before, &after)?;
        let mut observer = history::open(&db)?;
        assert!(
            project
                .undo_status(&mut observer, FILE, "PlayButton")?
                .id
                .is_none()
        );
        assert!(recovery::pending(&observer, FILE)?.is_some());
        drop(conn);
        drop(lock);
        let undo = project.undo_status(&mut observer, FILE, "PlayButton")?;
        assert_eq!(undo.id.as_ref(), Some(&first_id));
        assert_eq!(undo.depth, 1);
        assert_eq!(fs::read_to_string(&path)?, round);

        // Abort the final database transaction after the real atomic rename.
        // The TEMP trigger disappears with the connection, as in a restart.
        let fail_finish = "CREATE TEMP TRIGGER interrupted BEFORE DELETE ON pending_write
            BEGIN SELECT RAISE(ABORT, 'simulated interruption'); END;";
        observer.execute_batch(fail_finish)?;
        assert!(
            project
                .restore(&mut observer, "play", second, &before)
                .is_err()
        );
        assert_eq!(fs::read_to_string(&path)?, pill);
        drop(observer);
        let mut conn = history::open(&db)?;
        let undo = project.undo_status(&mut conn, FILE, "PlayButton")?;
        assert_eq!(undo.depth, 2);
        assert_eq!(history::versions(&conn, FILE, "PlayButton")?.len(), 5);
        let second_id = undo.id.unwrap();

        // An interrupted undo before rename leaves the same undo available.
        recovery::begin_undo(&conn, FILE, &second_id)?;
        drop(conn);
        let mut conn = history::open(&db)?;
        assert_eq!(
            project
                .undo_status(&mut conn, FILE, "PlayButton")?
                .id
                .as_ref(),
            Some(&second_id)
        );
        assert_eq!(fs::read_to_string(&path)?, pill);

        // After rename, consume the point just once and rekey its predecessor.
        conn.execute_batch(fail_finish)?;
        assert!(project.undo(&mut conn, "play", &second_id).is_err());
        assert_eq!(fs::read_to_string(&path)?, round);
        drop(conn);
        let mut conn = history::open(&db)?;
        assert!(project.undo(&mut conn, "play", &second_id).is_err());
        assert!(project.undo(&mut conn, "play", &first_id).is_err());
        let remaining = project.undo_status(&mut conn, FILE, "PlayButton")?;
        assert_eq!(remaining.depth, 1);
        assert_eq!(history::versions(&conn, FILE, "PlayButton")?.len(), 6);
        project.undo(&mut conn, "play", &remaining.id.unwrap())?;
        assert_eq!(fs::read_to_string(&path)?, CURRENT);
        Ok(())
    }

    #[test]
    fn an_editor_save_after_interruption_is_never_overwritten() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let project = Project::new(root.clone(), REGISTRY)?;
        let mut conn = history::open(&root.join("history.sqlite3"))?;
        let before = fingerprint(CURRENT.as_bytes());
        let next = CURRENT.replace("square", "round");
        let after = fingerprint(next.as_bytes());
        let id = recovery::backup(&mut conn, FILE, "PlayButton", CURRENT, &before, &after)?;
        let divergent = format!("// intervening edit\n{next}");
        fs::write(root.join(FILE), &divergent)?;
        let info = project.undo_status(&mut conn, FILE, "PlayButton")?;
        assert!(info.stale && info.id.is_none());
        assert!(project.undo(&mut conn, "play", &id).is_err());
        assert_eq!(fs::read_to_string(root.join(FILE))?, divergent);
        assert!(history::versions(&conn, FILE, "PlayButton")?.is_empty());
        Ok(())
    }

    #[test]
    fn concurrent_writers_cannot_both_publish_the_same_reviewed_file() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let db = root.join("history.sqlite3");
        let project = Project::new(root.clone(), REGISTRY)?;
        let mut conn = history::open(&db)?;
        let mut other = history::open(&db)?;
        let first = seed(&mut conn, &CURRENT.replace("square", "round"))?;
        let second = seed(&mut conn, &CURRENT.replace("square", "pill"))?;
        fs::write(root.join(FILE), CURRENT)?;
        let hash = fingerprint(CURRENT.as_bytes());
        let gate = std::sync::Barrier::new(2);
        let publish = |conn: &mut Connection, version| {
            gate.wait();
            project.restore(conn, "play", version, &hash).is_ok()
        };
        std::thread::scope(|scope| {
            let a = scope.spawn(|| publish(&mut conn, first));
            let b = publish(&mut other, second);
            assert_ne!(a.join().unwrap(), b);
        });
        let info = project.undo_status(&mut conn, FILE, "PlayButton")?;
        assert_eq!(info.depth, 1);
        project.undo(&mut conn, "play", &info.id.unwrap())?;
        assert_eq!(fs::read_to_string(root.join(FILE))?, CURRENT);
        Ok(())
    }

    #[test]
    fn failed_recovery_or_another_writer_stops_before_publication() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let project = Project::new(root.clone(), REGISTRY)?;
        let mut conn = history::open(&root.join("history.sqlite3"))?;
        fs::write(root.join(FILE), CURRENT)?;
        let old = CURRENT.replace("square", "round");
        let styles = source::styles(&old, &["PlayButton".into()])?;
        history::record(&mut conn, FILE, &fingerprint(old.as_bytes()), &styles)?;
        let version = history::versions(&conn, FILE, "PlayButton")?[0].id;
        let hash = fingerprint(CURRENT.as_bytes());
        let lock = lock_project(&conn)?;
        assert!(project.restore(&mut conn, "play", version, &hash).is_err());
        drop(lock);

        conn.execute_batch("PRAGMA query_only = ON")?;
        assert!(project.restore(&mut conn, "play", version, &hash).is_err());
        assert_eq!(fs::read_to_string(root.join(FILE))?, CURRENT);
        assert!(recovery::top(&conn, FILE)?.is_none());

        conn.execute_batch("PRAGMA query_only = OFF")?;
        let id = project.restore(&mut conn, "play", version, &hash)?;
        let unrelated = format!("// extra bytes\n{CURRENT}");
        conn.execute(
            "UPDATE recovery SET original = ?1, original_hash = ?2",
            rusqlite::params![unrelated, fingerprint(unrelated.as_bytes())],
        )?;
        assert!(project.undo(&mut conn, "play", &id).is_err());
        assert_eq!(fs::read_to_string(root.join(FILE))?, old);
        Ok(())
    }

    #[test]
    fn last_check_preserves_an_editor_save_and_cleans_up_staging() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let project = Project::new(root.clone(), REGISTRY)?;
        let updated = format!("// concurrent edit\n{CURRENT}");
        fs::write(root.join(FILE), &updated)?;
        let result = project.replace(FILE, CURRENT, &CURRENT.replace("square", "round"), CHANGED);
        assert_eq!(result.unwrap_err().to_string(), CHANGED);
        assert_eq!(fs::read_to_string(root.join(FILE))?, updated);
        assert_eq!(fs::read_dir(root)?.count(), 1);
        Ok(())
    }
}
