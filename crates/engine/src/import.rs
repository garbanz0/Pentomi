//! Desktop-only Git history. Live saves keep their IDs and relative order.
//! A Git step either labels a real save or sorts before a specific live ID.
use crate::{
    Result,
    diff::Project,
    fingerprint,
    history::{self, Commit},
    source,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Import(Plan),
    Remove { head: String },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    head: String,
    branch: Option<String>,
    ancestry: Vec<String>,
    commits: Vec<Commit>,
    working: Vec<Working>,
    candidates: Vec<Candidate>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Working {
    file: String,
    key: String,
    class_name: String,
    fingerprint: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Candidate {
    file: String,
    key: String,
    class_name: String,
    hash: String,
    date: i64,
}

fn oid(hash: &str) -> bool {
    matches!(hash.len(), 40 | 64) && hash.bytes().all(|b| b.is_ascii_hexdigit())
}

fn verify(project: &Project, files: &BTreeMap<&str, &str>) -> Result<()> {
    for (&file, &expected) in files {
        if fingerprint(project.read_source(file)?.as_bytes()) != expected {
            return Err("Working source changed".into());
        }
    }
    Ok(())
}

fn status(db: &Connection) -> Result<Value> {
    Ok(db
        .query_row(
            "SELECT head,branch,imported,linked FROM git_status",
            [],
            |row| {
                Ok(json!({
                    "head": row.get::<_,String>(0)?,
                    "branch": row.get::<_,Option<String>>(1)?,
                    "imported": row.get::<_,i64>(2)?,
                    "linked": row.get::<_,i64>(3)?,
                }))
            },
        )
        .optional()?
        .unwrap_or(Value::Null))
}

pub fn apply(db: &mut Connection, project: &Project, request: Request) -> Result<Value> {
    db.execute_batch("PRAGMA secure_delete=ON")?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if tx.prepare("SELECT 1 FROM pending_write")?.exists([])? {
        return Err("A restore or undo is pending".into());
    }
    let existing = status(&tx)?;
    match request {
        Request::Import(plan) => plan.import(&tx, project, existing)?,
        Request::Remove { head } => {
            if existing["head"] != head {
                return Err("Git import changed".into());
            }
            remove(&tx)?;
        }
    }
    let result = status(&tx)?;
    tx.commit()?;
    Ok(result)
}

impl Plan {
    fn import(&self, db: &Connection, project: &Project, existing: Value) -> Result<()> {
        let ranks: HashMap<_, _> = self
            .ancestry
            .iter()
            .enumerate()
            .map(|(n, h)| (h.as_str(), n))
            .collect();
        if self.ancestry.first() != Some(&self.head)
            || ranks.len() != self.ancestry.len()
            || self.ancestry.len() > 500
            || self.ancestry.iter().any(|h| !oid(h))
            || self.candidates.is_empty()
            || self.candidates.len() > 100_000
        {
            return Err("Invalid Git history".into());
        }
        let previous = if let Some(head) = existing["head"].as_str() {
            if existing["branch"].as_str() != self.branch.as_deref() || !ranks.contains_key(head) {
                return Err("Different Git lineage".into());
            }
            ranks[head]
        } else {
            usize::MAX
        };

        // Validate every timeline and the exact working bytes inside the
        // write transaction. Never run or store historical source modules.
        let mut files = BTreeMap::new();
        let mut working = BTreeMap::new();
        for w in &self.working {
            if files
                .insert(w.file.as_str(), w.fingerprint.as_str())
                .is_some_and(|h| h != w.fingerprint)
                || working.insert((&w.file, &w.key), w).is_some()
            {
                return Err("Conflicting working styles".into());
            }
        }
        verify(project, &files)?;
        let commits: HashMap<_, _> = self.commits.iter().map(|c| (&c.hash, c)).collect();
        let mut groups = BTreeMap::new();
        let mut seen = HashSet::new();
        for c in &self.candidates {
            let rank = *ranks.get(c.hash.as_str()).ok_or("Unknown Git revision")?;
            let metadata = commits.get(&c.hash).ok_or("Missing attribution")?;
            if metadata.date != c.date
                || metadata.author.len() > 512
                || metadata.subject.len() > 4096
                || !seen.insert((&c.file, &c.key, &c.hash))
            {
                return Err("Invalid Git revision".into());
            }
            groups
                .entry((&c.file, &c.key))
                .or_insert_with(Vec::new)
                .push((rank, c));
        }
        if groups.keys().ne(working.keys()) {
            return Err("Missing working style".into());
        }
        for w in working.values() {
            history::append(
                db,
                &w.file,
                &w.fingerprint,
                &[source::Style {
                    name: w.key.clone(),
                    class_name: w.class_name.clone(),
                }],
            )?;
        }

        let mut position: i64 = db.query_row(
            "SELECT COALESCE(MAX(position),0) FROM git_links",
            [],
            |row| row.get(0),
        )?;
        let mut last_id: i64 = db.query_row(
            "SELECT MAX(COALESCE((SELECT MAX(id) FROM versions),0),reserved) FROM version_floor",
            [],
            |row| row.get(0),
        )?;
        for ((file, key), mut steps) in groups {
            // Only extend an existing timeline towards HEAD. Leave previously
            // imported versions and their gallery references in place.
            let mut query = db.prepare_cached(
                "SELECT id,class_name,commit_hash,before_id IS NULL
                 FROM versions LEFT JOIN git_links ON version_id=id
                 WHERE file=? AND component=?
                 ORDER BY COALESCE(before_id,id),(before_id IS NULL),position,id",
            )?;
            let mut rows = query.query([file, key])?;
            let mut live = Vec::new();
            let mut start = 0;
            let mut cutoff = usize::MAX;
            let mut last_link = None;
            while let Some(row) = rows.next()? {
                if row.get::<_, bool>(3)? {
                    live.push((row.get::<_, i64>(0)?, row.get::<_, String>(1)?));
                }
                if let Some(hash) = row.get::<_, Option<String>>(2)? {
                    start = live.len();
                    cutoff = ranks.get(hash.as_str()).copied().unwrap_or(usize::MAX);
                    last_link = Some(row.get::<_, i64>(0)?);
                }
            }
            steps.retain(|(rank, _)| *rank < cutoff);
            steps.sort_unstable_by_key(|(rank, _)| std::cmp::Reverse(*rank));
            // A truncated history can reattribute the same style to a later
            // edit. Only the first step within the previous import can overlap.
            if let Some(id) = last_link
                && let Some((rank, step)) = steps.first()
                && *rank >= previous
                && db
                    .prepare_cached("SELECT 1 FROM versions WHERE id=? AND class_name=?")?
                    .exists(params![id, step.class_name])?
            {
                steps.remove(0);
            }
            if steps.is_empty() {
                continue;
            }
            let links = align(&live, start, &steps)?;
            for ((_, step), (linked, anchor)) in steps.into_iter().zip(links) {
                let commit = commits[&step.hash];
                db.prepare_cached("INSERT OR IGNORE INTO git_commits VALUES (?,?,?,?)")?
                    .execute(params![
                        commit.hash,
                        commit.date,
                        commit.author,
                        commit.subject
                    ])?;
                let id = if let Some(id) = linked {
                    id
                } else {
                    last_id += 1;
                    db.prepare_cached(
                        "INSERT INTO versions(id,file,component,class_name,fingerprint,saved_at)
                        VALUES (?,?,?,?,?,?)",
                    )?
                    .execute(params![
                        last_id,
                        file,
                        key,
                        step.class_name,
                        format!("git:{}", step.hash),
                        step.date
                    ])?;
                    last_id
                };
                position += 1;
                db.prepare_cached("INSERT INTO git_links(version_id,commit_hash,before_id,position) VALUES (?,?,?,?)")?
                    .execute(params![id,commit.hash,anchor,position])?;
            }
        }
        db.execute(
            "INSERT OR REPLACE INTO git_state VALUES (1,?,?)",
            params![self.head, self.branch],
        )?;
        verify(project, &files)
    }
}

// Match in reverse so a later return to the same style never consumes an
// earlier save twice. The final working save always stays current. Place
// unmatched steps before the next available save, never by wall clock.
fn align(
    live: &[(i64, String)],
    mut start: usize,
    steps: &[(usize, &Candidate)],
) -> Result<Vec<(Option<i64>, Option<i64>)>> {
    let mut end = live.len().checked_sub(1).ok_or("Missing current save")?;
    if start > end {
        return Err("Missing working anchor".into());
    }
    let mut positions = HashMap::new();
    for (i, (_, name)) in live.iter().enumerate().take(end).skip(start) {
        positions.entry(name).or_insert_with(Vec::new).push(i);
    }
    let mut matches = vec![None; steps.len()];
    for (index, (_, step)) in steps.iter().enumerate().rev() {
        if let Some(indices) = positions.get_mut(&step.class_name) {
            while let Some(i) = indices.pop() {
                if i < end {
                    matches[index] = Some(i);
                    end = i;
                    break;
                }
            }
        }
    }
    Ok(matches
        .into_iter()
        .map(|matched| {
            if let Some(i) = matched {
                start = i + 1;
                (Some(live[i].0), None)
            } else {
                (None, Some(live[start].0))
            }
        })
        .collect())
}

fn remove(db: &Connection) -> Result<()> {
    // Remember the high-water mark. A stale review must never address a
    // new row reusing a removed ID, even after a restart.
    db.execute_batch(
        "UPDATE version_floor SET reserved=MAX(reserved,COALESCE((SELECT MAX(id) FROM versions),0));
         CREATE TEMP TABLE removed_versions AS SELECT version_id FROM git_links WHERE before_id IS NOT NULL;")?;
    if db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gallery'")?
        .exists([])?
    {
        db.execute(
            "DELETE FROM gallery WHERE version_id IN (SELECT version_id FROM removed_versions)",
            [],
        )?;
    }
    db.execute_batch(
        "DELETE FROM git_links;
         DELETE FROM versions WHERE id IN (SELECT version_id FROM removed_versions);
         DROP TABLE removed_versions;
         DELETE FROM git_commits;
         DELETE FROM git_state;",
    )?;
    Ok(())
}

#[cfg(test)]
mod tests;
