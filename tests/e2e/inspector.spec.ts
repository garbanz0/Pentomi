import { expect, test, type Page } from '@playwright/test'

const playIcon = '[data-pentomi-component="PlayButton"] svg'
const cover = '[data-pentomi-component="AlbumArt"]'

async function expectSelection(page: Page, component: 'PlayButton' | 'AlbumArt') {
  const inspector = page.locator('pentomi-inspector')
  const dial = inspector.getByRole('img', { name: `Time dial for ${component}` })
  const root = page.locator(`[data-pentomi-component="${component}"]`)
  await expect(dial).toBeVisible()
  await expect.poll(async () => {
    const [a, b] = await Promise.all([dial.boundingBox(), root.boundingBox()])
    if (!a || !b) return Infinity
    return Math.hypot(a.x - b.x + (a.width - b.width) / 2, a.y - b.y + (a.height - b.height) / 2)
  }).toBeLessThan(1)
  await expect(inspector.getByText(component, { exact: true })).toBeVisible()
  await expect(inspector.getByText('src/Player.tsx')).toBeVisible()
}

test('the picker locks the nested icon to its button without starting playback', async ({ page }) => {
  await page.goto('/')
  const roots = page.locator('[data-pentomi-component]')
  await expect(roots).toHaveCount(2)
  for (const root of await roots.all()) await expect(root).toHaveAttribute('data-pentomi-file', 'src/Player.tsx')

  await page.getByRole('button', { name: 'Inspect', exact: true }).click()
  await page.locator(playIcon).click()
  await expectSelection(page, 'PlayButton')
  await page.locator(cover).hover()
  await expectSelection(page, 'PlayButton')
  await expect(page.locator('audio')).toHaveJSProperty('paused', true)

  await page.keyboard.press('Escape')
  await expect(page.locator('pentomi-inspector canvas')).toBeHidden()
  await page.locator(playIcon).click()
  await expect(page.locator('audio')).toHaveJSProperty('paused', false)
})

test('inspecting Pause on a short screen keeps music playing across a resize', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/')
  const audio = page.locator('audio')
  const position = () => audio.evaluate((el: HTMLAudioElement) => el.currentTime)
  await page.locator(playIcon).click()
  await expect(audio).toHaveJSProperty('paused', false)
  await page.getByRole('button', { name: 'Inspect', exact: true }).click()
  await page.locator(playIcon).click()
  await expectSelection(page, 'PlayButton')
  await expect(page.locator('pentomi-inspector canvas')).toBeInViewport({ ratio: 0.99 })
  await page.setViewportSize({ width: 1180, height: 740 })
  await expectSelection(page, 'PlayButton')
  const start = await position()
  await expect.poll(position).toBeGreaterThan(start)
  await page.keyboard.press('Escape')
  await expect(audio).toHaveJSProperty('paused', false)
})

test('album art stays selected through scrolling on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await page.getByRole('button', { name: 'Inspect', exact: true }).click()
  await page.locator(cover).click()
  await expectSelection(page, 'AlbumArt')
  await page.evaluate(() => window.scrollBy(0, 60))
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
  await expectSelection(page, 'AlbumArt')
  await page.getByRole('button', { name: 'Close inspector' }).click()
  await expect(page.locator('pentomi-inspector canvas')).toBeHidden()
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
})

test('cancelling a dial on a short screen releases its automatic scroll', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/')
  const inspect = page.getByRole('button', { name: 'Inspect', exact: true })
  await inspect.click()
  await page.locator(playIcon).click()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
  await page.keyboard.press('Escape')
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  await inspect.click()
  await page.getByRole('button', { name: 'Select AlbumArt' }).click()
  await expectSelection(page, 'AlbumArt')
})

test('keyboard picking keeps focus off player controls until Escape', async ({ page }) => {
  await page.goto('/')
  const inspect = page.getByRole('button', { name: 'Inspect', exact: true })
  await inspect.focus()
  await page.keyboard.press('Space')
  await expect(page.getByRole('button', { name: 'Select AlbumArt' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Select PlayButton' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expectSelection(page, 'PlayButton')
  await expect(page.getByRole('button', { name: 'Pick another component' })).toBeFocused()
  await page.keyboard.press('Space')
  await expect(page.getByRole('button', { name: 'Select AlbumArt' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(inspect).toBeFocused()
  await expect(page.locator('audio')).toHaveJSProperty('paused', true)
})

test('the print shortcut is opt-in and selects the component under the pointer', async ({ page }) => {
  await page.goto('/')
  const settings = page.getByRole('button', { name: 'Keyboard shortcut' })
  await expect(settings).toBeVisible()
  const icon = page.locator(playIcon)
  await icon.hover()
  // A synthetic event tests cancellation without invoking the browser's print dialog.
  const uncancelled = await icon.evaluate((el, mac) => el.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'p', code: 'KeyP', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true,
  })), process.platform === 'darwin')
  expect(uncancelled).toBe(true)
  await expect(page.locator('pentomi-inspector canvas')).toBeHidden()

  await settings.click()
  const shortcut = page.getByRole('switch', { name: 'Use print shortcut' })
  await expect(shortcut).not.toBeChecked()
  await shortcut.click()
  await expect(shortcut).toBeChecked()
  await page.keyboard.press('Escape')
  await page.getByRole('slider', { name: 'Seek' }).click()
  await icon.hover()
  await page.keyboard.press('ControlOrMeta+p')
  await expectSelection(page, 'PlayButton')
})
