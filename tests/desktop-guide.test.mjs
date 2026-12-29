import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium, expect } from '@playwright/test'
import { connectManager } from '../apps/mac/probe.mjs'
import { harness } from './support/external.mjs'

function library(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-guide-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return {
    file: join(dir, 'desktop.json'),
    open: () => connectManager(t, dir, process.env.PENTOMI_TEST_BUNDLE),
  }
}

test('first-run preferences survive setup failures, direct connection and restart without migrating legacy settings', async t => {
  const { create } = await harness(t)
  const app = create()
  app.save('package.json', JSON.stringify({ type: 'module', dependencies: { vite: '8', react: '19' } }))
  app.save('src/main.tsx', 'export function Tag() { return <span className="p-4">Demo</span> }')
  const { file, open } = library(t)
  const fresh = await open()
  const intro = { enabled: true, stage: 'intro' }
  assert.deepEqual((await fresh.send('state')).guide, intro)
  await assert.rejects(fresh.send('guide', null, 'false'))
  assert.equal(existsSync(file), false)
  mkdirSync(file)
  await assert.rejects(fresh.send('guide', null, false))
  await assert.rejects(fresh.send('add', null, app.root))
  assert.deepEqual((await fresh.send('state')).guide, intro)
  rmSync(file, { recursive: true })
  const project = await fresh.send('add', null, app.root)
  const config = app.read('vite.config.ts')
  app.save('vite.config.ts', 'throw Error("Setup failed")')
  await assert.rejects(fresh.send('start', project.id), /Setup failed/)
  await fresh.close()

  const retry = await open()
  assert.deepEqual((await retry.send('state')).guide, intro)
  app.save('vite.config.ts', config)
  const complete = { enabled: false, stage: 'complete' }
  assert.deepEqual((await retry.send('start', project.id)).guide, complete)
  await retry.close()
  const done = await open()
  assert.deepEqual((await done.send('state')).guide, complete)
  assert.deepEqual((await done.send('guide', null, true)).guide, intro)
  await done.close()

  const legacy = JSON.stringify({ projects: [project], licence: '' })
  writeFileSync(file, legacy)
  const previous = await open()
  assert.equal((await previous.send('state')).guide.enabled, false)
  assert.equal(readFileSync(file, 'utf8'), legacy)
})

test('the local Sonora guide syncs tabs, resumes a cover restore after reload and remembers dismissal', { timeout: 60000 }, async t => {
  const { open } = library(t)
  const { send, close } = await open()
  const { url } = await send('start', 'demo')
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  const other = await browser.newPage()
  const button = name => page.getByRole('button', { name, exact: true })
  const guide = tab => tab.getByRole('region', { name: 'Sonora walkthrough' })
  const messages = []
  page.on('websocket', ws => ws.on('framereceived', ({ payload }) => {
    if (typeof payload !== 'string' || !payload.includes('pentomi:guide')) return
    const { event, data } = JSON.parse(payload)
    if (event === 'pentomi:guide') messages.push(data)
  }))
  await Promise.all([page.goto(url), other.goto(url)])
  await expect(guide(page)).toBeVisible({ timeout: 15000 })
  await expect(guide(other)).toBeVisible()
  const initial = { enabled: true, stage: 'intro', desktop: true }
  assert.deepEqual(messages.at(-1), initial)
  await button('Dismiss walkthrough').click()
  await expect.poll(() => messages.at(-1)).toEqual({ ...initial, enabled: false })
  await expect(guide(page)).toBeHidden()
  await expect(guide(other)).toBeHidden()
  assert.equal((await send('state')).guide.enabled, false)
  await send('guide', null, true)
  await expect.poll(() => messages.at(-1)).toEqual(initial)
  await expect(guide(page)).toBeVisible()
  await expect(guide(other)).toBeVisible()

  // Tabs may ask for visibility changes, never claim a write or advance the Mac.
  const count = messages.length
  await page.evaluate(async () => {
    const { createHotContext } = await import('/@vite/client')
    const hot = createHotContext('/guide-probe')
    hot.send('pentomi:guide-request', { enabled: false, stage: 'undone' })
    hot.send('pentomi:guide-request', {})
  })
  await expect.poll(() => messages.length).toBe(count + 1)
  assert.deepEqual(messages.at(-1), initial)
  await button('Inspect').click()
  await button('Select AlbumArt').click()
  await expect(page.getByText('2 versions', { exact: true })).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await button('Review restore').click()
  await expect(button('Confirm restore')).toBeVisible()
  assert.deepEqual((await send('state')).guide, { enabled: true, stage: 'intro' })
  await button('Confirm restore').click()
  await expect(guide(other)).toContainText('album cover')
  await page.reload()
  await expect(guide(page)).toContainText('album cover')
  assert.deepEqual(messages.at(-1), { ...initial, stage: 'restored', target: 'AlbumArt' })
  assert.equal((await send('state')).guide.stage, 'restored')
  await button('Inspect').click()
  await button('Select AlbumArt').click()
  await button('Undo restore').click()
  await expect(guide(other)).toContainText('Open project')
  await expect.poll(() => messages.at(-1)).toEqual({ ...initial, stage: 'undone' })
  await button('Dismiss walkthrough').click()
  await expect(guide(other)).toBeHidden()
  assert.deepEqual((await send('stop')).guide, { enabled: false, stage: 'undone' })
  await close()
  const next = await open()
  assert.deepEqual((await next.send('state')).guide, { enabled: false, stage: 'intro' })
})
