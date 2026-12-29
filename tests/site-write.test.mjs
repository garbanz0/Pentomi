import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync,
  rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'
import { projectId } from '../apps/mac/library.mjs'

// As in the preview child, load the file checks after entering the project.
// Node runs this test file in its own process.
const previous = process.cwd()
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'Pentomi #47 ')))
const root = join(temp, 'website')
mkdirSync(root)
process.chdir(root)
after(() => {
  process.chdir(previous)
  rmSync(temp, { recursive: true, force: true })
})
const { openSiteHistory } = await import('../apps/mac/site-history.mjs')
const { stamp } = await import('../apps/mac/site-files.mjs')

const file = 'style sheet.css'
const id = projectId(root)
const css = radius => '\uFEFF/* 🔈 café */\r\n.track { border-radius: ' + radius + 'px; }\r\n'
const read = () => readFileSync(file, 'utf8')
const declaration = source => source.match(/border-radius:[^;]+;/)[0]
const edit = n => ({
  file, before: read(), after: css(n), stamp: stamp(statSync(file, { bigint: true })),
  detail: { saved: n, option: { file, from: declaration(read()), to: declaration(css(n)) } },
})
const check = () => {}

function fixture(t) {
  const base = mkdtempSync(join(temp, 'library '))
  const path = join(base, id, 'site-history.sqlite3')
  writeFileSync(file, css(30), { mode: 0o640 })
  t.after(() => {
    assert.deepEqual(readdirSync(root), [file])
    unlinkSync(file)
  })
  function open() {
    const history = openSiteHistory(base, id)
    t.after(() => history.close())
    return history
  }
  return { base, path, open }
}

test('undo survives restart, preserves exact bytes and mode, and stores only the inverse range', t => {
  const { open, path } = fixture(t)
  const first = open()
  assert.equal(first.writer.latest(), null)
  const change = edit(3)
  first.writer.apply(change, check) // Empty replacement in the common prefix/suffix diff.
  assert.equal(read(), css(3))
  assert.equal(statSync(file).mode & 0o777, 0o640)
  const latest = first.writer.latest()
  assert.deepEqual(latest, { id: 1, file, detail: change.detail, available: true })
  first.close()
  assert.ok(!readFileSync(path).includes('café'))
  const { writer } = open()
  assert.deepEqual(writer.latest(), latest)
  writer.undo(latest.id, check)
  assert.deepEqual(readFileSync(file), Buffer.from(css(30)))
  assert.equal(statSync(file).mode & 0o777, 0o640)
  assert.equal(writer.latest(), null)
  writer.apply(edit(300), check) // Inverse is a deletion.
  assert.ok(writer.latest().id > latest.id)
  assert.throws(() => writer.undo(latest.id, check), /latest/)
  writer.undo(writer.latest().id, check)
  assert.equal(read(), css(30))
})

test('the ten latest website edits undo newest first and do not overwrite a later editor save', t => {
  const { open } = fixture(t)
  const { writer } = open()
  for (let n = 1; n <= 12; n++) writer.apply(edit(n), check)
  const last = writer.latest()
  assert.throws(() => writer.undo(last.id, () => writeFileSync(file, css(11))), /changed/)
  assert.equal(read(), css(11))
  assert.equal(writer.latest().available, false)
  assert.throws(() => writer.undo(last.id, check), /overwrite/)
  writeFileSync(file, css(12))
  for (let n = 12; n > 2; n--) {
    const latest = writer.latest()
    assert.equal(latest.detail.saved, n)
    writer.undo(latest.id, check)
    assert.equal(read(), css(n - 1))
  }
  assert.equal(writer.latest(), null)
})

test('preflight, confirmation and the final rename refuse unsafe or stale edits without creating undo', t => {
  const { open } = fixture(t)
  const { writer } = open()
  const stale = edit(2)
  writeFileSync('replacement', stale.before)
  renameSync('replacement', file)
  assert.throws(() => writer.apply(stale, check), /changed/)
  assert.throws(() => writer.apply(edit(3), () => { throw Error('Script changed') }), /Script changed/)
  assert.equal(read(), css(30))
  assert.throws(() => writer.apply(edit(4), () => writeFileSync(file, css(20))), /changed/)
  assert.equal(read(), css(20))
  chmodSync(file, 0o444)
  assert.throws(() => writer.apply(edit(5), check), /read-only/)
  chmodSync(file, 0o640)
  for (const link of [linkSync, symlinkSync]) {
    const outside = join(temp, 'outside.css')
    assert.throws(() => writer.apply(edit(6), () => {
      renameSync(file, outside)
      link(outside, file)
    }), /changed/)
    assert.equal(readFileSync(outside, 'utf8'), css(20))
    unlinkSync(file)
    renameSync(outside, file)
  }
  assert.equal(writer.latest(), null)
})

test('a killed writer cannot publish a staged change or lose the previous undo', t => {
  const { open, base } = fixture(t)
  const first = open()
  first.writer.apply(edit(12), check)
  const latest = first.writer.latest()
  first.close()
  const module = new URL('../apps/mac/site-history.mjs', import.meta.url)
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { openSiteHistory } from '${module}'
    const { writer } = openSiteHistory(process.argv[1], process.argv[2])
    writer.apply(JSON.parse(process.argv[3]), () => process.kill(process.pid, 'SIGKILL'))
  `, base, id, JSON.stringify(edit(4))])
  assert.equal(child.signal, 'SIGKILL', child.stderr.toString())
  const { writer } = open()
  assert.deepEqual(writer.latest(), latest)
  assert.equal(read(), css(12))
  writer.undo(latest.id, check)
  assert.equal(read(), css(30))
})

test('failed final commits on both sides of undo recover from source bytes without replay', t => {
  const { open, path } = fixture(t)
  const db = new DatabaseSync(path, { open: false })
  const first = open()
  db.open()
  t.after(() => db.close())
  db.exec("CREATE TRIGGER fail AFTER UPDATE OF pending ON site_undo WHEN new.pending IS NULL BEGIN SELECT RAISE(ABORT, 'stop'); END")
  assert.throws(() => first.writer.apply(edit(14), check), /replaced/)
  first.close()
  db.exec('DROP TRIGGER fail')
  assert.equal(read(), css(14))
  const second = open()
  const latest = second.writer.latest()
  assert.equal(latest.available, true)
  db.exec("CREATE TRIGGER fail AFTER DELETE ON site_undo BEGIN SELECT RAISE(ABORT, 'stop'); END")
  assert.throws(() => second.writer.undo(latest.id, check), /replaced/)
  second.close()
  db.exec('DROP TRIGGER fail')
  assert.equal(read(), css(30))
  assert.equal(open().writer.latest(), null)
})

test('an uncommitted backup or damaged recovery range never reaches the source', t => {
  const { open, path } = fixture(t)
  const { writer } = open()
  const db = new DatabaseSync(path)
  t.after(() => db.close())
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON site_undo BEGIN SELECT RAISE(ABORT, 'stop'); END")
  assert.throws(() => writer.apply(edit(2), check))
  assert.equal(read(), css(30))
  assert.equal(writer.latest(), null)
  db.exec('DROP TRIGGER fail')
  writer.apply(edit(10), check)
  const { detail } = writer.latest()
  db.prepare('UPDATE site_undo SET detail=?').run(JSON.stringify({ ...detail, option: { ...detail.option, from: 'color:red' } }))
  assert.equal(writer.latest().available, false)
  db.prepare('UPDATE site_undo SET detail=?').run(JSON.stringify(detail))
  db.exec('UPDATE site_undo SET original=zeroblob(10)')
  const latest = writer.latest()
  assert.equal(latest.available, false)
  assert.throws(() => writer.undo(latest.id, check), /verify/)
  assert.equal(read(), css(10))
})
