mod diff;
mod history;
mod import;
mod recovery;
mod source;
mod write;

use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::env;
use std::error::Error;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    Record {
        file: String,
        names: Vec<String>,
        source: String,
        bindings: Option<BTreeMap<String, String>>,
        #[serde(default)]
        shared: bool,
    },
    Versions {
        file: String,
        name: String,
        #[serde(default)]
        include_git: bool,
    },
    Diff {
        target_id: String,
        version_id: i64,
    },
    Restore {
        target_id: String,
        version_id: i64,
        fingerprint: String,
    },
    Undo {
        target_id: String,
        undo_id: String,
    },
}

fn fingerprint(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn database(base: &Path, root: &Path) -> Result<PathBuf> {
    let key = fingerprint(root.canonicalize()?.as_os_str().as_encoded_bytes());
    let directory = base.join(key);
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&directory)?;
    Ok(directory.join("history.sqlite3"))
}

// Only the Vite process writes to this pipe. Use the bytes it observed for a
// particular save, even if a subsequent edit is on disk by the time we parse.
fn respond(conn: &mut Connection, project: &mut diff::Project, line: &str) -> Result<Value> {
    match serde_json::from_str(line)? {
        Request::Record {
            file,
            names,
            source,
            bindings,
            shared,
        } => {
            if let Some(ids) = bindings {
                project.bind_file(&file, ids, shared);
            }
            let parsed = source::styles(&source, &names);
            if let Ok(styles) = &parsed {
                history::record(conn, &file, &fingerprint(source.as_bytes()), styles)?;
            }
            Ok(json!({
                "file": file,
                "counts": history::counts(conn, &file)?,
                "skipped": parsed.is_err()
            }))
        }
        Request::Versions {
            file,
            name,
            include_git,
        } => {
            let undo = project.undo_status(conn, &file, &name)?;
            Ok(json!({
                "versions": history::timeline(conn, &file, &name, include_git)?,
                "undoId": undo.id,
                "undoTarget": undo.target,
                "undoDepth": undo.depth,
                "undoStale": undo.stale,
            }))
        }
        Request::Diff {
            target_id,
            version_id,
        } => Ok(json!({ "patch": project.review(conn, &target_id, version_id)? })),
        Request::Restore {
            target_id,
            version_id,
            fingerprint,
        } => {
            let id = project.restore(conn, &target_id, version_id, &fingerprint)?;
            Ok(json!({ "ok": true, "undoId": id }))
        }
        Request::Undo { target_id, undo_id } => {
            project.undo(conn, &target_id, &undo_id)?;
            Ok(json!({ "ok": true, "undoId": null }))
        }
    }
}

// The desktop Git scanner sends only source bytes. This pipe cannot address
// a project, open a library, register targets or invoke the writer.
fn analyze_styles(input: impl BufRead, mut output: impl Write) -> Result<()> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input {
        source: String,
    }

    for line in input.lines() {
        let response = match serde_json::from_str::<Input>(&line?) {
            Ok(request) => source::analyze(&request.source),
            Err(_) => source::Analysis::invalid(),
        };
        serde_json::to_writer(&mut output, &response)?;
        writeln!(output)?;
        output.flush()?;
    }
    Ok(())
}

fn main() -> Result<()> {
    if env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--analyze-styles")
    {
        return analyze_styles(io::stdin().lock(), io::stdout().lock());
    }
    let base = env::var_os("PENTOMI_DATA_DIR")
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|home| home.join(".pentomi")))
        .ok_or("No home directory. Set PENTOMI_DATA_DIR for local history.")?;
    // Keep imports off the Vite request pipe. Only the desktop supervisor
    // starts this short-lived process, with an explicit registered project.
    if env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--git-history")
    {
        let root = PathBuf::from(env::args_os().nth(2).ok_or("Missing project")?);
        if !root.is_absolute() || root.canonicalize()? != root || !root.is_dir() {
            return Err("Invalid project".into());
        }
        let request = serde_json::from_reader(io::stdin().lock())?;
        let mut db = history::open(&database(&base, &root)?)?;
        let project = diff::Project::new(root, "{}")?;
        let response = import::apply(&mut db, &project, request)?;
        serde_json::to_writer(io::stdout().lock(), &response)?;
        return Ok(());
    }
    let root = env::current_dir()?.canonicalize()?;
    let mut db = history::open(&database(&base, &root)?)?;
    let targets = env::var("PENTOMI_TARGETS").unwrap_or_else(|_| "{}".into());
    let mut project = diff::Project::new(root, &targets)?;
    let mut output = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let response = respond(&mut db, &mut project, &line?)
            .unwrap_or_else(|error| json!({"error": error.to_string()}));
        writeln!(output, "{response}")?;
        output.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn analysis_pipe_rejects_invalid_files_and_writer_commands_without_echoing_input() -> Result<()>
    {
        let lines = [
            json!({"source": "const Good = () => <i className='x'/>; const private = "}),
            json!({"type":"restore", "source":"do not echo", "targetId":"private"}),
            json!({"source":"const Icon = () => <i className='rounded' title='private'/>"}),
        ]
        .map(|line| line.to_string())
        .join("\n");
        let mut output = Vec::new();
        analyze_styles(lines.as_bytes(), &mut output)?;
        let responses = output
            .lines()
            .map(|line| -> Result<Value> { Ok(serde_json::from_str(&line?)?) })
            .collect::<Result<Vec<_>>>()?;
        assert_eq!(responses.len(), 3);
        let invalid = json!({"invalid":true,"unsupported":0,"ambiguous":0,"styles":[]});
        assert_eq!(responses[0], invalid);
        assert_eq!(responses[1], invalid);
        assert_eq!(
            responses[2],
            json!({
                "invalid":false,"unsupported":0,"ambiguous":0,
                "styles":[{"key":"Icon","tag":"i","quote":"'","value":"rounded"}]
            })
        );
        Ok(())
    }

    #[test]
    fn project_history_uses_the_canonical_root() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let a = temp.path().join("a");
        let b = temp.path().join("b");
        fs::create_dir_all(a.join("src"))?;
        fs::create_dir(&b)?;
        let base = temp.path().join("data");
        let db = database(&base, &a)?;
        assert_eq!(db, database(&base, &a.join("src/.."))?);
        assert_ne!(db, database(&base, &b)?);
        assert!(db.starts_with(base));
        Ok(())
    }

    #[test]
    fn invalid_and_unsupported_saves_leave_history_intact() -> Result<()> {
        let mut conn = history::open(Path::new(":memory:"))?;
        let mut project = diff::Project::new(env::current_dir()?, "{}")?;
        let mut respond =
            |conn: &mut Connection, line: &str| super::respond(conn, &mut project, line);
        let save = |source: &str| {
            json!({"type":"record", "file":"src/Player.tsx", "names":["PlayButton"], "source":source}).to_string()
        };
        let list =
            json!({"type":"versions", "file":"src/Player.tsx", "name":"PlayButton"}).to_string();
        let original = r#"function PlayButton() { return <button className="round" /> }"#;
        assert_eq!(
            respond(&mut conn, &save(original))?["counts"]["PlayButton"],
            1
        );
        let initial = respond(&mut conn, &list)?;
        let broken = save("function PlayButton() { return <button");
        assert_eq!(respond(&mut conn, &broken)?["skipped"], true);
        respond(
            &mut conn,
            &save(&original.replace("\"round\"", "{computed}")),
        )?;
        respond(&mut conn, &save(original))?;
        assert_eq!(respond(&mut conn, &list)?, initial);
        respond(&mut conn, &save(&original.replace("round", "square")))?;
        let versions = respond(&mut conn, &list)?;
        assert_eq!(versions["versions"][0]["className"], "round");
        assert_eq!(versions["versions"][1]["className"], "square");
        Ok(())
    }
}
