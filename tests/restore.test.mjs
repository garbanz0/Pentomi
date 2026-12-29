import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

test('restore diffs change only the requested literal in the latest Player.tsx', t => {
  const temp = mkdtempSync(join(tmpdir(), 'pentomi-restore-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'app')
  mkdirSync(join(root, 'src'), { recursive: true })
  const file = 'src/Player.tsx'
  const player = join(root, file)
  const targets = { button: { file, name: 'PlayButton' }, cover: { file, name: 'AlbumArt' } }
  const names = Object.values(targets).map(target => target.name)
  const timelines = names.map(name => ({ type: 'versions', file, name }))

  function run(...requests) {
    const rows = execFileSync('cargo', [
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
    const responses = rows.trim().split('\n').map(row => JSON.parse(row))
    assert.equal(responses.length, requests.length)
    return responses
  }

  const original = readFileSync(join('apps/playground', file), 'utf8')
  const saved = original.replace('rounded-full', 'rounded-lg').replace('rounded-[3%]', 'rounded-[25%]')
  writeFileSync(player, saved)
  const record = source => ({ type: 'record', file, names, source })
  const [, , ...history] = run(record(original), record(saved), ...timelines)
  assert.deepEqual(history.map(row => row.versions.length), [2, 2])
  const [round, rectangle] = history[0].versions
  const [square, curved] = history[1].versions

  // An unrecorded edit moves the literal past a matching comment and changes its quotes.
  const latest = rectangle.className.replace('rounded-lg', 'rounded-xl')
  const comment = `// 🎧 <button className='${latest}' />\r\n`
  const body = saved
    .replace(`"${rectangle.className}"`, `'${latest}'`)
    .replace('onClick={onToggle}', "onClick={() => { console.count('play'); onToggle() }}")
    .replace(/\r?\n/g, '\r\n')
  const bytes = Buffer.from(comment + body)
  writeFileSync(player, bytes)

  const button = { type: 'diff', targetId: 'button', versionId: round.id }
  const cover = { type: 'diff', targetId: 'cover', versionId: square.id }
  const [playDiff, artDiff, ...invalid] = run(button, cover,
    { ...cover, versionId: curved.id },
    { ...button, versionId: square.id },
    { ...button, versionId: 999999 },
    { ...button, targetId: '../outside.tsx' },
    { ...button, file: '../outside.tsx' },
  )

  function verify({ patch, error }, name, before, version) {
    assert.ok(patch, error)
    assert.equal(patch.file, file)
    assert.equal(patch.name, name)
    assert.equal(patch.versionId, version.id)
    assert.equal(patch.fingerprint, createHash('sha256').update(bytes).digest('hex'))
    assert.equal(patch.before, before)
    assert.equal(patch.after, version.className)
    assert.equal(bytes.subarray(patch.start, patch.end).toString(), before)
    assert.equal(patch.line, bytes.subarray(0, patch.start).toString().split('\n').length)
    const applied = Buffer.concat([bytes.subarray(0, patch.start), Buffer.from(patch.after), bytes.subarray(patch.end)])
    assert.deepEqual(applied, Buffer.from(comment + body.replace(before, version.className)))
  }
  verify(playDiff, 'PlayButton', latest, round)
  verify(artDiff, 'AlbumArt', curved.className, square)
  assert.deepEqual(readFileSync(player), bytes)

  function refused(reply, reason = /\S/) {
    assert.match(reply.error, reason)
    assert.ok(!('patch' in reply))
    assert.ok(!reply.ok)
  }
  for (const reply of invalid) refused(reply)
  for (const [unsafe, reason] of [
    [body.replace(`className='${latest}'`, 'className={computed}'), /literal className/i],
    [body.replace('<PlayButton playing=', '<PlayButton /><PlayButton playing='), /multiple JSX/i],
    [body.replaceAll('PlayButton', 'RenamedButton'), /missing/i],
    [body.replace('return (', 'if (playing) return <button className="other" />\n  return ('), /one intrinsic JSX root/i],
    [body + '\nfunction PlayButton() { return <button className="other" /> }', /ambiguous component/i],
    [body + '\nconst broken =', /invalid TSX/i],
  ]) {
    assert.notEqual(unsafe, body)
    writeFileSync(player, unsafe)
    // Supply an up-to-date fingerprint so the write path must check the root itself.
    const fingerprint = createHash('sha256').update(unsafe).digest('hex')
    const [diff, restore, ...unchanged] = run(button, { ...button, type: 'restore', fingerprint }, ...timelines)
    refused(diff, reason)
    refused(restore, reason)
    assert.deepEqual(unchanged, history)
    assert.equal(readFileSync(player, 'utf8'), unsafe)
  }

  const outside = join(temp, 'outside.tsx')
  writeFileSync(outside, bytes)
  rmSync(player)
  symlinkSync(outside, player)
  // Give the traversal its own matching history so version ownership cannot mask a path bug.
  targets.traversal = { file: '../outside.tsx', name: 'PlayButton' }
  const [, external] = run(
    { ...record(original), file: targets.traversal.file },
    { type: 'versions', ...targets.traversal },
  )
  const escaped = { targetId: 'traversal', versionId: external.versions[0].id }
  const [symlink, traversal, write, ...after] = run(
    button,
    { type: 'diff', ...escaped },
    { type: 'restore', ...escaped, fingerprint: playDiff.patch.fingerprint },
    ...timelines,
  )
  refused(symlink, /symlink/i)
  refused(traversal, /inside the project/i)
  refused(write, /inside the project/i)
  assert.deepEqual(readFileSync(outside), bytes)
  assert.deepEqual(after, history)
})
