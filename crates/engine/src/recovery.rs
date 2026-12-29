//! Durable per-file undo stacks. The original recovery table stays intact so an
//! existing 0.5 undo point is also the first point in the new stack.
use rusqlite::{Connection, OptionalExtension, Result, TransactionBehavior, params};

use crate::{history, source::Style};

const MAX_POINTS: i64 = 10;
const BYTE_BUDGET: i64 = 16 * 1024 * 1024;

pub struct Point {
    pub id: String,
    pub component: String,
    pub restored_hash: String,
    pub depth: i64,
}

pub fn top(conn: &Connection, file: &str) -> Result<Option<Point>> {
    conn.query_row(
        "SELECT undo_id, component, restored_hash, (SELECT COUNT(*) FROM recovery WHERE file = ?1)
         FROM recovery WHERE file = ?1 AND NOT EXISTS (SELECT 1 FROM pending_write WHERE file = ?1)
         ORDER BY id DESC LIMIT 1",
        [file],
        |row| {
            Ok(Point {
                id: row.get(0)?,
                component: row.get(1)?,
                restored_hash: row.get(2)?,
                depth: row.get(3)?,
            })
        },
    )
    .optional()
}

pub struct Copy {
    pub original: String,
    pub original_hash: String,
    pub restored_hash: String,
}

pub fn copy(conn: &Connection, file: &str, name: &str, undo_id: &str) -> Result<Option<Copy>> {
    conn.query_row(
        "SELECT original, original_hash, restored_hash FROM recovery
         WHERE component = ?2 AND undo_id = ?3
         AND id = (SELECT MAX(id) FROM recovery WHERE file = ?1)",
        params![file, name, undo_id],
        |row| {
            Ok(Copy {
                original: row.get(0)?,
                original_hash: row.get(1)?,
                restored_hash: row.get(2)?,
            })
        },
    )
    .optional()
}

// Commit the intent before touching the source. A restore adds a provisional
// copy. Undo keeps the current point until publication can be verified.
pub fn backup(
    conn: &mut Connection,
    file: &str,
    name: &str,
    original: &str,
    before: &str,
    after: &str,
) -> Result<String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let id = tx.query_row(
        "INSERT INTO recovery (file, component, original, original_hash, restored_hash)
         VALUES (?1, ?2, ?3, ?4, ?5) RETURNING undo_id",
        params![file, name, original, before, after],
        |row| row.get(0),
    )?;
    tx.execute(
        "INSERT INTO pending_write (file, undo_id, undoing) VALUES (?1, ?2, 0)",
        params![file, id],
    )?;
    tx.commit()?;
    Ok(id)
}

pub fn begin_undo(conn: &Connection, file: &str, id: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO pending_write (file, undo_id, undoing) VALUES (?1, ?2, 1)",
        params![file, id],
    )?;
    Ok(())
}

pub struct Pending {
    pub component: String,
    pub before: String,
    pub after: String,
}

pub fn pending(conn: &Connection, file: &str) -> Result<Option<Pending>> {
    conn.query_row(
        "SELECT component, original_hash, restored_hash, undoing
         FROM pending_write JOIN recovery USING (file, undo_id) WHERE file = ?1",
        [file],
        |row| {
            let undoing: bool = row.get(3)?;
            Ok(Pending {
                component: row.get(0)?,
                before: row.get(if undoing { 2 } else { 1 })?,
                after: row.get(if undoing { 1 } else { 2 })?,
            })
        },
    )
    .optional()
}

// Stop at any break in the whole-file hash chain, including a save elsewhere
// in the file before a fresh restore. Always keep the latest valid point, even
// for a single file larger than the budget. Never read the backup text here.
fn trim(conn: &Connection, file: &str, expected: Option<&str>) -> Result<()> {
    let mut query = conn.prepare(
        "SELECT id, original_hash, restored_hash, length(CAST(original AS BLOB))
         FROM recovery WHERE file = ?1 ORDER BY id DESC LIMIT ?2",
    )?;
    let mut rows = query.query(params![file, MAX_POINTS])?;
    let mut next = expected.map(str::to_owned);
    let mut oldest = None::<i64>;
    let mut bytes = 0i64;
    while let Some(row) = rows.next()? {
        let hash: String = row.get(2)?;
        bytes += row.get::<_, i64>(3)?;
        if next.is_some_and(|wanted| wanted != hash) || (oldest.is_some() && bytes > BYTE_BUDGET) {
            break;
        }
        oldest = Some(row.get(0)?);
        next = Some(row.get(1)?);
    }
    drop(rows);
    conn.execute(
        "DELETE FROM recovery WHERE file = ?1 AND (?2 IS NULL OR id < ?2)",
        params![file, oldest],
    )?;
    Ok(())
}

pub enum Outcome<'a> {
    Unchanged,
    Applied(&'a str, &'a [Style]),
    // An editor intervened after a crash. Keep the stale backup but do not
    // publish a guessed style or silently overwrite the intervening edit.
    Diverged,
}

pub fn finish(conn: &mut Connection, file: &str, outcome: Outcome<'_>) -> Result<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let (id, undoing): (String, bool) = tx.query_row(
        "DELETE FROM pending_write WHERE file = ?1 RETURNING undo_id, undoing",
        [file],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    match outcome {
        Outcome::Unchanged => {
            if !undoing {
                tx.execute("DELETE FROM recovery WHERE undo_id = ?1", [id])?;
            }
        }
        Outcome::Applied(hash, styles) => {
            history::append(&tx, file, hash, styles)?;
            if undoing {
                tx.execute("DELETE FROM recovery WHERE undo_id = ?1", [id])?;
                // An old tab may still hold the token from when this older
                // point was last on top, even though the bytes match again.
                tx.execute(
                    "UPDATE recovery SET undo_id = lower(hex(randomblob(16)))
                     WHERE id = (SELECT MAX(id) FROM recovery WHERE file = ?1)",
                    [file],
                )?;
            }
            trim(&tx, file, Some(hash))?;
        }
        Outcome::Diverged => trim(&tx, file, None)?,
    }
    tx.commit()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn keeps_ten_contiguous_steps_per_file_and_always_the_newest_copy() -> Result<()> {
        let mut conn = history::open(Path::new(":memory:"))?;
        let file = "Button.tsx";
        for index in 0..=MAX_POINTS {
            let before = index.to_string();
            let after = (index + 1).to_string();
            backup(&mut conn, file, "Button", "copy", &before, &after)?;
            finish(&mut conn, file, Outcome::Applied(&after, &[]))?;
        }
        let mut ids = conn.prepare("SELECT original_hash FROM recovery ORDER BY id")?;
        let kept: Vec<String> = ids
            .query_map([], |row| row.get(0))?
            .collect::<Result<_>>()?;
        assert_eq!(
            kept,
            (1..=MAX_POINTS).map(|n| n.to_string()).collect::<Vec<_>>()
        );
        drop(ids);

        // An oversized copy gets its own slot, without evicting other files.
        let large = "Card.tsx";
        backup(&mut conn, large, "Card", "first", "a", "b")?;
        finish(&mut conn, large, Outcome::Applied("b", &[]))?;
        let newest = backup(&mut conn, large, "Card", "next", "b", "c")?;
        conn.execute(
            "UPDATE recovery SET original = zeroblob(?1) WHERE undo_id = ?2",
            params![BYTE_BUDGET + 1, newest],
        )?;
        finish(&mut conn, large, Outcome::Applied("c", &[]))?;
        let only = top(&conn, large)?.unwrap();
        assert_eq!(only.depth, 1);
        assert_eq!(only.id, newest);
        assert_eq!(top(&conn, file)?.unwrap().depth, MAX_POINTS);
        Ok(())
    }
}
