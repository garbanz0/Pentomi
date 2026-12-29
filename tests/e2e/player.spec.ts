import { expect, test, type Locator } from '@playwright/test'

const position = (audio: Locator) =>
  audio.evaluate((element: HTMLAudioElement) => element.currentTime)

async function expectPlayback(audio: Locator) {
  await expect(audio).toHaveJSProperty('paused', false)
  const start = await position(audio)
  await expect.poll(() => position(audio)).toBeGreaterThan(start)
}

test('starts paused, plays, seeks while paused and resumes at the new position', async ({ page }) => {
  await page.goto('/')
  const audio = page.locator('audio')
  const play = page.getByRole('button', { name: 'Play', exact: true })
  await expect(page.getByRole('heading', { name: 'Distant Sun', level: 1 })).toBeVisible()
  await expect(audio).toHaveCount(1)
  await expect(audio).toHaveJSProperty('paused', true)
  await expect(audio).toHaveJSProperty('currentTime', 0)

  await play.click()
  await expectPlayback(audio)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect(audio).toHaveJSProperty('paused', true)

  // Clicking the centre uses the real seek control regardless of its units.
  await page.getByRole('slider', { name: 'Seek' }).click()
  const duration = await audio.evaluate((element: HTMLAudioElement) => element.duration)
  await expect.poll(async () => (await position(audio)) / duration).toBeCloseTo(0.5, 1)
  const seekPosition = await position(audio)
  await expect(audio).toHaveJSProperty('paused', true)
  await play.click()
  await expectPlayback(audio)
  expect(await position(audio)).toBeGreaterThan(seekPosition)
})

for (const playing of [false, true]) {
  test(`next track keeps playback ${playing ? 'running' : 'paused'}`, async ({ page }) => {
    await page.goto('/')
    const audio = page.locator('audio')
    if (playing) {
      await page.getByRole('button', { name: 'Play', exact: true }).click()
      await expectPlayback(audio)
    }

    await page.getByRole('button', { name: 'Next track', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Afterglow', level: 1 })).toBeVisible()
    await expect.poll(() => audio.evaluate((element: HTMLAudioElement) => element.currentSrc))
      .toMatch(/afterglow\.mp3$/)
    if (playing) {
      await expectPlayback(audio)
    } else {
      await expect(audio).toHaveJSProperty('paused', true)
      await expect(audio).toHaveJSProperty('currentTime', 0)
    }
  })
}

test('finishing a track advances the queue and updates the artwork', async ({ page }) => {
  await page.goto('/')
  const audio = page.locator('audio')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expectPlayback(audio)
  await audio.evaluate((media: HTMLAudioElement) => { media.currentTime = media.duration - 0.4 })
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Afterglow')
  await expect(page.getByRole('img', { name: 'Afterglow cover' })).toHaveJSProperty('complete', true)
  await expectPlayback(audio)
})

test('the narrow layout supports track selection, mute, repeat and persistent likes', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/')
  const audio = page.locator('audio')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await expect(button('Play')).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320)
  await button('Play Night Drive').click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Night Drive')
  await expectPlayback(audio)
  await button('Mute').click()
  await expect(audio).toHaveJSProperty('muted', true)
  await button('Unmute').click()
  await expect(audio).toHaveJSProperty('muted', false)
  await button('Repeat track').click()
  await expect(audio).toHaveJSProperty('loop', true)
  await button('Like track').click()
  await page.reload()
  await expect(button('Like track')).toHaveAttribute('aria-pressed', 'false')
  await button('Previous track').click()
  await expect(button('Like track')).toHaveAttribute('aria-pressed', 'true')
})
