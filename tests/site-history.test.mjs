import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { projectId } from '../apps/mac/library.mjs'
import { openSiteHistory, siteLibrary } from '../apps/mac/site-history.mjs'

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'Pentomi #45 '))
  const id = projectId(join(base, 'demo'))
  const folder = join(base, id)
  const path = join(folder, 'site-history.sqlite3')
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const open = () => {
    const history = openSiteHistory(base, id)
    t.after(() => history.close())
    return history
  }
  const read = selection => siteLibrary(base, id, selection)
  const count = () => {
    const db = new DatabaseSync(path, { readOnly: true })
    try { return db.prepare('SELECT count(*) AS n FROM rules').get().n }
    finally { db.close() }
  }
  return { base, id, folder, path, open, read, count }
}

const file = 'index.html'
const first = { file, key: '#one' }
const second = { file, key: '#two' }
const other = { file: 'shows/index.html', key: '#one' }
const button = ({ key }, rules) => ({ key, label: 'button' + key, line: 3, column: 7, rules })
const rule = value => ({
  key: '.save[1]', kind: 'linked', file: 'styles/main.css', selector: '.save',
  line: 4, column: 1, conditions: [{ type: 'media', query: '(max-width: 650px)' }],
  declarations: [
    { property: 'padding', value: '1.2em', important: false },
    { property: 'padding', value, important: true },
  ],
})
const inline = { ...rule('4px'), key: '#two', file, selector: 'style', kind: 'inline', conditions: [] }

test('one stored rule value serves several elements and pages, including after restart and reversion', t => {
  const { open, read, count } = fixture(t)
  function snapshot(size, local = inline) {
    const css = rule(size)
    return [
      { file, elements: [button(first, [css]), button(second, [css, local])] },
      { file: other.file, elements: [button(other, [rule(size)])] },
    ]
  }
  const history = open()
  assert.equal(history.record(snapshot('12px')), 3)
  assert.equal(count(), 2)
  assert.equal(history.record(snapshot('12px')), 0)
  const revised = { ...inline, declarations: [{ property: 'width', value: '6rem', important: false }] }
  assert.equal(history.record(snapshot('12px', revised)), 1)
  assert.equal(count(), 3)
  assert.deepEqual(read().map(({ file, key, count }) => ({ file, key, count })), [
    { ...second, count: 2 }, { ...other, count: 1 }, { ...first, count: 1 },
  ])
  const before = read()
  history.close()
  const resumed = open()
  assert.equal(resumed.record(snapshot('12px', revised)), 0)
  assert.equal(resumed.record([{ file, elements: [button(second, [])] }]), 0)
  assert.deepEqual(read(), before)
  assert.equal(resumed.record(snapshot('10%', revised)), 3)
  assert.equal(resumed.record(snapshot('12px', revised)), 3)
  assert.equal(count(), 4)
  assert.deepEqual(read(first).map(v => v.rules), [[rule('12px')], [rule('10%')], [rule('12px')]])
  assert.deepEqual(read(second).map(v => v.rules), [
    [rule('12px'), revised], [rule('10%'), revised], [rule('12px'), revised], [rule('12px'), inline],
  ])
  assert.deepEqual(read(first).map(v => v.rules), read(other).map(v => v.rules))
  for (const row of read()) {
    const versions = read(row)
    assert.equal(row.count, versions.length)
    assert.equal(row.latest, versions[0].id)
    assert.equal(row.saved, versions[0].saved)
    assert.ok(row.saved > 0 && row.saved <= Date.now())
    assert.ok(versions.slice(1).every((v, i) => v.id < versions[i].id))
  }
})

test('metadata moves without adding a save, but scope, priority and rule order are recorded', t => {
  const { open, read, path } = fixture(t)
  const history = open()
  const save = (rules, props = {}) => history.record([{ file, elements: [{ ...button(first, rules), ...props }] }])
  const a = rule('2vw')
  const b = { ...rule('6rem'), kind: 'embedded', file, key: 'style .save[1]' }
  const moved = { ...a, line: 14, column: 5, handler: 'privateClick()' }
  assert.equal(save([a, b]), 1)
  assert.equal(save([moved, b], { label: 'button.play', line: 9, column: 8, text: 'privateLabel' }), 0)
  const [{ label, line, column }] = read()
  assert.deepEqual({ label, line, column }, { label: 'button.play', line: 9, column: 8 })
  assert.deepEqual(read(first)[0].rules, [a, b])
  assert.equal(readFileSync(path).includes('privateClick'), false)
  assert.equal(readFileSync(path).includes('privateLabel'), false)
  const scope = { ...b, conditions: [{ type: 'supports', query: '(display: flex)' }] }
  const changed = { ...a, declarations: a.declarations.map(d => ({ ...d, important: false })) }
  assert.equal(save([b, a]), 1)
  assert.equal(save([scope, a]), 1)
  assert.equal(save([scope, changed]), 1)
  assert.deepEqual(read(first).map(v => v.rules), [[scope, changed], [scope, a], [b, a], [a, b]])
})

test('readers see complete transactions and failed batches roll back rule data and element links', t => {
  const { open, read, count } = fixture(t)
  const history = open()
  const page = size => ({ file, elements: [button(first, [rule(size)])] })
  history.record([page('1em')])
  const before = read()
  function* interrupted() {
    yield page('2em')
    assert.deepEqual(read(), before)
    assert.equal(count(), 1)
    yield { file: other.file, elements: [button(other, [{ ...inline, line: null }])] }
  }
  assert.throws(() => history.record(interrupted()), /NOT NULL constraint/)
  assert.equal(count(), 1)
  assert.deepEqual(read(), before)
  assert.equal(history.record([page('2em')]), 1)
  assert.equal(count(), 2)
  assert.deepEqual(read(first).map(v => v.rules), [[rule('2em')], [rule('1em')]])
})

test('reads do not create files, cross project boundaries or touch React history', t => {
  const { base, folder, path, open, read } = fixture(t)
  assert.deepEqual(read(), [])
  assert.ok(!existsSync(folder))
  mkdirSync(folder)
  const react = join(folder, 'history.sqlite3')
  writeFileSync(react, 'React only')
  assert.deepEqual(read(), [])
  assert.ok(!existsSync(path))
  open().record([{ file, elements: [button(first, [rule('3em')])] }])
  const bytes = readFileSync(path)
  assert.equal(statSync(path).mode & 0o077, 0)
  for (const selection of [null, {}, 'file', { key: [], file }, other]) assert.deepEqual(read(selection), [])
  assert.deepEqual(siteLibrary(base, projectId(join(base, 'another'))), [])
  assert.equal(read(first).length, 1)
  assert.deepEqual(readFileSync(path), bytes)
  assert.equal(readFileSync(react, 'utf8'), 'React only')
})

test('project and journal links and replaced databases cannot redirect an active recording', t => {
  const { base, folder, path, open, read } = fixture(t)
  const target = join(base, 'elsewhere')
  mkdirSync(target)
  assert.throws(() => openSiteHistory(base, '../project'), /Invalid website/)
  symlinkSync(target, folder, 'dir')
  assert.throws(open, /folder unavailable/)
  assert.throws(read, /folder unavailable/)
  unlinkSync(folder)
  const history = open()
  const before = readFileSync(path)
  for (const link of [linkSync, symlinkSync]) {
    const backup = join(target, 'db')
    renameSync(path, backup)
    link(backup, path)
    assert.throws(read, /file unavailable/)
    assert.throws(open, /file unavailable/)
    assert.throws(() => history.record([]), /file unavailable/)
    unlinkSync(path)
    renameSync(backup, path)
  }
  symlinkSync(join(target, 'sidecar'), path + '-journal')
  assert.throws(read, /journal unavailable/)
  assert.throws(() => history.record([]), /journal unavailable/)
  unlinkSync(path + '-journal')
  assert.deepEqual(readFileSync(path), before)
  renameSync(path, path + '.old')
  writeFileSync(path, 'replacement')
  assert.throws(() => history.record([]), /library changed/)
  assert.equal(readFileSync(path, 'utf8'), 'replacement')
})

test('the first read after an interrupted SQLite write recovers the last complete save', t => {
  const { open, read, path } = fixture(t)
  const history = open()
  history.record([{ file, elements: [button(first, [rule('7em')])] }])
  history.close()
  const before = read()
  // Spill uncommitted changes to disk in a separate, disposable process.
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite'
    const db = new DatabaseSync(process.argv[1])
    db.exec("PRAGMA cache_size=10; BEGIN IMMEDIATE; UPDATE elements SET label='Incomplete'; CREATE TABLE spill(data BLOB); INSERT INTO spill VALUES (zeroblob(1048576))")
    process.kill(process.pid, 'SIGKILL')
  `, path])
  assert.equal(result.signal, 'SIGKILL', result.stderr.toString())
  assert.ok(existsSync(path + '-journal'))
  assert.deepEqual(read(), before)
  assert.ok(!existsSync(path + '-journal'))
})
