import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { harness } from './support/external.mjs'
import { populate } from './support/large-app.mjs'

// Count DOM work rather than wall time. Keep unrelated page text changing,
// as a feed or clock would while a developer has the inspector open.
function sampled(page) {
  return page.evaluate(async () => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    for (let i = 0; i < 4; i++) await frame()
    const status = document.querySelector('output')
    const rect = Element.prototype.getBoundingClientRect
    const query = Document.prototype.querySelectorAll
    const roots = new Set()
    let scans = 0
    try {
      Element.prototype.getBoundingClientRect = function () {
        if (this.dataset.pentomiComponent) roots.add(this.dataset.pentomiComponent)
        return rect.call(this)
      }
      Document.prototype.querySelectorAll = function (selector) {
        if (selector.includes('data-pentomi-')) scans++
        return query.call(this, selector)
      }
      for (let i = 0; i < 6; i++) {
        status.textContent = String(i)
        await frame()
      }
      return { roots: [...roots], scans }
    } finally {
      Element.prototype.getBoundingClientRect = rect
      Document.prototype.querySelectorAll = query
    }
  })
}

test('picker follows visible React roots while the dial samples only its own scope', async t => {
  const { action, connect, create, page, versions } = await harness(t)
  const app = create()
  populate(app, 48)
  await page.setViewportSize({ width: 720, height: 520 })
  await connect(app, async () => {
    const inspector = page.locator('pentomi-inspector')
    const first = action('Select Station001')
    const last = action('Select Station048')
    const station = page.locator('[data-pentomi-component="Station048"]')
    await action('Inspect').click()
    await expect(inspector.getByRole('button', { name: /^Select Station/ })).toHaveCount(48)
    await expect(first).toBeInViewport()
    await expect(last).not.toBeInViewport()
    const picker = await sampled(page)
    assert.equal(picker.scans, 0)
    assert.ok(picker.roots.includes('Station001'))
    assert.ok(!picker.roots.includes('Station048'))

    await station.evaluate(node => node.style.display = 'none')
    await expect(last).toHaveCount(0)
    await station.evaluate(node => node.style.display = '')
    await expect(last).toHaveCount(1)
    await station.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport()
    await expect(first).not.toBeInViewport()
    await station.evaluate(node => node.style.transform = 'translateX(-21px)')
    const outline = inspector.locator('.outline').filter({ has: last })
    const x = (await station.boundingBox()).x
    await expect.poll(async () => (await outline.boundingBox())?.x).toBeCloseTo(x - 5, 1)

    await first.press('Enter')
    await versions('1 version')
    await expect(action('Station 001')).toBeInViewport()
    assert.deepEqual(await sampled(page), { roots: ['Station001'], scans: 0 })
    await page.keyboard.press('Escape')
    assert.deepEqual(await sampled(page), { roots: [], scans: 0 })
  })
})
