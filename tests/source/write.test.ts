import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import type { ViteDevServer } from 'vite'
import type { Targets } from '../../packages/vite-plugin/src/discovery.ts'
import { startRecorder } from '../../packages/vite-plugin/src/recorder.ts'

function recorder(t: TestContext, targets?: Targets, files: Record<string, string> = {}) {
  const root = mkdtempSync(resolve('.history-test-'))
  mkdirSync(join(root, 'src'))
  for (const [file, source] of Object.entries(files)) writeFileSync(join(root, file), source)
  copyFileSync('apps/playground/src/styles.css', join(root, 'src/styles.css'))

  // Simulate Vite connections and file events. The recorder, Rust pipe and database are real.
  const watcher = new EventEmitter()
  const broadcasts = new EventEmitter()
  const ws = Object.assign(new EventEmitter(), { clients: new Set(), send: broadcasts.emit.bind(broadcasts) })
  const server = { config: { root, logger: console }, ws, watcher } as unknown as ViteDevServer
  const previous = process.env.PENTOMI_DATA_DIR
  process.env.PENTOMI_DATA_DIR = join(root, 'history')
  try {
    const stop = startRecorder(server, targets, undefined, !targets)
    t.after(async () => {
      await stop()
      rmSync(root, { recursive: true, force: true })
    })
  } finally {
    if (previous === undefined) delete process.env.PENTOMI_DATA_DIR
    else process.env.PENTOMI_DATA_DIR = previous
  }
  const host = '127.0.0.1:5173'
  function connect(remoteAddress = '127.0.0.1', origin = 'http://' + host, observe?: (reply: unknown) => void) {
    const socket = { OPEN: 1, readyState: 1 }
    const replies = new EventEmitter()
    if (observe) replies.on('pentomi:versions', observe)
    const client = { socket, send: replies.emit.bind(replies) }
    ws.clients.add(client)
    ws.emit('connection', socket, { headers: { host, origin }, socket: { remoteAddress } })
    return async (type: string, data: object) => {
      const channel = type === 'restore' || type === 'undo' ? 'write' : type
      const reply = once(replies, 'pentomi:' + channel, { signal: AbortSignal.timeout(120_000) })
      ws.emit('pentomi:request-' + type, { requestId: 'shared', ...data }, client)
      const [result] = await reply
      assert.equal(result.requestId, 'shared')
      return result
    }
  }
  return { root, watcher, broadcasts, connect }
}

test('only a local tab inspecting the matching component receives Git attribution', async t => {
  const file = 'src/Button.tsx'
  const source = `export const Button = ({active}) => <button className={active ? 'rounded' : 'p-2'} />`
  const { root, watcher, broadcasts, connect } = recorder(t, undefined, { [file]: source })
  const target = { file, name: 'Button#active#1' }
  const inspect = { ...target, includeGit: true }
  const local = connect()
  const external = connect('192.0.2.1')
  const foreign = connect('::1', 'http://localhost:8000')
  const unrelated: unknown[] = []
  connect(undefined, undefined, reply => unrelated.push(reply))
  for (const name of ['versions', 'counts', 'invalidate']) {
    broadcasts.on('pentomi:' + name, reply => unrelated.push(reply))
  }

  // Attach a commit to one recorded branch. Test the real recorder pipe
  // independently of the supervisor's scan, matching and import tests.
  const before = await local('versions', target)
  const git = { hash: 'f'.repeat(64), date: 1700000000000, author: 'Zoë', subject: 'Use <button> 🎧' }
  const db = new DatabaseSync(join(root, 'history', before.projectId, 'history.sqlite3'))
  try {
    db.prepare('INSERT INTO git_commits VALUES (?, ?, ?, ?)').run(git.hash, git.date, git.author, git.subject)
    db.prepare('INSERT INTO git_links VALUES (?, ?, NULL, 1)').run(before.versions[0].id, git.hash)
  } finally {
    db.close()
  }
  watcher.emit('change', join(root, file))
  const inspected = await local('versions', inspect)
  assert.deepEqual(inspected.versions, [{ ...before.versions[0], git }])
  assert.equal(inspected.css, before.css)
  assert.ok(unrelated.length > 0)
  assert.doesNotMatch(JSON.stringify(unrelated), /Zoë|Use <button>|f{64}/)
  const sibling = await local('versions', { ...inspect, name: 'Button#active#0' })
  assert.equal(sibling.versions[0].git, undefined)
  // Auto-capture still uses the original three-field request.
  assert.deepEqual((await local('versions', target)).versions, before.versions)
  for (const read of [external, foreign]) {
    assert.deepEqual((await read('versions', inspect)).versions, before.versions)
  }
  assert.ok((await local('versions', { ...inspect, includeGit: 'true' })).error)
  assert.ok((await local('versions', { ...inspect, other: 'field' })).error)
})

test('automatic watcher registration retires stale IDs and recovers branch history on re-add', async t => {
  const { root, watcher, broadcasts, connect } = recorder(t)
  const request = connect()
  const file = 'src/Button.tsx'
  const path = join(root, file)
  const target = { file, name: 'Button#active#1' }
  const other = { file, name: 'Button#active#0' }
  const original = `export const Button = ({active}) => <button className={active ? 'rounded-full' : 'p-2'} />`
  const changed = original.replace('rounded-full', 'rounded-xl')
  assert.match((await request('versions', target)).error, /Unknown component/)
  writeFileSync(path, original)
  watcher.emit('add', path)
  const first = await request('versions', target)
  const inactive = await request('versions', other)
  assert.equal(first.versions.length, 1)
  assert.equal(first.versions[0].className, 'rounded-full')
  assert.equal(inactive.versions[0].className, 'p-2')
  assert.notEqual(first.targetId, inactive.targetId)

  const invalidated = new Set<string>()
  broadcasts.on('pentomi:invalidate', ({ targetId }) => invalidated.add(targetId))
  writeFileSync(path, changed)
  watcher.emit('change', path)
  const latest = await request('versions', target)
  assert.deepEqual(invalidated, new Set([first.targetId, inactive.targetId]))
  assert.equal(latest.targetId, first.targetId)
  assert.equal(latest.versions.length, 2)
  assert.equal(latest.versions[1].className, 'rounded-xl')
  assert.deepEqual((await request('versions', other)).versions, inactive.versions)

  const diff = { targetId: first.targetId, versionId: first.versions[0].id }
  const { reviewId } = await request('diff', diff)
  assert.ok(reviewId)
  writeFileSync(path, 'export const Button = ({classes}) => <button className={classes} />')
  watcher.emit('change', path)
  assert.match((await request('versions', target)).error, /Unknown component/)
  assert.match((await request('diff', diff)).error, /Invalid diff/)
  writeFileSync(path, changed)
  watcher.emit('change', path)
  const recovered = await request('versions', target)
  assert.notEqual(recovered.targetId, first.targetId)
  assert.deepEqual(recovered.versions, latest.versions)
  assert.match((await request('restore', { ...diff, reviewId })).error, /Unknown component/)
  assert.equal(readFileSync(path, 'utf8'), changed)

  rmSync(path)
  watcher.emit('unlink', path)
  assert.match((await request('versions', target)).error, /Unknown component/)
  writeFileSync(path, changed)
  watcher.emit('add', path)
  const readded = await request('versions', target)
  assert.notEqual(readded.targetId, recovered.targetId)
  assert.deepEqual(readded.versions, latest.versions)
  assert.match((await request('diff', { ...diff, targetId: recovered.targetId })).error, /Invalid diff/)
  assert.ok((await request('diff', { ...diff, targetId: readded.targetId })).reviewId)
})

test('Vite binds a single-use restore review to its local browser socket', async t => {
  const file = 'src/Player.tsx'
  const original = readFileSync(join('apps/playground', file), 'utf8')
  const changed = original.replace('rounded-full', 'rounded-xl')
  const { root, watcher, connect } = recorder(t, { [file]: ['PlayButton', 'AlbumArt'] }, { [file]: original })
  const player = join(root, file)
  const first = connect()
  const second = connect('::ffff:127.0.0.1')
  const external = connect('192.0.2.1')
  const foreign = connect('::1', 'http://localhost:8000')
  const target = { file, name: 'PlayButton' }
  const { versions, targetId } = await first('versions', target)
  const request = { targetId, versionId: versions[0].id }
  writeFileSync(player, changed)
  watcher.emit('change', player)
  const { reviewId, patch } = await first('diff', request)
  assert.ok(reviewId)
  const restore = { ...request, reviewId }
  assert.ok((await second('restore', restore)).error)
  assert.ok((await first('restore', { ...restore, reviewId: 'unknown' })).error)
  assert.ok((await first('restore', { ...restore, versionId: 999 })).error)
  assert.ok((await first('restore', { ...restore, fingerprint: patch.fingerprint })).error)
  for (const other of [external, foreign]) {
    const diff = await other('diff', request)
    assert.match((await other('restore', { ...request, reviewId: diff.reviewId })).error, /local/)
  }
  // Even a byte-identical save invalidates a review. A pending reply cannot revive it.
  const pending = second('diff', request)
  watcher.emit('change', player)
  assert.match((await pending).error, /Review again/)
  assert.match((await first('restore', restore)).error, /Review again/)
  assert.equal(readFileSync(player, 'utf8'), changed)

  // A save that the watcher has yet to report still fails the engine check.
  const pendingSave = { ...request, reviewId: (await first('diff', request)).reviewId }
  writeFileSync(player, changed + '// New edit')
  assert.match((await first('restore', pendingSave)).error, /file changed/i)
  assert.equal(readFileSync(player, 'utf8'), changed + '// New edit')
  writeFileSync(player, changed)
  assert.match((await first('restore', pendingSave)).error, /Review again/)

  const fresh = { ...request, reviewId: (await first('diff', request)).reviewId }
  const applied = await first('restore', fresh)
  assert.equal(applied.ok, true, applied.error)
  assert.equal(readFileSync(player, 'utf8'), original)
  const next = await second('versions', target)
  assert.equal(next.undoId, applied.undoId)
  assert.equal(next.versions.length, 3)
  const undo = { targetId, undoId: next.undoId }
  assert.match((await external('undo', undo)).error, /local/)
  assert.ok((await second('undo', { ...undo, file })).error)
  assert.deepEqual(await second('undo', undo), { requestId: 'shared', ok: true, undoId: null })
  assert.match((await first('restore', fresh)).error, /Review again/)
  assert.equal(readFileSync(player, 'utf8'), changed)
})
