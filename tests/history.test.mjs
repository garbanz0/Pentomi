import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { createServer } from 'vite'

const style = locator => locator.evaluate(el => {
  const { width, backgroundColor, borderTopLeftRadius } = getComputedStyle(el)
  return { width, backgroundColor, borderTopLeftRadius }
})

// Compare the entire disposable app to its pre-restore snapshot without creating
// a repository, touching the developer's index or committing any of the saves.
function appDiff(temp) {
  const diff = spawnSync('git', [
    'diff', '--no-index', '--no-color', '--no-ext-diff', '--unified=0', '--', 'before', 'app',
  ], { cwd: temp, encoding: 'utf8' })
  if (diff.error) throw diff.error
  assert.ok(diff.status === 0 || diff.status === 1, diff.stderr)
  return diff.stdout
}

test('record real saves, restart Vite, preview, restore and undo in the running player', async t => {
  // Keep the fixture under the workspace to resolve the same React and plugin dependencies.
  const temp = mkdtempSync(resolve('.history-test-'))
  const root = join(temp, 'app')
  const app = resolve('apps/playground')
  const file = 'src/Player.tsx'
  const player = join(root, file)
  const originalDataDir = process.env.PENTOMI_DATA_DIR
  process.env.PENTOMI_DATA_DIR = join(temp, 'history')
  let browser, server
  t.after(async () => {
    try {
      await Promise.all([browser?.close(), server?.close()])
    } finally {
      if (originalDataDir === undefined) delete process.env.PENTOMI_DATA_DIR
      else process.env.PENTOMI_DATA_DIR = originalDataDir
      rmSync(temp, { recursive: true, force: true })
    }
  })
  for (const path of ['src', 'index.html', 'tsconfig.json', 'package.json']) {
    cpSync(join(app, path), join(root, path), { recursive: true })
  }

  // Only the disposable app's first save contains this utility. Keep the full
  // token out of files Tailwind can scan after the restart.
  const original = 'bg-[#fff6e9]'
  const accent = '#3bdcb0'
  const retired = `bg-[${accent}]`
  writeFileSync(player, readFileSync(player, 'utf8').replace(original, retired))

  browser = await chromium.launch()
  async function start() {
    server = await createServer({
      root, configFile: join(app, 'vite.config.ts'), publicDir: join(app, 'public'),
      cacheDir: join(temp, 'cache'), server: { port: 0 }, logLevel: 'warn',
    })
    await server.listen()
    const page = await browser.newPage({ reducedMotion: 'reduce' })
    await page.goto(server.resolvedUrls.local[0])
    page.setDefaultTimeout(6000)
    return page
  }

  let page = await start()
  const target = name => page.locator(`[data-pentomi-component="${name}"]`)
  const inspect = () => page.getByRole('button', { name: 'Inspect', exact: true }).click()
  const count = (n, timeout = 5000) => expect(page.locator('pentomi-inspector').getByText(
    n === 1 ? '1 version' : `${n} versions`, { exact: true },
  )).toBeVisible({ timeout })
  await inspect()
  await target('PlayButton').locator('svg').click()
  await count(1, 120_000) // A standalone test may compile the Rust engine on first launch.
  const roundStyle = await style(target('PlayButton'))
  assert.equal(roundStyle.backgroundColor, 'rgb(59, 220, 176)')
  const round = await target('PlayButton').getAttribute('class')
  const square = await target('AlbumArt').getAttribute('class')
  const pill = round.replace(retired, original).replace('size-18', 'h-18 w-28').replace('sm:size-20', 'sm:h-20')
  const rectangle = pill.replace('rounded-full', 'rounded-lg')
  const curved = square.replace('rounded-[3%]', 'rounded-[25%]')
  let source = readFileSync(player, 'utf8')
  function save(before, after) {
    source = source.replace(before, after)
    writeFileSync(player, source)
  }
  save(round, pill)
  await count(2)
  await expect(target('PlayButton')).toHaveClass(pill)
  save(pill, rectangle)
  await count(3)
  await expect(target('PlayButton')).toHaveClass(rectangle)
  await target('AlbumArt').click()
  await count(1)
  save(square, curved)
  await count(2)
  await expect(target('AlbumArt')).toHaveClass(curved)
  await page.keyboard.press('Escape')

  // A new handler and a byte-identical save both reach the dev server.
  source = source.replace('function togglePlayback() {', `const [plays, setPlays] = useState(0)
  function togglePlayback() {
    if (audio.current!.paused) setPlays(n => n + 1)`)
  save('<PlayButton playing=', '<output>Plays {plays}</output><PlayButton playing=')
  await expect(page.getByText('Plays 0')).toBeVisible()
  const changed = once(server.watcher, 'change', { signal: AbortSignal.timeout(5000) })
  writeFileSync(player, source)
  assert.equal(resolve((await changed)[0]), player)
  await target('PlayButton').click()
  await expect(page.getByText('Plays 1')).toBeVisible()
  await page.close()
  await server.close()

  function histories() {
    const input = ['PlayButton', 'AlbumArt'].map(name => JSON.stringify({ type: 'versions', file, name })).join('\n')
    const rows = execFileSync('cargo', [
      'run', '--locked', '--quiet', '--manifest-path', resolve('crates/engine/Cargo.toml'),
    ], { cwd: root, input: input + '\n', encoding: 'utf8' })
    return rows.trim().split('\n').map(row => JSON.parse(row).versions)
  }
  const before = histories()
  assert.deepEqual(before.map(rows => rows.map(v => v.className)), [[round, pill, rectangle], [square, curved]])
  assert.ok(!source.includes(retired))

  page = await start()
  const button = target('PlayButton')
  const cover = target('AlbumArt')
  const review = page.getByRole('button', { name: 'Review restore' })
  const panel = page.getByRole('region', { name: 'Restore preview' })
  const close = panel.getByRole('button', { name: 'Close restore preview' })
  const confirm = panel.getByRole('button', { name: 'Confirm restore' })
  const undo = page.getByRole('button', { name: 'Undo restore' })
  const notice = page.locator('pentomi-inspector').getByRole('alert')
  async function checkReview(component, current, saved) {
    await review.click()
    await expect(panel.getByText(`${component} · className`)).toBeVisible()
    const line = source.slice(0, source.indexOf(current)).split('\n').length
    await expect(panel.getByText(`${file}:${line}`)).toBeVisible()
    assert.deepEqual(await panel.locator('code').allTextContents(), [current, saved])
    assert.equal(readFileSync(player, 'utf8'), source)
  }
  const audio = page.locator('audio')
  const time = () => audio.evaluate(el => el.currentTime)
  const currentButton = await style(button)
  const currentCover = await style(cover)
  const pillStyle = { ...currentButton, borderTopLeftRadius: roundStyle.borderTopLeftRadius }
  assert.notEqual(currentButton.width, roundStyle.width)
  assert.notEqual(currentButton.borderTopLeftRadius, roundStyle.borderTopLeftRadius)
  assert.equal(currentCover.borderTopLeftRadius, '25%')
  await button.click()
  await expect(audio).toHaveJSProperty('paused', false)
  // Exercise the opt-in shortcut over the nested pause icon during playback.
  await page.getByRole('button', { name: 'Keyboard shortcut' }).click()
  await page.getByRole('switch', { name: 'Use print shortcut' }).click()
  await page.keyboard.press('Escape')
  await button.locator('svg').hover()
  await page.keyboard.press('ControlOrMeta+p')
  await count(3)
  await expect(page.getByRole('img', { name: 'Time dial for PlayButton' })).toBeVisible()
  await expect(review).toBeDisabled()
  await page.mouse.wheel(0, -110)
  await expect.poll(() => style(button)).toEqual(pillStyle)
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => style(button)).toEqual(roundStyle)
  // The retired colour should work only on the preview, even under the same parent.
  const siblingColor = await button.evaluate((el, token) => {
    const sibling = document.createElement('span')
    sibling.className = token
    el.after(sibling)
    const color = getComputedStyle(sibling).backgroundColor
    sibling.remove()
    return color
  }, retired)
  assert.notEqual(siblingColor, roundStyle.backgroundColor)
  assert.deepEqual(await style(cover), currentCover)
  await expect.poll(time).toBeGreaterThan(await time())
  assert.equal(readFileSync(player, 'utf8'), source)

  await checkReview('PlayButton', rectangle, round)
  await expect(panel.getByText(retired, { exact: true })).toBeVisible()
  await close.click()
  await expect(review).toBeFocused()
  await expect(panel).toBeHidden()
  await checkReview('PlayButton', rectangle, round)
  const compare = page.getByRole('button', { name: 'Compare', exact: true })
  const position = await compare.boundingBox()
  await compare.click()
  await expect(panel).toBeHidden()
  await expect(review).toBeDisabled()
  await expect.poll(() => style(button)).toEqual(currentButton)
  // The second click must work without chasing the button as the ring resizes.
  await page.mouse.click(position.x + position.width / 2, position.y + position.height / 2)
  await expect.poll(() => style(button)).toEqual(roundStyle)
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => style(button)).toEqual(pillStyle)
  await checkReview('PlayButton', rectangle, pill)
  await page.getByRole('button', { name: /^Version 1 ·/ }).click()
  await expect(panel).toBeHidden()
  await expect.poll(() => style(button)).toEqual(roundStyle)
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByRole('button', { name: 'Older version' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect.poll(() => style(button)).toEqual(currentButton)
  await expect(button).toHaveClass(rectangle)

  await inspect()
  await cover.click()
  await count(2)
  await page.keyboard.press('ArrowLeft')
  await expect(cover).toHaveCSS('border-top-left-radius', '3%')
  assert.deepEqual(await style(button), currentButton)
  await checkReview('AlbumArt', curved, square)
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect.poll(() => style(cover)).toEqual(currentCover)
  await expect(cover).toHaveClass(curved)
  await expect(audio).toHaveJSProperty('paused', false)
  await expect(page.getByText('Plays 1')).toBeVisible()
  assert.deepEqual(readFileSync(player), Buffer.from(source))
  assert.deepEqual(histories(), before)

  // Switching targets cancels the first preview. A real save wins over the second.
  await inspect()
  await button.click()
  await count(3)
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => style(button)).toEqual(pillStyle)
  await cover.click()
  await count(2)
  await expect(button).toHaveClass(rectangle)
  await page.keyboard.press('ArrowLeft')
  await expect(cover).toHaveCSS('border-top-left-radius', '3%')
  await checkReview('AlbumArt', curved, square)
  // A handler-only save changes the fingerprint but neither timeline count.
  save('setPlays(n => n + 1)', 'setPlays(n => n + 2)')
  await expect(panel).toBeHidden()
  await expect(notice).toContainText(/file changed/i)
  await count(2)
  await checkReview('AlbumArt', curved, square)
  assert.deepEqual(histories(), before)
  await page.keyboard.press('Escape')
  await expect(cover).toHaveClass(curved)
  assert.equal(readFileSync(player, 'utf8'), source)

  const desktop = page.viewportSize()
  t.afterEach(async () => {
    await page.keyboard.press('Escape')
    await page.setViewportSize(desktop)
  })

  await t.test('turning the ring through differently sized saves preserves playback and source', async () => {
    await inspect()
    await button.click()
    await count(3)
    const grip = page.locator('pentomi-inspector .dial-grip')
    const dial = await grip.boundingBox()
    await page.evaluate(() => {
      window.ringClicks = 0
      document.addEventListener('click', () => window.ringClicks++, { once: true })
    })
    const scroll = await page.evaluate(() => window.scrollY)
    const radius = dial.width / 2 - 51
    const move = degrees => {
      const angle = degrees * Math.PI / 180
      return page.mouse.move(dial.x + dial.width / 2 + Math.cos(angle) * radius,
        dial.y + dial.height / 2 + Math.sin(angle) * radius, { steps: 4 })
    }
    await move(0)
    await page.mouse.down()
    await move(-20)
    await expect.poll(() => style(button)).toEqual(pillStyle)
    await move(-40)
    await expect.poll(() => style(button)).toEqual(roundStyle)
    assert.deepEqual(await grip.boundingBox(), dial)
    await move(-20)
    await expect.poll(() => style(button)).toEqual(pillStyle)
    await page.mouse.up()
    await expect(grip).toHaveAttribute('data-turning', 'false')
    assert.equal(await page.evaluate(() => window.ringClicks), 0)
    await page.keyboard.down('Space')
    await expect.poll(() => style(button)).toEqual(currentButton)
    await page.keyboard.up('Space')
    await expect.poll(() => style(button)).toEqual(pillStyle)
    await expect(audio).toHaveJSProperty('paused', false)
    assert.equal(await page.evaluate(() => window.scrollY), scroll)
    await page.keyboard.press('Escape')
    await expect(button).toHaveClass(rectangle)
    await expect(page.locator('pentomi-inspector canvas')).toHaveCount(0) // Reduced motion
    assert.equal(readFileSync(player, 'utf8'), source)
  })

  await t.test('optional detent sounds and the closing animation leave no active controls behind', async () => {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const settings = page.getByRole('button', { name: 'Keyboard shortcut' })
    const sound = page.getByRole('switch', { name: 'Dial sound' })
    // Observe the actual Web Audio source, including its teardown, in Chromium.
    await page.evaluate(() => {
      const original = AudioContext.prototype.createOscillator
      window.ticks = []
      AudioContext.prototype.createOscillator = function () {
        window.ticks.push(this)
        return original.call(this)
      }
      window.restoreAudioProbe = () => { AudioContext.prototype.createOscillator = original }
    })
    try {
      await settings.click()
      await expect(sound).not.toBeChecked()
      await page.keyboard.press('Escape')
      for (const enabled of [false, true]) {
        if (enabled) {
          await settings.click()
          await sound.click()
          await page.keyboard.press('Escape')
        }
        await inspect()
        await button.click()
        await count(3)
        await page.keyboard.press('ArrowLeft')
        await expect(button).toHaveClass(pill)
        await page.keyboard.press('ArrowLeft')
        await expect(button).toHaveClass(round)
        await expect.poll(() => page.evaluate(() => window.ticks.length)).toBe(enabled ? 2 : 0)
        await page.keyboard.press('Escape')
        await expect(button).toHaveClass(rectangle)
        await expect(page.locator('pentomi-inspector canvas')).toHaveCount(0)
        await expect.poll(() => page.evaluate(() => window.ticks.every(c => c.state === 'closed'))).toBe(true)
      }
      await settings.click()
      await sound.click()
      await expect(sound).not.toBeChecked()
      await page.keyboard.press('Escape')
      assert.equal(readFileSync(player, 'utf8'), source)
    } finally {
      await page.evaluate(() => window.restoreAudioProbe())
      await page.emulateMedia({ reducedMotion: 'reduce' })
    }
  })

  await t.test('cover ticks and Compare stay usable on tablets and landscape phones', async () => {
    for (const [width, height] of [[768, 1024], [600, 768], [820, 700], [667, 375]]) {
      await page.setViewportSize({ width, height })
      await inspect()
      await cover.click()
      await count(2)
      for (const [version, radius] of [[1, '3%'], [2, '25%']]) {
        const tick = page.getByRole('button', { name: new RegExp(`^Version ${version} ·`) })
        await expect(tick).toBeInViewport({ ratio: 1 })
        await tick.click()
        await expect(cover).toHaveCSS('border-top-left-radius', radius)
        if (version === 1) {
          await compare.click()
          await expect(cover).toHaveCSS('border-top-left-radius', '25%')
          await compare.click()
          await expect(cover).toHaveCSS('border-top-left-radius', '3%')
        }
      }
      await page.keyboard.press('Escape')
    }
  })

  await t.test('scrolling a narrow review keeps the selected version and controls visible', async () => {
    await page.setViewportSize({ width: 320, height: 568 })
    await inspect()
    await button.click()
    await count(3)
    await page.keyboard.press('ArrowLeft')
    await checkReview('PlayButton', rectangle, pill)
    const changes = panel.getByRole('group', { name: 'Class changes' })
    await expect(review).toBeInViewport({ ratio: 1 })
    await expect(panel).toBeInViewport({ ratio: 1 })
    await expect(button).toBeInViewport({ ratio: 1 })
    await changes.hover()
    await page.mouse.wheel(0, 450)
    await expect.poll(() => changes.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    await expect(panel.locator('code').last()).toBeInViewport()
    await expect(confirm).toBeInViewport({ ratio: 1 })
    // The full diff can be taller than its initial loading message.
    await page.getByRole('button', { name: /^Version 2 ·/ }).click({ trial: true })
    await expect(button).toHaveClass(pill)
    await close.click()
  })

  await t.test('a landscape review leaves the component visible while reading the diff', async () => {
    for (const [width, height, component, current, saved] of [
      [568, 320, 'PlayButton', rectangle, pill],
      [667, 375, 'AlbumArt', curved, square],
    ]) {
      await page.setViewportSize({ width, height })
      await inspect()
      await page.getByRole('button', { name: `Select ${component}` }).press('Enter')
      await expect(target(component)).toBeInViewport({ ratio: 1 })
      await page.keyboard.press('ArrowLeft')
      await checkReview(component, current, saved)
      const box = await target(component).boundingBox()
      const diff = await panel.boundingBox()
      assert.ok(diff.x >= box.x + box.width || diff.x + diff.width <= box.x)
      await expect(target(component)).toBeInViewport({ ratio: 1 })
      await expect(panel).toBeInViewport({ ratio: 1 })
      await confirm.click({ trial: true })
      await expect(panel.locator('code').last()).toBeInViewport()
      await expect(target(component)).toHaveClass(saved)
      await close.click()
      await page.keyboard.press('Escape')
    }
  })

  async function restoreFirst(component, current, saved, versions) {
    await inspect()
    await target(component).click()
    await count(versions)
    await page.getByRole('button', { name: /^Version 1 ·/ }).click()
    await checkReview(component, current, saved)
    await expect(target(component)).toHaveAttribute('data-pentomi-preview', '')
    // Watch for a flash of the old design between the engine reply and Fast Refresh.
    const transitions = await target(component).evaluateHandle(el => {
      const values = []
      const observer = new MutationObserver(records => {
        for (const record of records) values.push(record.oldValue)
      })
      observer.observe(el, { attributeFilter: ['class'], attributeOldValue: true })
      return () => {
        observer.disconnect()
        return values
      }
    })
    await confirm.click()
    await count(versions + 1)
    await expect(panel).toBeHidden()
    await expect(page.locator('[data-pentomi-preview]')).toHaveCount(0)
    await expect(target(component)).toHaveClass(saved)
    await expect(undo).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Pick another component' })).toBeFocused()
    assert.ok(!(await transitions.evaluate(read => read())).includes(current))
    await transitions.dispose()
    const restored = source.replace(current, saved)
    assert.deepEqual(readFileSync(player), Buffer.from(restored))
    return restored
  }

  cpSync(root, join(temp, 'before'), { recursive: true })
  const originalBytes = readFileSync(player)
  for (const [component, current, saved, versions] of [
    ['PlayButton', rectangle, round, 3],
    ['AlbumArt', curved, square, 2],
  ]) {
    await t.test(`${component} restores one class value, survives reload and undoes exactly`, async check => {
      const [buttons, covers] = histories()
      const isButton = component === 'PlayButton'
      const original = isButton ? buttons : covers
      await restoreFirst(component, current, saved, versions)
      const diff = appDiff(temp)
      for (const line of diff.trimEnd().split('\n')) check.diagnostic(line)
      assert.equal(diff.match(/^diff --git /gm)?.length, 1, diff)
      const prior = source.split('\n').find(line => line.includes(current))
      assert.ok(diff.includes(`\n-${prior}\n+${prior.replace(current, saved)}\n`), diff)

      // Only the real player can supply these styles and behaviour after reload.
      await page.reload()
      await expect.poll(() => style(button)).toEqual(isButton ? roundStyle : currentButton)
      await expect(cover).toHaveCSS('border-top-left-radius', isButton ? '25%' : '3%')
      await button.click()
      await expect(page.getByText('Plays 2')).toBeVisible()
      await expect(audio).toHaveJSProperty('paused', false)
      await expect.poll(time).toBeGreaterThan(await time())
      await inspect()
      await (isButton ? button.locator('svg') : cover).click()
      await count(versions + 1)
      await undo.click()
      await count(versions + 2)
      await expect(undo).toBeHidden()
      await expect(button).toHaveClass(rectangle)
      await expect(cover).toHaveClass(curved)
      await expect(page.getByText('Plays 2')).toBeVisible()
      assert.deepEqual(readFileSync(player), originalBytes)
      assert.equal(appDiff(temp), '')
      const [updatedButtons, updatedCovers] = histories()
      const updated = isButton ? updatedButtons : updatedCovers
      assert.deepEqual(updated.slice(0, versions), original)
      assert.deepEqual(updated.slice(versions).map(v => v.className), [saved, current])
      assert.deepEqual(isButton ? updatedCovers : updatedButtons, isButton ? covers : buttons)
    })
  }

  await t.test('a style save supersedes a preview and a later unrelated edit blocks undo', async () => {
    await inspect()
    await cover.click()
    await count(4)
    await page.keyboard.press('ArrowLeft')
    await checkReview('AlbumArt', curved, square)
    const latest = curved.replace('rounded-[25%]', 'rounded-[18%]')
    save(curved, latest)
    await count(5)
    await expect(panel).toBeHidden()
    await expect(cover).toHaveCSS('border-top-left-radius', '18%')
    await page.keyboard.press('Escape')
    await expect(cover).toHaveClass(latest)
    assert.equal(readFileSync(player, 'utf8'), source)
    source = await restoreFirst('AlbumArt', latest, square, 5)
    const restoredHistory = histories()
    await expect(button).toHaveClass(rectangle)
    save('Plays {plays}', 'Times played {plays}')
    await expect(page.getByText('Times played 2')).toBeVisible()
    await expect(page.locator('.recovery')).toContainText('Undo paused')
    await expect(undo).toBeHidden()
    await expect(cover).toHaveClass(square)
    assert.deepEqual(readFileSync(player), Buffer.from(source))
    assert.deepEqual(histories(), restoredHistory)
  })

  await t.test('refuses both repeated mounts and an ambiguous single mount in the live player', async () => {
    const [buttons] = histories()
    const tag = '<PlayButton playing={playing} onToggle={togglePlayback} />'
    const list = `{[1, 2].map(n => <span key={n} hidden={n === 2}>${tag}</span>)}`
    save(tag, list)
    await expect(button).toHaveCount(2)
    await inspect()
    await button.first().click()
    await count(buttons.length)
    await page.keyboard.press('ArrowLeft')
    await review.click()
    await expect(panel.getByText(/More than one PlayButton/)).toBeVisible()
    await expect(panel.locator('code')).toHaveCount(0)
    await expect(confirm.and(page.locator('button:enabled'))).toHaveCount(0)
    await page.keyboard.press('Escape')

    // The DOM now has just one instance, but the engine must reject two JSX sites.
    save(list, `${tag}{false && ${tag}}`)
    await expect(button).toHaveCount(1)
    await inspect()
    await button.click()
    await count(buttons.length)
    await page.keyboard.press('ArrowLeft')
    await review.click()
    await expect(panel.getByText(/multiple JSX instances/)).toBeVisible()
    await expect(panel.locator('code')).toHaveCount(0)
    await expect(confirm.and(page.locator('button:enabled'))).toHaveCount(0)
    assert.equal(readFileSync(player, 'utf8'), source)
    assert.deepEqual(histories()[0], buttons)
  })
})
