import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { captureEnabled, enabledTargets, gallery, type GalleryOp } from '../../packages/vite-plugin/src/gallery.ts'

// 2×2 VP8, lossless VP8L, and VP8X with an alpha channel.
const prefix = 'data:image/webp;base64,'
const opaque = prefix + 'UklGRjQAAABXRUJQVlA4ICgAAABwAQCdASoCAAIAAUAmJaACdAFAAAD+7lph3/998P/774f/33w/2LAA'
const lossless = prefix + 'UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAAAfQ8JK0tP+BiOh/AAA='
const alpha = prefix + 'UklGRlQAAABXRUJQVlA4WAoAAAAQAAAAAQAAAQAAQUxQSAUAAAAATU1NTQBWUDggKAAAAHABAJ0BKgIAAgABQCYloAJ0AUAAAP7uWmHf/33w//vvh//ffD/YsAA='
const file = 'src/UI.tsx'
const key = 'Button#active#1'
const other = 'Button#active#0'

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'pentomi-gallery-'))
  const path = join(dir, 'history.sqlite3')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = new DatabaseSync(path)
  t.after(() => db.close())
  db.exec(`CREATE TABLE versions (id INTEGER PRIMARY KEY, file TEXT, component TEXT, class_name TEXT);
    CREATE INDEX timeline ON versions(file, component, id);
    CREATE TABLE recovery (original TEXT);
    INSERT INTO recovery VALUES ('private code');
    INSERT INTO versions VALUES
      (1,'src/UI.tsx','Button#active#1','p-4'),
      (2,'src/UI.tsx','Button#active#1','p-6'),
      (3,'src/UI.tsx','Button#active#0','p-8'),
      (4,'src/Other.tsx','Button#active#1','p-4');`)
  const run = (op: GalleryOp) => gallery(path, file, key, op, true)
  const versions = db.prepare('SELECT * FROM versions ORDER BY id').all()
  const recovery = db.prepare('SELECT * FROM recovery').all()
  const unchanged = () => {
    assert.deepEqual(db.prepare('SELECT * FROM versions ORDER BY id').all(), versions)
    assert.deepEqual(db.prepare('SELECT * FROM recovery').all(), recovery)
  }
  return { db, path, run, unchanged }
}

test('browsing a missing or legacy gallery does not create a file, tables or grants', t => {
  const { path, run, db } = fixture(t)
  const before = readFileSync(path)
  const missing = join(path, '..', 'missing.sqlite3')
  for (const p of [missing, path]) {
    assert.deepEqual(enabledTargets(p), [])
    assert.equal(captureEnabled(p, file, key), false)
    assert.deepEqual(gallery(p, file, key, { type: 'list' }), [])
    assert.deepEqual(gallery(p, file, key, { type: 'get', ids: [1, 2] }), [])
  }
  assert.throws(() => gallery(missing, file, key, { type: 'edit', id: 1, name: 'old' }))
  assert.equal(existsSync(missing), false)
  assert.throws(() => captureEnabled(path, file, 'missing', true))
  assert.throws(() => run({ type: 'capture', id: 2, kind: 'live', image: opaque }), /disabled/)
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name LIKE 'gallery%'").get(), undefined)
  assert.deepEqual(readFileSync(path), before)
})

test('selective edits survive reopening and never cross a component, branch or project', t => {
  const { path, run, db, unchanged } = fixture(t)
  const saved = { id: 1, name: 'First draft', pinned: true, kind: null }
  run({ type: 'edit', id: 1, name: '  First draft  ' })
  assert.deepEqual(run({ type: 'edit', id: 1, pinned: true }), [saved])
  assert.deepEqual(run({ type: 'list' }), [saved])
  assert.deepEqual(run({ type: 'get', ids: [1, 2] }), [saved])
  const anotherProject = fixture(t)
  assert.deepEqual(anotherProject.run({ type: 'list' }), [])
  for (const id of [3, 4, 5]) {
    assert.throws(() => run({ type: 'edit', id, pinned: true }), /belong/)
    assert.throws(() => run({ type: 'get', ids: [1, id] }), /belong/)
    assert.throws(() => run({ type: 'capture', id, image: opaque, kind: 'recreated' }), /belong/)
  }
  assert.deepEqual(gallery(path, file, other, { type: 'list' }), [])
  assert.deepEqual(run({ type: 'edit', id: 1, name: '' }), [{ ...saved, name: '' }])
  assert.deepEqual(run({ type: 'edit', id: 1, pinned: false }), [{ ...saved, name: '', pinned: false }])
  assert.equal(db.prepare('SELECT MAX(revision) AS n FROM gallery').get()!.n, 4)
  unchanged()
})

test('latest live pixels win once, disabling capture clears only this branch and rejects pending uploads', t => {
  const { db, run, path, unchanged } = fixture(t)
  assert.equal(captureEnabled(path, file, key, true), true)
  assert.equal(captureEnabled(path, file, key), true)
  assert.equal(captureEnabled(path, file, other), false)
  assert.deepEqual(enabledTargets(path), [{ file, key }])
  captureEnabled(path, file, other, true)
  const live = { type: 'capture', kind: 'live', id: 2, image: alpha } as const
  const recreated = { ...live, kind: 'recreated', image: opaque } as const
  const item = { id: 2, name: 'Peach', pinned: true, kind: 'recreated' }
  run({ type: 'edit', id: 2, name: item.name, pinned: true })
  assert.throws(() => run({ ...live, id: 1 }), /Save changed/)
  assert.deepEqual(run(recreated), [item])
  run({ ...recreated, image: lossless })
  assert.deepEqual(run({ type: 'get', ids: [2] }), [{ ...item, image: opaque }])
  assert.deepEqual(run(live), [{ ...item, kind: 'live' }])
  run(recreated)
  run({ ...live, image: lossless })
  assert.deepEqual(run({ type: 'list' }), [{ ...item, kind: 'live' }])
  assert.deepEqual(run({ type: 'get', ids: [2] }), [{ ...item, kind: 'live', image: alpha }])
  assert.equal(db.prepare('SELECT MAX(revision) AS n FROM gallery').get()!.n, 3)
  gallery(path, file, other, { ...live, id: 3, image: lossless }, true)
  assert.equal(captureEnabled(path, file, key, false), false)
  assert.deepEqual(enabledTargets(path), [{ file, key: other }])
  assert.deepEqual(run({ type: 'get', ids: [2] }), [{ ...item, kind: null }])
  assert.throws(() => run(live), /disabled/)
  assert.throws(() => run(recreated), /disabled/)
  assert.equal(gallery(path, file, other, { type: 'get', ids: [3] })[0].image, lossless)
  gallery(path, file, other, { type: 'clear' })
  assert.equal(gallery(path, file, other, { type: 'get', ids: [3] })[0].image, undefined)
  assert.equal(captureEnabled(path, file, other), true)
  unchanged()
})

test('malformed operations, large batches and invalid WebP headers are rejected before any writes', t => {
  const { run, db, path } = fixture(t)
  const edit = { type: 'edit', id: 1 }
  const upload = { type: 'capture', id: 2, kind: 'live', image: alpha } as const
  for (const op of [
    null, {}, { type: 'delete' }, { type: 'list', file }, { type: 'clear', key }, edit,
    { ...edit, name: 42 }, { ...edit, name: 'a\nb' }, { ...edit, name: 'x'.repeat(81) },
    { ...edit, pinned: 'true' }, { ...edit, pinned: true, id: -1 }, { ...edit, pinned: true, image: null },
    { type: 'get', ids: [1, 2, 3, 4, 5, 6, 7, 8, 9] }, { type: 'get', ids: [1, 1] },
    { type: 'get', ids: [1, 2.3] }, { type: 'get', ids: ['1'] },
    { ...upload, kind: 'archive' }, { ...upload, extra: true },
  ]) assert.throws(() => run(op as GalleryOp), /Invalid|Unknown/)

  function change(url: string, offset: number, value: number) {
    const bytes = Buffer.from(url.slice(prefix.length), 'base64')
    bytes.writeUInt16LE(value, offset)
    return prefix + bytes.toString('base64')
  }
  for (const image of [
    'data:image/svg+xml,<svg/>', 'https://example.test/preview.webp', prefix + 'eA==',
    alpha + ' ', alpha.slice(0, -4), prefix + 'A'.repeat(131076), change(opaque, 4, 1000),
    change(opaque, 23, 0), change(opaque, 26, 513), change(opaque, 28, 0),
    change(lossless, 21, 512), change(alpha, 20, 18), change(alpha, 24, 24),
  ]) assert.throws(() => gallery(path, file, key, { ...upload, image }), /Invalid/)
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='gallery'").get(), undefined)
})

test('a concurrent read blocking commit rolls back both capture policy and image changes', t => {
  const { db, path, run, unchanged } = fixture(t)
  captureEnabled(path, file, key, true)
  run({ type: 'capture', id: 2, kind: 'live', image: alpha })
  db.exec('BEGIN; SELECT kind FROM gallery')
  assert.throws(() => captureEnabled(path, file, key, false), /locked|busy/)
  db.exec('COMMIT')
  assert.equal(captureEnabled(path, file, key), true)
  assert.equal(run({ type: 'get', ids: [2] })[0].image, alpha)
  captureEnabled(path, file, key, false)
  assert.equal(captureEnabled(path, file, key), false)
  assert.equal(run({ type: 'get', ids: [2] })[0].image, undefined)
  unchanged()
})

test('the project image budget evicts oldest pixels independently of pin and label edits', t => {
  const { path, run, db } = fixture(t)
  gallery(path, file, key, { type: 'capture', kind: 'recreated', image: alpha, id: 1 })
  // Start exactly at 32 MiB. Seed inert blobs in another timeline to avoid
  // hundreds of image conversions and separate SQLite transactions.
  db.exec(`WITH RECURSIVE n(i) AS (VALUES(10) UNION ALL SELECT i+1 FROM n WHERE i<351)
    INSERT INTO versions SELECT i, 'src/Card.tsx', 'Card', 'bg-black' FROM n;
    INSERT INTO gallery(version_id,kind,image,captured,revision)
      SELECT id,'live',zeroblob(CASE WHEN id=351 THEN 32768-(SELECT length(image) FROM gallery WHERE version_id=1)
        ELSE 98304 END),id,id FROM versions WHERE id>=10;`)
  const size = () => db.prepare('SELECT SUM(length(image)) AS total FROM gallery').get()!.total
  const limit = 32 * 1024 * 1024
  assert.equal(size(), limit)
  run({ type: 'edit', id: 1, name: 'Favourite', pinned: true })
  gallery(path, file, key, { type: 'capture', kind: 'live', image: opaque, id: 2 })
  const bytes = (url: string) => Buffer.from(url.slice(prefix.length), 'base64').length
  assert.equal(size(), limit - bytes(alpha) + bytes(opaque))
  assert.deepEqual(run({ type: 'get', ids: [1] }), [{ id: 1, name: 'Favourite', pinned: true, kind: null }])
  assert.equal(run({ type: 'get', ids: [2] })[0].image, opaque)
})
