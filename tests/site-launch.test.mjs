import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { releaseInfo } from '../scripts/mac-ui.mjs'

// Only load assets committed with the page. A user can try the ring without
// contacting GitHub or a project server.
test('the project page offers the matching Mac build and a working dial on mobile and desktop', async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  const origin = 'https://example.test'
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const { origin: host, pathname } = new URL(route.request().url())
    if (host !== origin || !/^\/(fonts\/)?[a-z0-9-]+\.(html|js|css|svg|woff2|jpg|mp4)$/.test(pathname)) {
      errors.push(route.request().url())
      return route.abort()
    }
    return route.fulfill({ path: 'site' + pathname })
  })
  await page.goto(origin + '/index.html')
  const { version, build } = releaseInfo()
  const id = version + '-beta.' + build
  await expect(page.getByRole('link', { name: 'Download for Mac' })).toHaveAttribute('href',
    'https://github.com/garbanz0/Pentomi/releases/download/v' + id + '/Pentomi-' + id + '-arm64.dmg')
  const button = page.getByRole('button', { name: 'Add to bag' })
  const dial = page.getByRole('slider')
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    await expect(dial.locator('canvas')).toHaveCount(4)
    await dial.press('End')
    await button.click()
    await page.getByRole('button', { name: 'Previous style' }).click()
    await expect(dial).toHaveAttribute('aria-valuenow', '2')
    await dial.press('ArrowLeft')
    await expect(button).toHaveAttribute('data-save', '1')
    await button.click()
    await dial.press('End')
    await expect(button).toHaveAttribute('data-save', '3')
  }
  await expect(page.locator('#count')).toHaveText('Bag (4)')
  assert.deepEqual(errors, [])
})
