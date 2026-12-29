import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { connectManager } from '../apps/mac/probe.mjs'
import { fixture, repo } from './support/git.mjs'

async function project(t) {
  const app = repo(t)
  const save = style => app.save('src/Badge.tsx', `export const Badge = () => <span className="${style}"/>`)
  app.save('package.json', JSON.stringify({ dependencies: { react: '19', vite: '8' } }))
  save('p-2')
  const head = app.commit()
  save('p-4')
  const { root } = fixture(t)
  const connect = () => connectManager(t, root, process.env.PENTOMI_TEST_BUNDLE)
  const { send, close } = await connect()
  const { id } = await send('add', null, app.root)
  return { app, save, head, send, close, connect, id, db: join(root, id, 'history.sqlite3') }
}

test('Mac cancels only the requested project, discards stale reviews and allows a fresh import', async t => {
  const { app, head, send, id, db } = await project(t)
  const second = repo(t)
  second.save('package.json', JSON.stringify({ dependencies: { react: '19', vite: '8' } }))
  const other = await send('add', null, second.root)
  const scanning = assert.rejects(send('git-scan', id), { message: 'Git scan cancelled.' })
  assert.deepEqual(await Promise.all([
    send('git-progress', id), send('git-progress', other.id),
    send('git-cancel', other.id), send('git-cancel', id),
  ]), ['scanning', null, false, true])
  await scanning
  assert.equal(await send('git-progress', id), null)
  await assert.rejects(send('git-import', id, { head }), /scan again/)

  await send('git-scan', id)
  const checking = assert.rejects(send('git-import', id, { head }), { message: 'Git import cancelled.' })
  assert.deepEqual(await Promise.all([
    send('git-progress', id), send('git-cancel', other.id), send('git-cancel', id),
  ]), ['checking', false, true])
  await checking
  assert.equal(await send('git-cancel', id), false)
  await assert.rejects(send('git-import', id, { head }), /scan again/)
  assert.equal(existsSync(db), false)

  await send('git-scan', id)
  app.setup('switch', '-qc', 'different')
  await assert.rejects(send('git-import', id, { head }), /scan again/)
  assert.equal(existsSync(db), false)
  app.setup('switch', '-q', 'main')
  await send('git-scan', id)
  assert.deepEqual(await send('git-import', id, { head }), { head, branch: 'main', imported: 1, linked: 0 })
})

test('Mac stays responsive during atomic saves and never reports a committed import as cancelled', async t => {
  const { app, save, head, send, close, connect, id, db } = await project(t)
  await send('git-scan', id)
  const initial = await send('git-import', id, { head })
  const next = app.commit()
  save('p-6')
  await send('git-scan', id)

  // An actual SQLite writer holds the second import at the transaction
  // boundary. A cancellation arriving this late must await the result.
  const lock = new DatabaseSync(db)
  lock.exec('BEGIN IMMEDIATE')
  const result = send('git-import', id, { head: next })
  try {
    const deadline = Date.now() + 15000
    while (await send('git-progress', id) === 'checking' && Date.now() < deadline) await delay(10)
    assert.equal(await send('git-progress', id), 'saving')
    assert.equal(await send('git-cancel', id), false)
    assert.equal((await send('state')).projects[1].id, id)
    assert.deepEqual(await send('git-status', id), initial)
    await assert.rejects(send('git-scan', id), /already in progress/)
    await assert.rejects(send('git-remove', id, { head }), /already in progress/)
    await assert.rejects(send('git-import', id, { head: next }), /already in progress/)
    await assert.rejects(send('start', id), /Wait for the Git update/)
    await assert.rejects(send('forget', id), /Wait for the Git update/)
  } finally {
    lock.close()
  }
  const refreshed = { head: next, branch: 'main', imported: 1, linked: 1 }
  assert.deepEqual(await result, refreshed)
  assert.deepEqual(await send('git-status', id), refreshed)
  assert.equal(await send('git-progress', id), null)

  // Closing the app waits for an already accepted removal. No stale
  // success or cancellation should be delivered to the closing window.
  const blocker = new DatabaseSync(db)
  blocker.exec('BEGIN IMMEDIATE')
  const removing = assert.rejects(send('git-remove', id, { head: next }), /supervisor stopped/)
  let closed
  try {
    assert.equal(await send('git-progress', id), 'removing')
    assert.equal(await send('git-cancel', id), false)
    closed = close()
    await delay(100)
  } finally {
    blocker.close()
  }
  await Promise.all([closed, removing])
  const restarted = await connect()
  assert.equal(await restarted.send('git-status', id), null)
  assert.equal((await restarted.send('library', id))[0].count, 2)
})

test('quitting while verifying Git history cancels the read and leaves no partial import', async t => {
  const { head, send, close, connect, id, db } = await project(t)
  await send('git-scan', id)
  const pending = assert.rejects(send('git-import', id, { head }), /supervisor stopped/)
  assert.equal(await send('git-progress', id), 'checking')
  await close()
  await pending
  assert.equal(existsSync(db), false)
  const restarted = await connect()
  assert.equal(await restarted.send('git-status', id), null)
  await assert.rejects(restarted.send('git-import', id, { head }), /scan again/)
})
