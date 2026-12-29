import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'pentomi-write-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'app')
  mkdirSync(join(root, 'src'), { recursive: true })
  const file = 'src/Player.tsx'
  const player = join(root, file)
  const targets = { button: { file, name: 'PlayButton' }, cover: { file, name: 'AlbumArt' } }
  const names = Object.values(targets).map(target => target.name)
  const timelines = names.map(name => ({ type: 'versions', file, name }))
  const record = source => ({ type: 'record', file, names, source })

  // Each batch starts a fresh engine against the same isolated project and database.
  function run(...requests) {
    const output = execFileSync('cargo', [
      'run', '--locked', '--quiet', '--manifest-path', resolve('crates/engine/Cargo.toml'),
    ], {
      cwd: root, encoding: 'utf8',
      env: {
        ...process.env,
        PENTOMI_DATA_DIR: join(temp, 'history'),
        PENTOMI_TARGETS: JSON.stringify(targets),
      },
      input: requests.map(request => JSON.stringify(request)).join('\n') + '\n',
    })
    const replies = output.trim().split('\n').map(line => JSON.parse(line))
    assert.equal(replies.length, requests.length)
    return replies
  }

  const original = readFileSync(join('apps/playground', file), 'utf8')
  const current = '// 🎧\r\n' + original.replace('rounded-full', 'rounded-lg')
    .replace('rounded-[3%]', 'rounded-[25%]')
    .replace('onClick={onToggle}', "onClick={() => { console.count('play'); onToggle() }}")
    .replace(/\r?\n/g, '\r\n')
  writeFileSync(player, current)
  const [, , ...initial] = run(record(original), record(current), ...timelines)
  assert.deepEqual(initial.map(row => row.versions.length), [2, 2])
  for (const timeline of initial) {
    assert.equal(timeline.undoId, null)
    assert.equal(timeline.undoTarget, null)
    assert.equal(timeline.undoDepth, 0)
    assert.equal(timeline.undoStale, false)
  }
  function review(targetId = 'button') {
    const versionId = initial[targetId === 'button' ? 0 : 1].versions[0].id
    const [{ patch, error }] = run({ type: 'diff', targetId, versionId })
    assert.ok(patch, error)
    return { type: 'restore', targetId, versionId, fingerprint: patch.fingerprint }
  }
  return { player, temp, current, targets, timelines, run, record, initial, review }
}

function refused(reply) {
  assert.match(reply.error, /\S/)
  assert.ok(!reply.ok)
}

test('restore changes only the button literal and a restarted engine undoes it byte for byte', t => {
  const { player, current, targets, timelines, run, record, initial, review } = fixture(t)
  const expected = current.replace('rounded-lg', 'rounded-full')
  const [applied, button, cover] = run(review(), ...timelines)
  assert.equal(applied.ok, true, applied.error)
  assert.match(applied.undoId, /^[0-9a-f]{32}$/)
  assert.deepEqual(readFileSync(player), Buffer.from(expected))
  assert.deepEqual(button.versions.slice(0, 2), initial[0].versions)
  assert.equal(button.versions.length, 3)
  assert.equal(button.versions[2].className, initial[0].versions[0].className)
  assert.deepEqual(cover, { ...initial[1], undoDepth: 1, undoTarget: 'PlayButton' })

  // The next Vite session gets new target IDs. Its initial capture must not duplicate the restore.
  targets.newButton = targets.button
  delete targets.button
  const [, restarted] = run(record(expected), timelines[0])
  assert.deepEqual(restarted, button)
  assert.equal(restarted.undoId, applied.undoId)
  const undo = { type: 'undo', targetId: 'newButton', undoId: restarted.undoId }
  const [undone, restored, other] = run(undo, ...timelines)
  assert.deepEqual(undone, { ok: true, undoId: null })
  assert.deepEqual(readFileSync(player), Buffer.from(current))
  assert.equal(restored.undoId, null)
  assert.deepEqual(restored.versions.slice(0, 3), button.versions)
  assert.equal(restored.versions.length, 4)
  assert.equal(restored.versions[3].className, initial[0].versions[1].className)
  assert.deepEqual(other, initial[1])
  const [, repeated, replay] = run(record(current), timelines[0], undo)
  assert.deepEqual(repeated, restored)
  refused(replay)
  assert.deepEqual(readFileSync(player), Buffer.from(current))
})

test('same-length edits elsewhere in the file block stale restore and undo', t => {
  const { player, current, timelines, run, initial, review } = fixture(t)
  const stale = review()
  const changed = current.replace("count('play')", "count('next')")
  assert.notEqual(changed, current)
  writeFileSync(player, changed)
  const [blocked, ...history] = run(stale, ...timelines)
  refused(blocked)
  assert.match(blocked.error, /file changed/i)
  assert.deepEqual(readFileSync(player), Buffer.from(changed))
  assert.deepEqual(history, initial)

  const [fresh, ...restored] = run(review(), ...timelines)
  assert.equal(fresh.ok, true, fresh.error)
  const applied = changed.replace('rounded-lg', 'rounded-full')
  assert.deepEqual(readFileSync(player), Buffer.from(applied))
  const newer = applied.replace('rounded-[25%]', 'rounded-[12%]')
  assert.notEqual(newer, applied)
  writeFileSync(player, newer)
  const [denied, ...after] = run({ type: 'undo', targetId: 'button', undoId: fresh.undoId }, ...timelines)
  refused(denied)
  assert.match(denied.error, /file changed/i)
  assert.deepEqual(readFileSync(player), Buffer.from(newer))
  assert.deepEqual(after, restored.map(row => ({ ...row, undoId: null, undoStale: true })))

  // A new review of the other component starts a fresh chain at the
  // intervening edit. Undo must never jump across that boundary.
  const [next, art] = run(review('cover'), timelines[1])
  assert.equal(next.ok, true, next.error)
  assert.equal(art.undoDepth, 1)
  assert.equal(art.undoStale, false)
  const [undone, replayed, empty] = run({ type: 'undo', targetId: 'cover', undoId: next.undoId },
    { type: 'undo', targetId: 'button', undoId: fresh.undoId }, timelines[0])
  assert.equal(undone.ok, true, undone.error)
  refused(replayed)
  assert.equal(empty.undoDepth, 0)
  assert.deepEqual(readFileSync(player), Buffer.from(newer))
})

test('a second restore stacks across components and exposes a fresh undo token after each pop', t => {
  const { player, current, run, timelines, review } = fixture(t)
  const [first, ...history] = run(review(), ...timelines)
  assert.equal(first.ok, true, first.error)
  const oldUndo = { type: 'undo', targetId: 'button', undoId: first.undoId }
  const round = current.replace('rounded-lg', 'rounded-full')
  const cover = review('cover')
  chmodSync(player, 0o444)
  const [blocked, ...unchanged] = run(cover, ...timelines)
  refused(blocked)
  assert.deepEqual(readFileSync(player), Buffer.from(round))
  assert.deepEqual(unchanged, history)

  chmodSync(player, 0o644)
  const [second, button, art] = run(cover, ...timelines)
  assert.equal(second.ok, true, second.error)
  assert.deepEqual(readFileSync(player), Buffer.from(round.replace('rounded-[25%]', 'rounded-[3%]')))
  assert.notEqual(second.undoId, first.undoId)
  assert.equal(button.undoId, null)
  assert.equal(art.undoId, second.undoId)
  for (const timeline of [button, art]) {
    assert.equal(timeline.undoTarget, 'AlbumArt')
    assert.equal(timeline.undoDepth, 2)
  }
  refused(run(oldUndo)[0])
  // Undoing the cover recreates the exact file hash from the button restore.
  // That must not make its superseded recovery ID valid again.
  const [undone, stale, remaining] = run({ type: 'undo', targetId: 'cover', undoId: second.undoId }, oldUndo, timelines[0])
  assert.equal(undone.ok, true, undone.error)
  refused(stale)
  assert.deepEqual(readFileSync(player), Buffer.from(round))
  assert.equal(remaining.undoDepth, 1)
  assert.equal(remaining.undoTarget, 'PlayButton')
  assert.match(remaining.undoId, /^[0-9a-f]{32}$/)
  assert.notEqual(remaining.undoId, first.undoId)
  const undo = { ...oldUndo, undoId: remaining.undoId }
  chmodSync(player, 0o444)
  const [failed, preserved] = run(undo, timelines[0])
  refused(failed)
  assert.deepEqual(preserved, remaining)
  chmodSync(player, 0o644)
  const [last, replay, ...empty] = run(undo, undo, ...timelines)
  assert.equal(last.ok, true, last.error)
  refused(replay)
  assert.deepEqual(empty.map(row => row.undoDepth), [0, 0])
  assert.deepEqual(readFileSync(player), Buffer.from(current))
})

test('wrong identities, extra fields and matching bytes behind a symlink cannot authorize writes', t => {
  const { player, temp, current, run, initial, review, timelines } = fixture(t)
  const restore = review()
  run(
    { ...restore, targetId: 'cover' },
    { ...restore, versionId: initial[1].versions[0].id },
    { ...restore, after: 'injected' },
    { ...restore, fingerprint: null },
  ).forEach(refused)
  assert.deepEqual(readFileSync(player), Buffer.from(current))
  assert.deepEqual(run(...timelines), initial)

  function checkLink(request, bytes) {
    const outside = join(temp, 'outside.tsx')
    writeFileSync(outside, bytes)
    rmSync(player)
    symlinkSync(outside, player)
    refused(run(request)[0])
    assert.ok(lstatSync(player).isSymbolicLink())
    assert.deepEqual(readFileSync(outside), Buffer.from(bytes))
    rmSync(player)
    writeFileSync(player, bytes)
  }
  checkLink(restore, current)
  const [applied] = run(restore)
  assert.equal(applied.ok, true, applied.error)
  const undo = { type: 'undo', targetId: 'button', undoId: applied.undoId }
  run(
    { ...undo, targetId: 'cover' },
    { ...undo, undoId: '0'.repeat(32) },
    { ...undo, file: '../outside.tsx' },
  ).forEach(refused)
  const expected = current.replace('rounded-lg', 'rounded-full')
  assert.deepEqual(readFileSync(player), Buffer.from(expected))
  assert.equal(run(timelines[0])[0].undoId, undo.undoId)
  checkLink(undo, expected)
})
