import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { library } from '../apps/mac/library.mjs'
import { captureEnabled, gallery } from '../packages/vite-plugin/src/gallery.ts'

const file = 'src/Controls.tsx'
const key = 'Button#active#1'
const image = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAAAfQ8JK0tP+BiOh/AAA='
const author = 'Ada & Sam'
const subject = '<tag> "Round" — Sam’s choice'

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'pentomi-readers-'))
  const dir = join(base, 'project')
  mkdirSync(dir)
  const path = join(dir, 'history.sqlite3')
  const db = new DatabaseSync(path)
  t.after(() => {
    db.close()
    rmSync(base, { recursive: true, force: true })
  })
  db.exec(`CREATE TABLE versions (
      id INTEGER PRIMARY KEY, file TEXT, component TEXT, class_name TEXT, saved_at INTEGER
    );
    INSERT INTO versions VALUES
      (1,'src/Controls.tsx','Button#active#1','blue',100),
      (2,'src/Controls.tsx','Button#active#1','mint',200),
      (3,'src/Controls.tsx','Button#active#0','white',300),
      (4,'src/Other.tsx','Button#active#1','grey',400);`)
  const list = () => library(base, 'project')
  const read = () => library(base, 'project', { file, key })
  const run = op => gallery(path, file, key, op, true)
  return { path, db, list, read, run }
}

// A linked live save and three Git-only versions. IDs and commit dates
// deliberately disagree with the order of the commits.
function addHistory(db) {
  db.exec(`CREATE TABLE git_links (
      version_id INTEGER PRIMARY KEY, commit_hash TEXT, before_id INTEGER, position INTEGER
    );
    CREATE TABLE git_commits (
      hash TEXT PRIMARY KEY, committed_at INTEGER, author TEXT, subject TEXT
    ) WITHOUT ROWID;
    CREATE VIEW version_timeline AS
      SELECT v.*, g.before_id, g.position, g.commit_hash, c.author, c.subject, c.committed_at,
             COALESCE(g.before_id, v.id) AS anchor
      FROM versions v LEFT JOIN git_links g ON g.version_id=v.id
      LEFT JOIN git_commits c ON c.hash=g.commit_hash;
    INSERT INTO versions VALUES
      (9, 'src/Controls.tsx','Button#active#1','lime',50),
      (10,'src/Controls.tsx','Button#active#1','red',500),
      (11,'src/Controls.tsx','Button#active#1','orange',600);
    INSERT INTO git_links VALUES (11,'a',1,0), (1,'b',NULL,1), (10,'c',2,2), (9,'d',2,3);`)
  const insert = db.prepare('INSERT INTO git_commits VALUES (?,?,?,?)')
  for (const [hash, date] of [['a', 600], ['b', 450], ['c', 500], ['d', 50]]) insert.run(hash, date, author, subject)
}

test('Mac reads legacy and imported timelines atomically and keeps the live save current', t => {
  const { path, db, list, read } = fixture(t)
  const original = readFileSync(path)
  const live = { id: 2, style: 'mint', saved: 200 }
  const previous = { id: 1, style: 'blue', saved: 100 }
  assert.deepEqual(list().map(row => row.latest), [4, 3, 2])
  assert.deepEqual(read().map(row => ({ ...row })), [live, previous])
  assert.deepEqual(readFileSync(path), original)
  db.exec('BEGIN IMMEDIATE')
  addHistory(db)
  assert.deepEqual(list().map(row => row.count), [1, 1, 2])
  db.exec('COMMIT')
  const imported = readFileSync(path)
  const git = (hash, date) => ({ hash, date, author, subject })
  assert.deepEqual(list().at(-1), { file, key, count: 5, latest: 2, saved: 200, revision: 0, gitLinks: 4 })
  assert.deepEqual(read(), [
    live,
    { id: 9, style: 'lime', saved: 50, imported: true, git: git('d', 50) },
    { id: 10, style: 'red', saved: 500, imported: true, git: git('c', 500) },
    { ...previous, git: git('b', 450) },
    { id: 11, style: 'orange', saved: 600, imported: true, git: git('a', 600) },
  ])
  assert.deepEqual(readFileSync(path), imported)
  const summary = list().at(-1)
  db.exec('DELETE FROM git_links WHERE version_id = 1')
  assert.deepEqual(list().at(-1), { ...summary, gitLinks: 3 })
  assert.deepEqual(read()[3], previous)
})

test('gallery keeps annotations and accepts live pixels only for the latest recorded version', t => {
  const { path, db, list, run } = fixture(t)
  captureEnabled(path, file, key, true)
  run({ type: 'edit', id: 1, name: 'Pinned save', pinned: true })
  run({ type: 'capture', id: 1, kind: 'recreated', image })
  addHistory(db)
  run({ type: 'edit', id: 11, name: 'First commit', pinned: true })
  run({ type: 'capture', id: 11, kind: 'recreated', image })
  const capture = id => run({ type: 'capture', id, kind: 'live', image })
  for (const id of [1, 9, 10, 11]) assert.throws(() => capture(id), /Save changed/)
  capture(2)
  assert.deepEqual(run({ type: 'get', ids: [1, 2, 11] }), [
    { id: 1, name: 'Pinned save', pinned: true, image, kind: 'recreated' },
    { id: 2, name: '', pinned: false, image, kind: 'live' },
    { id: 11, name: 'First commit', pinned: true, image, kind: 'recreated' },
  ])
  assert.equal(list().at(-1).revision, 5)
  db.exec("INSERT INTO versions VALUES (12,'src/Controls.tsx','Button#active#1','purple',150)")
  assert.throws(() => capture(2), /Save changed/)
  capture(12)
  assert.deepEqual(list()[0], { file, key, count: 6, latest: 12, saved: 150, revision: 6, gitLinks: 4 })
})
