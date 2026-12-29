import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { expect } from '@playwright/test'
import { connectManager } from '../apps/mac/probe.mjs'
import { harness } from './support/external.mjs'
import { populate } from './support/large-app.mjs'

test('300 live React components converge across themes, rapid saves and two competing reviews', { timeout: 120_000 }, async t => {
  const { page, create } = await harness(t)
  const app = create()
  const { file, key, label, update, style, color } = populate(app, 300)
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-tabs-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { send } = await connectManager(t, dir, process.env.PENTOMI_TEST_BUNDLE)
  const { id } = await send('add', null, app.root)
  const { url } = await send('start', id)
  const history = async () => (await send('versions', id, { file, key })).map(row => row.style)
  const errors = []
  const timeout = 15_000

  // Both tabs share an origin, local storage and supervisor. A preview is local
  // to its own React tree even when both dials are on the same component.
  async function tab(view, width, height, colorScheme) {
    view.setDefaultTimeout(timeout)
    view.on('pageerror', error => errors.push(error.message))
    await view.setViewportSize({ width, height })
    await view.emulateMedia({ colorScheme })
    await view.goto(url)
    const button = name => view.getByRole('button', { name, exact: true })
    const target = button(label)
    const review = view.getByRole('region', { name: 'Restore preview' })
    const count = n => expect(button(`Browse history · ${n} version${n === 1 ? '' : 's'}`)).toBeEnabled({ timeout })
    async function rendered(revision) {
      const rgb = color(revision, colorScheme).match(/[\da-f]{2}/g).map(pair => parseInt(pair, 16))
      await expect(target).toHaveClass(style(revision))
      await expect(target).toHaveCSS('background-color', 'rgb(' + rgb.join(', ') + ')')
    }
    await expect(view.locator('[data-pentomi-component]')).toHaveCount(300, { timeout })
    await button('Inspect').click()
    await target.click()
    await count(1)
    await rendered(0)
    await expect(target).toBeInViewport({ ratio: 1 })
    await expect(view.getByRole('img', { name: 'Time dial for ' + key })).toBeInViewport()
    async function preview(version, before, after) {
      await view.getByRole('button', { name: /^Browse history/ }).click()
      await view.getByRole('button', { name: new RegExp('^Preview version ' + version + ',') }).click()
      await expect(target).toHaveAttribute('data-pentomi-preview')
      await rendered(after)
      await button('Review restore').click()
      await button('Confirm restore').click({ trial: true })
      await expect(review).toBeInViewport({ ratio: 1 })
      await expect(target).toBeInViewport({ ratio: 1 })
      assert.deepEqual(await review.locator('code').allTextContents(), [style(before), style(after)])
      assert.equal(app.read(file), update(before))
    }
    async function current(revision, total) {
      await count(total)
      await expect(review).toBeHidden()
      await expect(target).not.toHaveAttribute('data-pentomi-preview')
      await rendered(revision)
    }
    return { view, target, button, rendered, preview, current }
  }

  const context = await page.context().browser().newContext({ reducedMotion: 'reduce' })
  await page.close()
  const light = await tab(await context.newPage(), 1280, 800, 'light')
  const dark = await tab(await context.newPage(), 390, 844, 'dark')
  const tabs = [light, dark]
  const current = (revision, total) => Promise.all(tabs.map(tab => tab.current(revision, total)))
  assert.equal((await send('library', id)).length, 300)
  app.save(file, update(1))
  await current(1, 2)
  await dark.preview(1, 1, 0)
  await light.rendered(1)

  // File watching can coalesce the intermediates. Require a monotone sequence
  // of real saves ending in the final edit and the same total on both dials.
  const last = 15
  for (let i = 2; i <= last; i++) {
    app.save(file, update(i))
    if (i < last) await delay(25)
  }
  await expect.poll(async () => (await history())[0], { timeout }).toBe(style(last))
  const saved = await history()
  const attempted = Array.from({ length: last + 1 }, (_, i) => style(i))
  assert.equal(saved[0], style(last))
  assert.deepEqual(saved, attempted.filter(s => saved.includes(s)).reverse())
  assert.deepEqual(saved.slice(-2), [style(1), style(0)])
  t.diagnostic(`Recorded ${saved.length - 2} of ${last - 1} burst writes spaced 25 ms apart`)
  await current(last, saved.length)
  await light.preview(1, last, 0)
  await dark.rendered(last)
  await dark.preview(2, last, 1)
  await light.rendered(0)
  await expect(light.button('Confirm restore')).toBeEnabled()
  if (process.env.PENTOMI_SCALE_SHOTS) {
    await light.view.screenshot({ path: join(process.env.PENTOMI_SCALE_SHOTS, 'Light.png') })
    await dark.view.screenshot({ path: join(process.env.PENTOMI_SCALE_SHOTS, 'Dark.png') })
  }

  // Confirming on the compact tab must retire the desktop tab's competing
  // review and both temporary styles. Undo from that other tab.
  await dark.button('Confirm restore').click()
  await current(1, saved.length + 1)
  assert.equal(app.read(file), update(last).replace(style(last), style(1)))
  await light.button('Undo restore').click()
  await current(last, saved.length + 2)
  assert.equal(app.read(file), update(last))
  assert.deepEqual(await history(), [style(last), style(1), ...saved])
  assert.equal((await send('library', id)).filter(row => row.count === 1).length, 299)

  // Switching back from a dial scoped to Station002 must focus the first
  // item in the full picker, even if the previous list had just one root.
  const pick = light.button('Pick another component')
  await pick.press('Space')
  await expect(light.button('Select Station001')).toBeFocused()
  await light.view.keyboard.press('Tab')
  await expect(light.button('Select Station002')).toBeFocused()
  await light.view.keyboard.press('Enter')
  await expect(light.view.getByRole('img', { name: 'Time dial for Station002' })).toBeVisible()
  await expect(pick).toBeFocused()
  await light.view.keyboard.press('Space')
  await expect(light.button('Select Station001')).toBeFocused()

  for (const { view, target, button } of tabs) {
    await expect(button('Undo restore')).toHaveCount(0)
    await view.keyboard.press('Escape')
    await target.click()
    await expect(view.locator('output')).toContainText(label)
    await view.close()
  }
  assert.deepEqual(errors, [])
  await send('stop', id)
})
