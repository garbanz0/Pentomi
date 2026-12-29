import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { connectManager } from '../apps/mac/probe.mjs'
import { harness } from './support/external.mjs'
import { populate } from './support/large-app.mjs'

// Follow only the descendants of our test supervisor. A developer may have
// other previews and recorders running on this Mac at the same time.
function children(supervisor) {
  assert.ok(Number.isInteger(supervisor) && supervisor > 1)
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8' })
    .trim().split('\n').map(line => line.trim().split(/\s+/))
  function child(parent, name) {
    const found = rows.filter(([, ppid, ...path]) => Number(ppid) === parent && basename(path.join(' ')) === name)
    assert.equal(found.length, 1, 'Expected one ' + name + ' child of the test process')
    return Number(found[0][0])
  }
  const preview = child(supervisor, 'node')
  return { preview, recorder: child(preview, 'pentomi-engine') }
}

async function released({ preview, recorder }, url) {
  for (const pid of [preview, recorder]) {
    await expect.poll(() => {
      try { process.kill(pid, 0); return false }
      catch (error) { if (error.code !== 'ESRCH') throw error; return true }
    }, { timeout: 12000 }).toBe(true)
  }
  await assert.rejects(fetch(url), error => error.cause?.code === 'ECONNREFUSED')
}

test('a large React project retains its undo across recorder and supervisor crashes', { timeout: 120000 }, async t => {
  const { page, create, action, versions } = await harness(t)
  const app = create()
  const { file, key, label, source, style, update } = populate(app, 300)
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-recovery-')))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  const open = () => connectManager(t, data, process.env.PENTOMI_TEST_BUNDLE)
  const manager = await open()
  const { id } = await manager.send('add', null, app.root)
  const station = action(label)
  const inspect = async (host, count) => {
    const state = await host.send('start', id)
    assert.equal(state.failure, '')
    await page.goto(state.url)
    await expect(page.locator('[data-pentomi-component]')).toHaveCount(300, { timeout: 20000 })
    await action('Inspect').click()
    await station.click()
    await versions(count, 30000)
    assert.equal((await host.send('library', id)).length, 300)
    return state.url
  }
  const review = async () => {
    await page.keyboard.press('ArrowLeft')
    await action('Review restore').click()
    await expect(action('Confirm restore')).toBeEnabled()
  }

  const initial = await inspect(manager, '1 version')
  app.save(file, update(1))
  await versions('2 versions')
  await review()
  await action('Confirm restore').click()
  await versions('3 versions')
  await expect(action('Undo restore')).toBeEnabled()
  assert.equal(app.read(file), source)

  // The recorder exits without a shutdown request. The Mac must stop
  // advertising a live preview and explain how to resume.
  const first = children(manager.pid)
  process.kill(first.recorder, 'SIGKILL')
  await released(first, initial)
  const stopped = await manager.send('state')
  assert.equal(stopped.active, undefined)
  assert.equal(stopped.url, undefined)
  assert.match(stopped.failure, /History stopped.*restart/i)
  await page.goto('about:blank')

  // Killing the supervisor with an unconfirmed diff must release both
  // descendants without committing the preview or losing the last backup.
  const restarted = await inspect(manager, '3 versions')
  await expect(action('Undo restore')).toBeEnabled()
  await review()
  await expect(station).toHaveClass(style(1))
  const second = children(manager.pid)
  process.kill(manager.pid, 'SIGKILL')
  await released(second, restarted)
  await page.goto('about:blank')
  assert.equal(app.read(file), source)

  const resumed = await open()
  assert.equal((await resumed.send('state')).active, undefined)
  const url = await inspect(resumed, '3 versions')
  await action('Undo restore').click()
  await versions('4 versions')
  assert.equal(app.read(file), update(1))
  app.save(file, update(2))
  await versions('5 versions')
  await expect(station).toHaveClass(style(2))
  const third = children(resumed.pid)
  await resumed.send('stop', id)
  await released(third, url)
  const history = await resumed.send('versions', id, { file, key })
  assert.deepEqual(history.map(row => row.style), [2, 1, 0, 1, 0].map(style))
  assert.equal(app.read(file), update(2))
})

test('Sonora removes only its own disposable copy after the supervisor dies', { timeout: 90000 }, async t => {
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-recovery-')))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  const other = 'pentomi-sonora-ABC123'
  mkdirSync(join(data, other))
  const demos = () => readdirSync(data).filter(name => name.startsWith('pentomi-sonora-'))
  const manager = await connectManager(t, data, process.env.PENTOMI_TEST_BUNDLE)
  const { url } = await manager.send('start', 'demo')
  assert.equal(demos().length, 2)
  const processes = children(manager.pid)
  process.kill(manager.pid, 'SIGKILL')
  await released(processes, url)
  assert.deepEqual(demos(), [other])
})

test('Sonora leaves a replacement at the old demo path alone on stop or crash', { timeout: 90000 }, async t => {
  for (const crash of [false, true]) {
    const data = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-recovery-')))
    t.after(() => rmSync(data, { recursive: true, force: true }))
    const manager = await connectManager(t, data, process.env.PENTOMI_TEST_BUNDLE)
    const { url } = await manager.send('start', 'demo')
    const processes = children(manager.pid)
    const copy = join(data, readdirSync(data).find(name => name.startsWith('pentomi-sonora-')))
    renameSync(copy, join(data, 'moved'))
    mkdirSync(join(copy, 'keep'), { recursive: true })
    if (crash) process.kill(manager.pid, 'SIGKILL')
    else await manager.send('stop', 'demo')
    await released(processes, url)
    assert.deepEqual(readdirSync(copy), ['keep'])
    await manager.close()
  }
})
