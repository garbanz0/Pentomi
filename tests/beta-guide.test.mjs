import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { betaGuide } from '../scripts/beta-guide.mjs'

test('private and Developer ID guides explain the appropriate install path', () => {
  const local = betaGuide({ version: '1.0', build: 9, developerID: false })
  const signed = betaGuide({ version: '1.0', build: 10, developerID: true, publisher:'Test & Team' })
  assert.match(signed, /Test &amp; Team/)
  assert.match(local, /1\.0 · Build 9/)
  assert.match(local, /ad hoc signature/)
  assert.match(local, /SHA-256/)
  assert.match(local, /support.apple.com\/en-gb\/102445/)
  assert.match(local, /Open Anyway/)
  assert.match(signed, /1\.0 · Build 10/)
  assert.doesNotMatch(signed, /ad hoc signature|Open Anyway/)
  for (const html of [local, signed]) {
    assert.match(html, /damage or malware/)
    assert.match(html, /Applications/)
    assert.match(html, /Undo restore/)
    assert.match(html, /index\.html/)
    assert.match(html, /Apply to all matches/)
    assert.match(html, /Confirm undo/)
    assert.match(html, /ten restores per website/)
    assert.match(html, /Copy feedback template/)
    assert.match(html, /anticlockwise/)
    assert.match(html, /Switch preview/)
    assert.match(html, /Show matches/)
    assert.match(html, /up to ten undo steps per file/)
    assert.match(html, /Thumbnails start off/)
    assert.match(html, /No Git or no matches/)
    assert.match(html, /Scan Git history/)
    assert.match(html, /Review import/)
    assert.match(html, /Import designs/)
    assert.match(html, /author names and subjects on this Mac/)
    assert.match(html, /Saved \+ Git/)
    assert.match(html, /500 local commits/)
    assert.match(html, /Remove import/)
    assert.doesNotMatch(html, /one undo point|Browser pins live|History starts when you connect/)
    assert.doesNotMatch(html, /<script|<form|\/Users\/|localhost|127\.0\.0\.1/)
  }
})

for (const developerID of [false, true]) {
  const kind = developerID ? 'Developer ID' : 'ad hoc'
  test(`offline ${kind} guide keeps the dial and steps available after eject`, t => checkGuide(t, developerID))
}

async function checkGuide(t, developerID) {
  const root = mkdtempSync(join(tmpdir(), 'Pentomi guide '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'Start Here.html')
  writeFileSync(file, betaGuide({ version: '1.0', build: 9, developerID, publisher: 'Test & Team' }))
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, javaScriptEnabled: false, reducedMotion: 'reduce' })
  page.setDefaultTimeout(3000)
  const requests = []
  page.on('request', request => requests.push(request.url()))
  const url = pathToFileURL(file).href
  await page.goto(url)
  rmSync(file)
  await expect(page.getByRole('radio', { name: /Mint square/ })).toBeChecked()
  await page.getByRole('radio', { name: /Mint square/ }).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByRole('radio', { name: /Peach pill/ })).toBeChecked()
  if (!developerID) {
    await page.getByText('How to check the download').click()
    await expect(page.getByText('shasum -a 256')).toBeVisible()
  }
  for (const detail of await page.locator('details').all()) {
    if (await detail.getAttribute('open') === null) await detail.locator('summary').click()
    await expect(detail.locator('p').first()).toBeVisible()
  }
  for (const width of [320, 390, 820, 1280]) {
    await page.setViewportSize({ width, height: 780 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    for (const label of ['Cream circle', 'Peach pill', 'Mint square']) {
      await page.getByText(label, { exact: true }).click()
      const image = page.locator('.shots input:checked ~ img')
      await expect(image).toHaveCSS('opacity', '1')
      assert.equal(await image.evaluate(img => img.naturalWidth), 1120)
    }
    await page.getByRole('link', { name: /Set up Pentomi/ }).click()
    await expect(page.getByRole('heading', { name: 'Install on Mac' })).toBeInViewport()
    await page.getByRole('link', { name: 'Website', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Try your website' })).toBeInViewport()
    await page.getByRole('link', { name: 'Go to React setup' }).click()
    await expect(page.getByRole('heading', { name: 'Try your React app' })).toBeInViewport()
    await page.getByRole('link', { name: 'Git', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Find a past design' })).toBeInViewport()
    await page.getByRole('link', { name: 'record a new save' }).click()
    await expect(page.locator('#record li').first()).toBeInViewport()
    await page.getByRole('link', { name: 'try a committed design' }).click()
    await expect(page.getByText('Scan Git history', { exact: true })).toBeInViewport()
  }
  await page.getByRole('link', { name: 'Feedback' }).click()
  await expect(page.getByText('Copy feedback template')).toBeInViewport()
  assert.deepEqual(requests, [url])
}
