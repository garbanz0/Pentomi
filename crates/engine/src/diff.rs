use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::{Result, fingerprint, history, source};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Target {
    pub file: String,
    pub name: String,
    #[serde(default)]
    pub shared: bool,
}

pub struct Project {
    root: PathBuf,
    targets: BTreeMap<String, Target>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Patch<'a> {
    file: &'a str,
    name: &'a str,
    version_id: i64,
    fingerprint: String,
    // Half-open UTF-8 byte offsets, excluding the surrounding literal quotes.
    start: usize,
    end: usize,
    line: usize,
    before: String,
    after: String,
}

impl Project {
    // The canonical Vite root is fixed for the life of the pipe.
    pub fn new(root: PathBuf, registry: &str) -> Result<Self> {
        Ok(Self {
            root,
            targets: serde_json::from_str(registry)?,
        })
    }

    pub fn target(&self, id: &str) -> Result<&Target> {
        self.targets
            .get(id)
            .ok_or_else(|| "Unknown component".into())
    }

    // Only the local recorder can register IDs. Retire removed keys before
    // handling subsequent requests on this same ordered pipe.
    pub fn bind_file(&mut self, file: &str, bindings: BTreeMap<String, String>, shared: bool) {
        self.targets.retain(|_, target| target.file != file);
        for (id, name) in bindings {
            self.targets.insert(
                id,
                Target {
                    file: file.to_owned(),
                    name,
                    shared,
                },
            );
        }
    }

    pub fn source_path(&self, file: &str) -> Result<PathBuf> {
        if !file.ends_with(".tsx")
            || file.split('/').any(|part| matches!(part, "" | "." | ".."))
            || file
                .chars()
                .any(|c| c.is_ascii_control() || "\\:\"<>&?#".contains(c))
        {
            return Err("Expected a relative TSX path inside the project".into());
        }
        let path = self.root.join(file);
        let resolved = path.canonicalize().map_err(|_| "Source file unavailable")?;
        if resolved != path || !resolved.is_file() {
            return Err(
                "Restore requires a regular file with no symlinks inside the project".into(),
            );
        }
        Ok(resolved)
    }

    pub fn read_source(&self, file: &str) -> Result<String> {
        let path = self.source_path(file)?;
        Ok(fs::read_to_string(path).map_err(|_| "Cannot read source as UTF-8")?)
    }

    pub fn review(&self, conn: &Connection, target_id: &str, version_id: i64) -> Result<Patch<'_>> {
        let target = self.target(target_id)?;
        let code = self.read_source(&target.file)?;
        Ok(target.proposal(conn, version_id, &code)?.0)
    }
}

impl Target {
    pub fn locate(&self, code: &str) -> Result<std::ops::Range<usize>> {
        Ok(source::locate(code, &self.name, self.shared)?)
    }

    // Both review and confirmation derive the same replacement from local history.
    pub fn proposal(
        &self,
        conn: &Connection,
        version_id: i64,
        code: &str,
    ) -> Result<(Patch<'_>, String)> {
        let Target { file, name, .. } = self;
        let saved = history::saved_class(conn, file, name, version_id)?
            .ok_or("No such version for this component")?;
        let range = self.locate(code)?;
        let before = code
            .get(range.clone())
            .ok_or("Invalid className location")?;
        let quote = code.as_bytes()[range.start - 1] as char;
        if !matches!(quote, '"' | '\'') || code.as_bytes()[range.end] != quote as u8 {
            return Err("Expected a quoted className".into());
        }
        // A branch is a JavaScript string. JSX entities would change its value.
        let after = if name.contains('#') {
            if saved.contains([quote, '\\', '\r', '\n']) {
                return Err("Cannot safely quote the saved conditional style".into());
            }
            saved
        } else {
            saved.replace(quote, if quote == '"' { "&quot;" } else { "&apos;" })
        };
        if before == after {
            return Err("This style is already in the source file".into());
        }

        // Reparse the proposed bytes in memory. Nothing in this operation writes to disk.
        let mut proposed = code.to_owned();
        proposed.replace_range(range.clone(), &after);
        if self.locate(&proposed)? != (range.start..range.start + after.len()) {
            return Err("Cannot verify the proposed className".into());
        }
        Ok((
            Patch {
                file,
                name,
                version_id,
                fingerprint: fingerprint(code.as_bytes()),
                start: range.start,
                end: range.end,
                line: 1 + code[..range.start].bytes().filter(|&b| b == b'\n').count(),
                before: before.to_owned(),
                after,
            },
            proposed,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn restores_and_undoes_branches_of_a_shared_definition_in_order() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let file = "Actions.tsx";
        let primary = "Action#variant=primary#1";
        let other = "Action#variant=primary#0";
        let keys = [primary.to_owned(), other.to_owned()];
        let project = Project::new(
            dir.path().canonicalize()?,
            r##"{
                "first":{"file":"Actions.tsx","name":"Action#variant=primary#1","shared":true},
                "second":{"file":"Actions.tsx","name":"Action#variant=primary#0","shared":true}
            }"##,
        )?;
        let mut conn = history::open(&dir.path().join("test.db"))?;
        let old = r#"export function Action({variant, onClick}) {
            const classes = variant === 'primary' ? 'bg-red-600 [&>*]:block' : 'outline'
            return <button className={classes} onClick={onClick}>Old</button>
        }
        const list = <><Action/><Action/></>"#;
        let current = old
            .replace("bg-red-600 [&>*]:block", "bg-blue-400")
            .replace("'outline'", "'border'")
            .replace(">Old<", ">Updated<");
        let path = dir.path().join(file);
        fs::write(&path, &current)?;
        for code in [old, &current] {
            let styles = source::styles(code, &keys)?;
            history::record(&mut conn, file, &fingerprint(code.as_bytes()), &styles)?;
        }
        let version = history::versions(&conn, file, primary)?[0].id;
        let patch = project.review(&conn, "first", version)?;
        assert_eq!((patch.line, patch.before.as_str()), (2, "bg-blue-400"));
        assert_eq!(patch.after, "bg-red-600 [&>*]:block");
        assert!(project.review(&conn, "second", version).is_err());
        let id = project.restore(&mut conn, "first", version, &patch.fingerprint)?;
        assert_eq!(
            fs::read_to_string(&path)?,
            current.replace(&patch.before, &patch.after)
        );
        assert_eq!(history::versions(&conn, file, primary)?.len(), 3);
        assert_eq!(history::versions(&conn, file, other)?.len(), 2);
        assert!(project.undo(&mut conn, "second", &id).is_err());
        let other_version = history::versions(&conn, file, other)?[0].id;
        let next = project.review(&conn, "second", other_version)?;
        let other_id = project.restore(&mut conn, "second", other_version, &next.fingerprint)?;
        let status = project.undo_status(&mut conn, file, primary)?;
        assert_eq!(status.depth, 2);
        assert_eq!(status.target.as_deref(), Some(other));
        assert!(status.id.is_none());
        assert!(project.undo(&mut conn, "first", &id).is_err());
        project.undo(&mut conn, "second", &other_id)?;
        assert_eq!(
            fs::read_to_string(&path)?,
            current.replace(&patch.before, &patch.after)
        );
        let refreshed = project.undo_status(&mut conn, file, primary)?.id.unwrap();
        assert_ne!(refreshed, id);
        project.undo(&mut conn, "first", &refreshed)?;
        assert_eq!(fs::read_to_string(path)?, current);
        assert_eq!(history::versions(&conn, file, primary)?.len(), 4);
        assert_eq!(history::versions(&conn, file, other)?.len(), 4);
        Ok(())
    }

    #[test]
    fn restoring_a_helper_keeps_current_base_sibling_and_handler() -> Result<()> {
        let key = "Button#on#1#clsx.1";
        let target = Target {
            file: "Button.tsx".into(),
            name: key.into(),
            shared: true,
        };
        let old = r#"import {clsx} from 'clsx'
            function Button({on}) {
                return <button className={clsx('base', on ? 'bg-gold' : 'plain', 'p-4')}/>
            }"#;
        let current = old
            .replace("base", "flex")
            .replace("bg-gold", "rounded")
            .replace("plain", "disabled")
            .replace("p-4", "p-8")
            .replace("<button ", "<button onClick={save} ");
        let mut conn = history::open(Path::new(":memory:"))?;
        let styles = source::styles(old, &[key.into()])?;
        history::record(
            &mut conn,
            &target.file,
            &fingerprint(old.as_bytes()),
            &styles,
        )?;
        let id = history::versions(&conn, &target.file, key)?[0].id;
        let (patch, proposed) = target.proposal(&conn, id, &current)?;
        assert_eq!(patch.before, "rounded");
        assert_eq!(patch.after, "bg-gold");
        assert_eq!(proposed, current.replace("rounded", "bg-gold"));
        assert!(
            target
                .proposal(&conn, id, &current.replace("from 'clsx'", "from 'custom'"))
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn refuses_conflicting_js_quotes_and_a_restore_that_would_merge_branches() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let file = "Badge.tsx";
        let project = Project::new(
            dir.path().canonicalize()?,
            r##"{"badge":{"file":"Badge.tsx","name":"Badge#on#1"}}"##,
        )?;
        let mut conn = history::open(Path::new(":memory:"))?;
        let old = r#"const Badge = () => <i className={on ? "before:content-['x']" : 'b'}/>"#;
        let key = "Badge#on#1";
        let styles = source::styles(old, &[key.into()])?;
        history::record(&mut conn, file, &fingerprint(old.as_bytes()), &styles)?;
        let id = history::versions(&conn, file, key)?[0].id;
        for current in [
            r#"const Badge = () => <i className={on ? 'a' : 'b'}/>"#,
            r#"const Badge = () => <i className={on ? "a" : "before:content-['x']"}/>"#,
        ] {
            fs::write(dir.path().join(file), current)?;
            assert!(project.review(&conn, "badge", id).is_err());
            assert_eq!(fs::read_to_string(dir.path().join(file))?, current);
        }
        Ok(())
    }

    #[test]
    fn respects_new_jsx_delimiters_without_double_escaping_entities() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let file = "Player.tsx";
        let current = r#"function PlayButton() { return <button className='new' /> }"#;
        fs::write(dir.path().join(file), current)?;
        let project = Project::new(
            dir.path().canonicalize()?,
            r#"{"button":{"file":"Player.tsx","name":"PlayButton"}}"#,
        )?;
        let mut conn = history::open(Path::new(":memory:"))?;
        let old = r#"function PlayButton() { return <button className="before:content-['🎧'] [&amp;>*]:flex" /> }"#;
        let styles = source::styles(old, &["PlayButton".into()])?;
        history::record(&mut conn, file, &fingerprint(old.as_bytes()), &styles)?;
        let version = &history::versions(&conn, file, "PlayButton")?[0];
        let patch = project.review(&conn, "button", version.id)?;
        assert_eq!(patch.before, "new");
        assert_eq!(
            patch.after,
            "before:content-[&apos;🎧&apos;] [&amp;>*]:flex"
        );
        assert_eq!(fs::read_to_string(dir.path().join(file))?, current);
        Ok(())
    }
}
