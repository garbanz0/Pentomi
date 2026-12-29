use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension, Result, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

use crate::source::Style;

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Commit {
    pub hash: String,
    pub date: i64,
    pub author: String,
    pub subject: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub id: i64,
    pub class_name: String,
    pub saved_at: i64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub imported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git: Option<Commit>,
}

// Migrate unversioned libraries in place. Keep all existing IDs, gallery
// references and recovery rows, including a pending write after a crash.
pub fn open(path: &Path) -> Result<Connection> {
    let mut conn = Connection::open(path)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;")?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    match tx.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))? {
        0 => tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS versions (
            id INTEGER PRIMARY KEY,
            file TEXT NOT NULL,
            component TEXT NOT NULL,
            class_name TEXT NOT NULL,
            fingerprint TEXT NOT NULL,
            saved_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
        );
        CREATE INDEX IF NOT EXISTS timeline ON versions(file, component, id);
        CREATE TABLE IF NOT EXISTS recovery (
            id INTEGER PRIMARY KEY,
            undo_id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))),
            file TEXT NOT NULL,
            component TEXT NOT NULL,
            original TEXT NOT NULL,
            original_hash TEXT NOT NULL,
            restored_hash TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS recovery_stack ON recovery(file, id);
        CREATE TABLE IF NOT EXISTS pending_write (
            file TEXT PRIMARY KEY,
            undo_id TEXT NOT NULL REFERENCES recovery(undo_id) ON DELETE CASCADE,
            undoing INTEGER NOT NULL
        );
        CREATE TABLE git_state (
            singleton INTEGER PRIMARY KEY CHECK(singleton=1), head TEXT NOT NULL, branch TEXT
        );
        CREATE TABLE git_commits (
            hash TEXT PRIMARY KEY, committed_at INTEGER NOT NULL, author TEXT NOT NULL, subject TEXT NOT NULL
        ) WITHOUT ROWID;
        CREATE TABLE git_links (
            version_id INTEGER PRIMARY KEY REFERENCES versions(id),
            commit_hash TEXT NOT NULL REFERENCES git_commits(hash),
            before_id INTEGER REFERENCES versions(id), position INTEGER NOT NULL
        );
        CREATE INDEX git_position ON git_links(position);
        CREATE VIEW version_timeline AS
            SELECT v.*, g.before_id, g.position, g.commit_hash, c.author, c.subject, c.committed_at,
                   COALESCE(g.before_id,v.id) AS anchor
            FROM versions v LEFT JOIN git_links g ON g.version_id=v.id
            LEFT JOIN git_commits c ON c.hash=g.commit_hash;
        CREATE VIEW git_status AS
            SELECT head, branch,
                (SELECT count(*) FROM git_links WHERE before_id IS NOT NULL) AS imported,
                (SELECT count(*) FROM git_links WHERE before_id IS NULL) AS linked
            FROM git_state;
        CREATE TABLE version_floor (reserved INTEGER NOT NULL);
        INSERT INTO version_floor VALUES (0);
        PRAGMA user_version=1;",
        )?,
        1 => {}
        _ => return Err(rusqlite::Error::InvalidQuery),
    }
    tx.commit()?;
    Ok(conn)
}

pub fn record(
    conn: &mut Connection,
    file: &str,
    fingerprint: &str,
    styles: &[Style],
) -> Result<()> {
    // Lock before comparing with the latest save so two dev servers cannot
    // record the same change twice. Commit all roots from one file together.
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    append(&tx, file, fingerprint, styles)?;
    tx.commit()
}

pub(crate) fn append(
    conn: &Connection,
    file: &str,
    fingerprint: &str,
    styles: &[Style],
) -> Result<()> {
    let mut insert = conn.prepare(
        "INSERT INTO versions (id, file, component, class_name, fingerprint)
         SELECT MAX(COALESCE((SELECT MAX(id) FROM versions),0),reserved)+1, ?1, ?2, ?3, ?4
         FROM version_floor WHERE ?3 IS NOT (
             SELECT class_name FROM versions LEFT JOIN git_links ON version_id=id
             WHERE file = ?1 AND component = ?2 AND before_id IS NULL
             ORDER BY id DESC LIMIT 1
         )",
    )?;
    for style in styles {
        insert.execute(params![file, style.name, style.class_name, fingerprint])?;
    }
    Ok(())
}

pub fn counts(conn: &Connection, file: &str) -> Result<BTreeMap<String, i64>> {
    let mut query = conn
        .prepare("SELECT component, COUNT(*) FROM versions WHERE file = ?1 GROUP BY component")?;
    query
        .query_map([file], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect()
}

pub fn timeline(
    conn: &Connection,
    file: &str,
    name: &str,
    include_git: bool,
) -> Result<Vec<Version>> {
    // Only an explicit inspection needs commit text. A matching live save
    // keeps its own saved_at even though the linked commit has another date.
    let mut query = conn.prepare(
        "SELECT id, class_name, saved_at, before_id IS NOT NULL, c.hash, c.committed_at, c.author, c.subject
         FROM versions LEFT JOIN git_links ON version_id=id
         LEFT JOIN git_commits c ON ?3 AND c.hash=commit_hash
         WHERE file = ?1 AND component = ?2 ORDER BY COALESCE(before_id,id), (before_id IS NULL), position, id",
    )?;
    query
        .query_map(params![file, name, include_git], |row| {
            let git = match row.get(4)? {
                Some(hash) => Some(Commit {
                    hash,
                    date: row.get(5)?,
                    author: row.get(6)?,
                    subject: row.get(7)?,
                }),
                None => None,
            };
            Ok(Version {
                id: row.get(0)?,
                class_name: row.get(1)?,
                saved_at: row.get(2)?,
                imported: row.get(3)?,
                git,
            })
        })?
        .collect()
}

#[cfg(test)]
pub fn versions(conn: &Connection, file: &str, name: &str) -> Result<Vec<Version>> {
    timeline(conn, file, name, false)
}

// A row ID alone never authorizes restoring a different component or file.
pub fn saved_class(conn: &Connection, file: &str, name: &str, id: i64) -> Result<Option<String>> {
    conn.query_row(
        "SELECT class_name FROM versions WHERE file = ?1 AND component = ?2 AND id = ?3",
        params![file, name, id],
        |row| row.get(0),
    )
    .optional()
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = "src/Player.tsx";

    fn style(name: &str, classes: &str) -> Style {
        Style {
            name: name.into(),
            class_name: classes.into(),
        }
    }

    fn classes(conn: &Connection, file: &str, name: &str) -> Vec<String> {
        versions(conn, file, name)
            .unwrap()
            .into_iter()
            .map(|v| v.class_name)
            .collect()
    }

    #[test]
    fn keeps_independent_timelines_and_reversions_across_restarts() -> Result<()> {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.sqlite3");
        let mut conn = open(&path)?;
        let save = |button, art| [style("PlayButton", button), style("AlbumArt", art)];
        record(&mut conn, FILE, "initial", &save("round", "square"))?;
        record(&mut conn, FILE, "initial", &save("round", "square"))?;
        record(&mut conn, FILE, "handler", &save("round", "square"))?;
        record(&mut conn, FILE, "button", &save("pill", "square"))?;
        record(&mut conn, FILE, "cover", &save("pill", "circle"))?;
        record(&mut conn, FILE, "revert", &save("round", "circle"))?;
        drop(conn);

        let mut conn = open(&path)?;
        record(&mut conn, FILE, "revert", &save("round", "circle"))?;
        assert_eq!(
            counts(&conn, FILE)?,
            BTreeMap::from([("PlayButton".into(), 3), ("AlbumArt".into(), 2)])
        );
        assert_eq!(
            classes(&conn, FILE, "PlayButton"),
            ["round", "pill", "round"]
        );
        assert_eq!(classes(&conn, FILE, "AlbumArt"), ["square", "circle"]);
        let rows = versions(&conn, FILE, "PlayButton")?;
        assert!(rows.windows(2).all(|pair| pair[0].id < pair[1].id));
        assert!(rows.iter().all(|v| v.saved_at > 1_000_000_000_000));
        let hash: String = conn.query_row(
            "SELECT fingerprint FROM versions WHERE id = ?1",
            [rows[0].id],
            |row| row.get(0),
        )?;
        assert_eq!(hash, "initial");
        Ok(())
    }

    #[test]
    fn moving_or_renaming_starts_a_fresh_timeline() -> Result<()> {
        let mut conn = open(Path::new(":memory:"))?;
        let moved = "src/Other.tsx";
        record(&mut conn, FILE, "a", &[style("PlayButton", "round")])?;
        assert!(versions(&conn, moved, "PlayButton")?.is_empty());
        assert!(versions(&conn, FILE, "PauseButton")?.is_empty());
        record(&mut conn, moved, "b", &[style("PlayButton", "square")])?;
        record(&mut conn, FILE, "c", &[style("PauseButton", "")])?;
        assert_eq!(
            counts(&conn, moved)?,
            BTreeMap::from([("PlayButton".into(), 1)])
        );
        assert_eq!(classes(&conn, FILE, "PlayButton"), ["round"]);
        assert_eq!(classes(&conn, moved, "PlayButton"), ["square"]);
        assert_eq!(classes(&conn, FILE, "PauseButton"), [""]);
        Ok(())
    }

    #[test]
    fn simultaneous_connections_record_a_style_once() -> Result<()> {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.sqlite3");
        let connections = [open(&path)?, open(&path)?];
        let gate = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let gate = &gate;
            for mut conn in connections {
                scope.spawn(move || {
                    gate.wait();
                    record(&mut conn, FILE, "a", &[style("PlayButton", "round")]).unwrap();
                });
            }
        });
        assert_eq!(classes(&open(&path)?, FILE, "PlayButton"), ["round"]);
        Ok(())
    }
}
