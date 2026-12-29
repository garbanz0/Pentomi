use super::*;
use std::fs;
use tempfile::TempDir;

const FILE: &str = "src/Card.tsx";
const SOURCE: &str = r#"export const Card = () => <div className="current">Private content</div>"#;

fn fixture() -> Result<(TempDir, Project)> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().canonicalize()?;
    fs::create_dir(root.join("src"))?;
    fs::write(root.join(FILE), SOURCE)?;
    Ok((dir, Project::new(root, "{}")?))
}

fn hash(n: usize) -> String {
    format!("{n:040x}")
}

// The commit clock runs backwards. Only the parent chain defines order.
fn plan(styles: &[&str]) -> Plan {
    let mut commits = Vec::new();
    let mut candidates = Vec::new();
    for (index, class_name) in styles.iter().enumerate() {
        let date = 10000 - index as i64;
        let hash = hash(index);
        commits.push(Commit {
            hash: hash.clone(),
            date,
            author: "Renée".into(),
            subject: "<small>Test</small>".into(),
        });
        candidates.push(Candidate {
            file: FILE.into(),
            key: "Card".into(),
            class_name: class_name.to_string(),
            hash,
            date,
        });
    }
    candidates.reverse();
    Plan {
        head: hash(styles.len() - 1),
        branch: Some("main".into()),
        ancestry: (0..styles.len()).rev().map(hash).collect(),
        commits,
        candidates,
        working: vec![Working {
            file: FILE.into(),
            key: "Card".into(),
            class_name: "current".into(),
            fingerprint: fingerprint(SOURCE.as_bytes()),
        }],
    }
}

fn timeline(db: &Connection) -> Result<Vec<(i64, String)>> {
    Ok(history::versions(db, FILE, "Card")?
        .into_iter()
        .map(|v| (v.id, v.class_name))
        .collect())
}

fn save(db: &mut Connection, class: &str) -> Result<()> {
    history::record(
        db,
        FILE,
        "file",
        &[source::Style {
            name: "Card".into(),
            class_name: class.into(),
        }],
    )?;
    Ok(())
}

#[test]
fn explicit_inspection_attributes_imported_and_linked_versions_only() -> Result<()> {
    let (dir, mut project) = fixture()?;
    let mut db = history::open(&dir.path().join("library"))?;
    save(&mut db, "middle")?;
    let original = json!(history::versions(&db, FILE, "Card")?[0]);
    let mut input = plan(&["old", "middle"]);
    input.commits[0].subject = "Try <button> & \"coral\" 🎧".into();
    apply(&mut db, &project, Request::Import(input))?;

    let mut request = json!({"type":"versions","file":FILE,"name":"Card"});
    let mut read = |request: &Value| -> Result<Value> {
        Ok(crate::respond(&mut db, &mut project, &request.to_string())?["versions"].take())
    };
    let plain = read(&request)?;
    assert_eq!(plain[1], original);
    assert!(
        plain
            .as_array()
            .unwrap()
            .iter()
            .all(|v| v.get("git").is_none())
    );
    request["includeGit"] = true.into();
    let mut inspected = read(&request)?;
    assert_eq!(inspected[0]["imported"], true);
    assert_eq!(
        inspected[0]["git"],
        json!({"hash": hash(0), "date": 10000, "author": "Renée", "subject": "Try <button> & \"coral\" 🎧"})
    );
    assert!(inspected[1].get("imported").is_none());
    assert_eq!(inspected[1]["savedAt"], original["savedAt"]);
    assert_eq!(
        inspected[1]["git"],
        json!({"hash": hash(1), "date": 9999, "author": "Renée", "subject": "<small>Test</small>"})
    );
    assert_eq!(inspected[2], plain[2]);
    for row in inspected.as_array_mut().unwrap() {
        row.as_object_mut().unwrap().remove("git");
    }
    assert_eq!(inspected, plain);
    Ok(())
}

#[test]
fn migrates_a_real_unversioned_library_in_place_and_never_reuses_removed_ids() -> Result<()> {
    let (dir, project) = fixture()?;
    let path = dir.path().join("history.sqlite3");
    let legacy = Connection::open(&path)?;
    legacy.execute_batch(
        "CREATE TABLE versions(id INTEGER PRIMARY KEY,file TEXT NOT NULL,component TEXT NOT NULL,
          class_name TEXT NOT NULL,fingerprint TEXT NOT NULL,saved_at INTEGER NOT NULL DEFAULT 100);
         INSERT INTO versions VALUES (41,'src/Card.tsx','Card','middle','live',123);
         CREATE TABLE gallery(version_id INTEGER PRIMARY KEY REFERENCES versions(id),name TEXT,pinned INTEGER,image BLOB);
         INSERT INTO gallery VALUES(41,'Favourite',1,X'00FF01');")?;
    drop(legacy);
    let mut db = history::open(&path)?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    assert_eq!(version, 1);
    let input = || Request::Import(plan(&["old", "middle", "return"]));
    let first = apply(&mut db, &project, input())?;
    assert_eq!(first["imported"], 2);
    assert_eq!(first["linked"], 1);
    let ids = timeline(&db)?;
    assert_eq!(
        ids,
        [
            (43, "old".into()),
            (41, "middle".into()),
            (44, "return".into()),
            (42, "current".into())
        ]
    );
    db.execute_batch("INSERT INTO gallery VALUES(43,'Git pin',1,X'FE')")?;
    drop(db);
    let mut db = history::open(&path)?;
    assert_eq!(apply(&mut db, &project, input())?, first);
    save(&mut db, "current")?;
    assert_eq!(timeline(&db)?, ids);
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM gallery", [], |r| r.get::<_, i64>(0))?,
        2
    );
    let result = apply(&mut db, &project, Request::Remove { head: hash(2) })?;
    assert_eq!(result, Value::Null);
    assert_eq!(
        timeline(&db)?,
        [(41, "middle".into()), (42, "current".into())]
    );
    assert!(db.prepare("SELECT 1 FROM gallery WHERE version_id=41 AND name='Favourite' AND pinned=1 AND image=X'00FF01'")?.exists([])?);
    assert!(
        !db.prepare("SELECT 1 FROM gallery WHERE version_id=43")?
            .exists([])?
    );
    assert!(!db.prepare("SELECT 1 FROM git_commits")?.exists([])?);
    assert!(!db.prepare("PRAGMA foreign_key_check")?.exists([])?);
    save(&mut db, "future")?;
    assert_eq!(timeline(&db)?.last().unwrap().0, 45);
    assert_eq!(history::saved_class(&db, FILE, "Card", 43)?, None);
    Ok(())
}

#[test]
fn a_failure_halfway_through_an_import_or_removal_rolls_back_and_can_be_retried() -> Result<()> {
    let (dir, project) = fixture()?;
    let path = dir.path().join("library");
    let mut db = history::open(&path)?;
    save(&mut db, "before")?;
    let input = || Request::Import(plan(&["first", "next"]));
    db.execute_batch(
        "CREATE TEMP TRIGGER stop BEFORE INSERT ON git_links WHEN NEW.position=2
        BEGIN SELECT RAISE(ABORT,'forced failure'); END;",
    )?;
    assert!(apply(&mut db, &project, input()).is_err());
    drop(db);
    let mut db = history::open(&path)?;
    assert_eq!(timeline(&db)?, [(1, "before".into())]);
    assert_eq!(status(&db)?, Value::Null);
    assert!(!db.prepare("SELECT 1 FROM git_commits")?.exists([])?);
    let saved = apply(&mut db, &project, input())?;
    let rows = timeline(&db)?;
    db.execute_batch(
        "CREATE TEMP TRIGGER stop BEFORE DELETE ON git_state
        BEGIN SELECT RAISE(ABORT,'forced failure'); END;",
    )?;
    let remove = || Request::Remove { head: hash(1) };
    assert!(apply(&mut db, &project, remove()).is_err());
    assert_eq!(status(&db)?, saved);
    assert_eq!(timeline(&db)?, rows);
    db.execute_batch("DROP TRIGGER stop")?;
    apply(&mut db, &project, remove())?;
    assert_eq!(
        timeline(&db)?,
        [(1, "before".into()), (2, "current".into())]
    );
    Ok(())
}

#[test]
fn ancestry_and_live_overlap_preserve_reversions_and_extend_without_renumbering() -> Result<()> {
    let (dir, project) = fixture()?;
    let mut db = history::open(&dir.path().join("library"))?;
    for style in ["b", "edit", "a"] {
        save(&mut db, style)?;
    }
    let apply_plan =
        |db: &mut Connection, styles: &[&str]| apply(db, &project, Request::Import(plan(styles)));
    let result = apply_plan(&mut db, &["a", "b", "a"])?;
    assert_eq!(result["imported"], 1);
    assert_eq!(result["linked"], 2);
    let expected = [
        (5, "a".into()),
        (1, "b".into()),
        (2, "edit".into()),
        (3, "a".into()),
        (4, "current".into()),
    ];
    assert_eq!(timeline(&db)?, expected);
    let updated = apply_plan(&mut db, &["a", "b", "a", "later"])?;
    assert_eq!(updated["imported"], 2);
    assert_eq!(updated["linked"], 2);
    let mut refreshed = expected.to_vec();
    refreshed.insert(4, (6, "later".into()));
    assert_eq!(timeline(&db)?, refreshed);
    assert_eq!(apply_plan(&mut db, &["a", "b", "a", "later"])?, updated);
    assert_eq!(timeline(&db)?, refreshed);
    Ok(())
}

#[test]
fn shortening_history_skips_only_the_overlapping_run_and_keeps_a_later_return() -> Result<()> {
    let (dir, project) = fixture()?;
    let mut db = history::open(&dir.path().join("library"))?;
    let mut first = plan(&["blue", "blue"]);
    // The second commit changed only the label. The original import
    // attributes this run to its first commit.
    first.candidates.retain(|c| c.hash == hash(0));
    apply(&mut db, &project, Request::Import(first))?;
    let refresh = || {
        let mut next = plan(&["blue", "blue", "red", "blue"]);
        next.ancestry.pop();
        next.commits.remove(0);
        next.candidates.retain(|c| c.hash != hash(0));
        Request::Import(next)
    };
    let updated = apply(&mut db, &project, refresh())?;
    assert_eq!(updated["imported"], 3);
    let saved = history::timeline(&db, FILE, "Card", true)?;
    let hashes: Vec<_> = saved
        .into_iter()
        .filter_map(|v| v.git.map(|c| c.hash))
        .collect();
    assert_eq!(hashes, [hash(0), hash(2), hash(3)]);
    assert_eq!(apply(&mut db, &project, refresh())?, updated);
    Ok(())
}

#[test]
fn refuses_stale_source_unrelated_lineage_and_interrupted_writes() -> Result<()> {
    let (dir, project) = fixture()?;
    let mut db = history::open(&dir.path().join("library"))?;
    let input = || plan(&["a", "b"]);
    let mut stale = input();
    stale.working[0].fingerprint = fingerprint(b"other");
    assert!(apply(&mut db, &project, Request::Import(stale)).is_err());
    assert!(timeline(&db)?.is_empty());
    let original = apply(&mut db, &project, Request::Import(input()))?;
    let mut other = input();
    other.branch = Some("side".into());
    assert!(apply(&mut db, &project, Request::Import(other)).is_err());
    assert!(apply(&mut db, &project, Request::Import(plan(&["a"]))).is_err());
    db.execute_batch(
        "INSERT INTO recovery(undo_id,file,component,original,original_hash,restored_hash)
          VALUES('token','src/Card.tsx','Card','original','before','after');
        INSERT INTO pending_write VALUES('src/Card.tsx','token',0);",
    )?;
    assert!(apply(&mut db, &project, Request::Import(input())).is_err());
    assert!(apply(&mut db, &project, Request::Remove { head: hash(1) }).is_err());
    assert_eq!(status(&db)?, original);
    assert!(
        db.prepare("SELECT 1 FROM pending_write WHERE undo_id='token'")?
            .exists([])?
    );
    Ok(())
}

#[test]
fn migration_is_atomic_and_refuses_unknown_newer_schemas() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("db");
    let db = Connection::open(&path)?;
    db.execute_batch("CREATE TABLE git_links (id INTEGER)")?;
    assert!(history::open(&path).is_err());
    assert!(
        !db.prepare("SELECT 1 FROM sqlite_master WHERE name='versions'")?
            .exists([])?
    );
    db.execute_batch("DROP TABLE git_links; PRAGMA user_version=99")?;
    assert!(history::open(&path).is_err());
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?,
        99
    );
    Ok(())
}
