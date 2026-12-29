import { createHash } from 'node:crypto'
import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { projectId, readLibrary } from './library.mjs'
import { createWriter } from './site-write.mjs'

const filename = 'site-history.sqlite3'
const stat = path => lstatSync(path, { throwIfNoEntry: false, bigint: true })

// Keep the website database separate from React history even when a folder
// changes type. Never let a replaced project directory or sidecar redirect a
// writer. SQLite uses a rollback journal, including for crash recovery.
function location(base, id, create = false) {
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw Error('Invalid website project.')
  if (create) mkdirSync(base, { recursive: true, mode: 0o700 })
  const folder = join(base, id)
  for (const dir of [base, folder]) {
    if (create && dir === folder) mkdirSync(dir, { recursive: true, mode: 0o700 })
    const info = stat(dir)
    if (!info) return
    if (!info.isDirectory()) throw Error('Website library folder unavailable.')
  }
  const path = join(folder, filename)
  const journal = stat(path + '-journal')
  if ((journal && (!journal.isFile() || journal.nlink !== 1n)) || stat(path + '-wal') || stat(path + '-shm')) {
    throw Error('Website library journal unavailable.')
  }
  let file = stat(path)
  if (!file && create && !journal) {
    closeSync(openSync(path, 'wx', 0o600))
    file = stat(path)
  }
  if (!file && !journal) return
  if (!file?.isFile() || file.nlink !== 1n) throw Error('Website library file unavailable.')
  return { path, dev: file.dev, ino: file.ino }
}

// Rule values are immutable. A version links to them in author order, with
// positions from that save. Layout-only shifts in source are not new styles.
const schema = `
  CREATE TABLE IF NOT EXISTS elements (
    id INTEGER PRIMARY KEY, file TEXT NOT NULL, key TEXT NOT NULL, label TEXT NOT NULL,
    line INTEGER NOT NULL, column INTEGER NOT NULL, signature TEXT NOT NULL,
    UNIQUE(file, key)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS versions (
    id INTEGER PRIMARY KEY, element INTEGER NOT NULL REFERENCES elements(id), saved INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS by_element ON versions(element);
  CREATE TABLE IF NOT EXISTS rules (
    id INTEGER PRIMARY KEY, digest BLOB NOT NULL UNIQUE, data TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS matches (
    version INTEGER NOT NULL REFERENCES versions(id), position INTEGER NOT NULL,
    rule INTEGER NOT NULL REFERENCES rules(id), line INTEGER NOT NULL, column INTEGER NOT NULL,
    PRIMARY KEY(version, position)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS by_rule ON matches(rule);
  CREATE TABLE IF NOT EXISTS git_state (
    id INTEGER PRIMARY KEY CHECK(id=1), head TEXT NOT NULL, branch TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS git_commits (
    hash TEXT PRIMARY KEY, date INTEGER NOT NULL, author TEXT NOT NULL, subject TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS git_links (
    version INTEGER PRIMARY KEY REFERENCES versions(id), hash TEXT NOT NULL REFERENCES git_commits(hash),
    before_id INTEGER REFERENCES versions(id), position INTEGER NOT NULL UNIQUE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS version_floor (reserved INTEGER NOT NULL) STRICT;`

// A Git-only design sorts just before its next live save. Linked saves keep
// their original place, even when commit dates run backwards.
export const siteOrder = (direction = 'ASC') =>
  ['COALESCE(g.before_id,v.id)', '(g.before_id IS NULL)', 'g.position'].map(term => term + ' ' + direction).join(', ')
const schemaVersion = db => {
  const version = db.prepare('PRAGMA user_version').get().user_version
  if (version > 1) throw Error('Newer website library. Update Pentomi.')
  return version
}

function ruleData({ file, key, kind, selector, conditions, declarations }) {
  return JSON.stringify({
    file, key, kind, selector,
    conditions: conditions.map(({ type, query }) => ({ type, query })),
    declarations: declarations.map(({ property, value, important }) => ({ property, value, important })),
  })
}

function writer(db) {
  const findRule = db.prepare('SELECT id FROM rules WHERE digest=?')
  const addRule = db.prepare('INSERT INTO rules (digest, data) VALUES (?,?)')
  const find = db.prepare('SELECT id, label, line, column, signature FROM elements WHERE file=? AND key=?')
  const add = db.prepare('INSERT INTO elements (file, key, label, line, column, signature) VALUES (?,?,?,?,?,?)')
  const update = db.prepare('UPDATE elements SET label=?, line=?, column=?, signature=? WHERE id=?')
  const save = db.prepare(`INSERT INTO versions (id, element, saved)
    SELECT max(coalesce((SELECT max(id) FROM versions),0),
      coalesce((SELECT reserved FROM version_floor),0)) + 1, ?, ?`)
  const link = db.prepare('INSERT INTO matches (version, position, rule, line, column) VALUES (?,?,?,?,?)')

  function batch() {
    const ids = new WeakMap()
    return rule => {
      if (ids.has(rule)) return ids.get(rule)
      const data = ruleData(rule)
      const digest = createHash('sha256').update(data).digest()
      const id = findRule.get(digest)?.id ?? addRule.run(digest, data).lastInsertRowid
      ids.set(rule, id)
      return id
    }
  }
  function insert(id, date, rules, order) {
    const version = save.run(id, date).lastInsertRowid
    rules.forEach((rule, i) => link.run(version, i, order[i], rule.line, rule.column))
    return version
  }

  function record(pages) {
    const now = Date.now()
    const ruleId = batch()
    let count = 0
    for (const { file, elements, locations } of pages) {
      for (const { key, label, line, column, rules } of elements) {
        if (!rules.length) continue
        const order = rules.map(ruleId)
        const signature = JSON.stringify(order)
        const before = find.get(file, key)
        const id = before?.id ?? add.run(file, key, label, line, column, signature).lastInsertRowid
        // Only the recorder gets this index. It publishes it after COMMIT.
        // A removed element can still have its old coordinates in SQLite.
        locations?.set(line + ':' + column, id)
        if (before && (before.signature !== signature || before.label !== label ||
            before.line !== line || before.column !== column)) {
          update.run(label, line, column, signature, id)
        }
        if (before?.signature === signature) continue
        insert(id, now, rules, order)
        count++
      }
    }
    return count
  }
  return { record, insert, batch }
}

// Use the same order for the Mac library and the browser. Bound browser
// responses while iterating and discard a partially read oldest version.
function versionsFor(db, element, bounded = false) {
  const versions = []
  const rows = db.prepare(schemaVersion(db) ? `SELECT v.id, v.saved, g.hash, g.before_id, c.date FROM versions v
    LEFT JOIN git_links g ON g.version=v.id LEFT JOIN git_commits c ON c.hash=g.hash WHERE v.element=?
    ORDER BY ${siteOrder('DESC')}`
    : 'SELECT id, saved FROM versions WHERE element=? ORDER BY id DESC')
  const rules = db.prepare(`SELECT r.data, m.line, m.column FROM matches m
    JOIN rules r ON r.id=m.rule WHERE m.version=? ORDER BY m.position`)
  let metadata
  let remaining = 2 * 1024 * 1024
  for (const { id, saved, hash, before_id, date } of rows.iterate(element)) {
    if (bounded && versions.length === 500) return { versions, truncated: true }
    const version = { id, saved: bounded && hash ? date : saved, rules: [] }
    if (hash) {
      // Site scripts share the inspector's origin. Only the desktop gets
      // commit identifiers, author names and subjects.
      if (bounded) version.git = true
      else {
        metadata ??= db.prepare('SELECT hash, date, author, subject FROM git_commits WHERE hash=?')
        version.git = { ...metadata.get(hash) }
        version.imported = before_id !== null
      }
    }
    for (const { data, line, column } of rules.iterate(id)) {
      if (bounded && (remaining -= Buffer.byteLength(data)) < 0) return { versions, truncated: true }
      version.rules.push({ ...JSON.parse(data), line, column })
    }
    versions.push(version)
  }
  return { versions, truncated: false }
}

export function openSiteHistory(base, id) {
  const file = location(base, id, true)
  const db = new DatabaseSync(pathToFileURL(file.path).href + '?mode=rw', { allowExtension: false })
  try {
    db.exec('PRAGMA busy_timeout=600; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON')
    schemaVersion(db)
    db.exec('BEGIN IMMEDIATE;' + schema + 'PRAGMA user_version=1; COMMIT')
    const write = writer(db)
    function checkFile() {
      const current = location(base, id)
      if (current?.dev !== file.dev || current.ino !== file.ino) throw Error('Website library changed.')
    }
    function transaction(action) {
      checkFile()
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = action(db, write)
        checkFile()
        db.exec('COMMIT')
        return result
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    }
    return {
      writer: createWriter(db, () => {
        checkFile()
        if (id !== projectId(process.cwd())) throw Error('The website folder changed. Restart the preview.')
      }),
      record: pages => transaction(() => write.record(pages)),
      transaction,
      timeline(element) {
        checkFile()
        return versionsFor(db, element, true)
      },
      close() { if (db.isOpen) db.close() },
    }
  } catch (error) {
    db.close()
    throw error
  }
}

export function readSiteHistory(base, id, empty, read) {
  if (!location(base, id)) return empty
  return readLibrary(base, id, empty, db => read(db, schemaVersion(db)), filename)
}

export function siteLibrary(base, id, selection) {
  if (selection !== undefined && (typeof selection?.file !== 'string' || typeof selection.key !== 'string')) return []
  return readSiteHistory(base, id, [], (db, schema) => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='elements'").get()) return []
    if (!selection) {
      const totals = schema ? `SELECT element, count(*) AS count, count(g.hash) AS gitLinks,
          max(v.id) FILTER (WHERE g.before_id IS NULL) AS latest FROM versions v
          LEFT JOIN git_links g ON g.version=v.id GROUP BY element`
        : 'SELECT element, count(*) AS count, 0 AS gitLinks, max(id) AS latest FROM versions GROUP BY element'
      return db.prepare(`SELECT file, key, label, line, column, count, gitLinks, latest, saved FROM elements e
        JOIN (${totals}) v
          ON v.element=e.id
        JOIN versions latest_version ON latest_version.id=v.latest ORDER BY latest DESC`).all().map(row => ({ ...row }))
    }
    const row = db.prepare('SELECT id FROM elements WHERE file=? AND key=?').get(selection.file, selection.key)
    return row ? versionsFor(db, row.id).versions : []
  })
}
