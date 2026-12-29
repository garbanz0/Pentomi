import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { chromium, expect, webkit } from '@playwright/test'
import { connectManager } from '../apps/mac/probe.mjs'

const browserType = process.env.PENTOMI_SITE_BROWSER === 'webkit' ? webkit : chromium
const radius = (element, pixels) => expect(element).toHaveCSS('border-top-left-radius', pixels + 'px')

// Exercise the real preview child, recorder and browser together. All saves
// happen in a disposable website. The dial has no special test interface.
async function site(t, files) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'Pentomi rewind ')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'website')
  const library = join(temp, 'library')
  mkdirSync(library)
  mkdirSync(root)
  const save = (name, text) => {
    writeFileSync(join(root, name + '.tmp'), text)
    renameSync(join(root, name + '.tmp'), join(root, name))
    files[name] = text
  }
  for (const [name, text] of Object.entries(files)) save(name, text)
  const { send } = await connectManager(t, library, process.env.PENTOMI_TEST_BUNDLE)
  const { id } = await send('add', null, root)
  const { url } = await send('start', id)
  const rows = () => send('library', id)
  const recorded = (label, count) => expect.poll(async () =>
    (await rows()).find(row => row.label === label)?.count, { intervals: [50, 100, 200] }).toBe(count)
  const browser = await browserType.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const button = name => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog', { name: 'Rewind styles' })
  const pick = async element => {
    await button('Inspect').click()
    await element.click()
  }
  const rewind = async element => {
    await pick(element)
    await button('Rewind').click()
    await expect(dialog).toBeVisible()
  }
  async function finish(before) {
    await send('stop')
    if (before) assert.deepEqual(await rows(), before)
    assert.deepEqual(errors, [])
    assert.deepEqual(readdirSync(root).sort(), Object.keys(files).sort())
    for (const [name, text] of Object.entries(files)) assert.deepEqual(readFileSync(join(root, name)), Buffer.from(text))
  }
  return { url, page, button, dialog, rewind, pick, save, recorded, rows, finish }
}

test('Low Tide scrubs three real saves on one button, compares and keeps both listeners and neighbours intact', async t => {
  const original = readFileSync('examples/vanilla/styles.css', 'utf8')
  const css = (radius, padding, color) => original.replace('border-radius: 30px;', 'border-radius: ' + radius + 'px;')
    .replace('padding: 12px;', 'padding: ' + padding + 'px;').replace('background: transparent;', 'background: ' + color + ';')
  const { url, page, button, dialog, rewind, pick, save, recorded, rows, finish } = await site(t, {
    'index.html': readFileSync('examples/vanilla/index.html'), 'script.js': readFileSync('examples/vanilla/script.js'),
    'styles.css': css(4, 8, '#ffebca'),
  })
  const target = button('Save Ines Sol')
  const first = button('Save Mirage Club')
  const last = button('Save Radio Kite')
  await page.goto(url)
  await pick(target)
  await expect(page.getByRole('region', { name: 'Style sources' })).toContainText('One version')
  await page.keyboard.press('Escape')
  save('styles.css', css(14, 16, '#d9d4ff'))
  await recorded('button.save', 2)
  save('styles.css', original)
  await recorded('button.save', 3)
  const before = await rows()
  await page.reload()
  await first.click()
  await rewind(target)
  await expect(dialog.getByRole('img', { name: 'Time dial for button.save' })).toBeVisible()
  await radius(target, 30)
  await page.keyboard.press('ArrowLeft')
  await radius(target, 14)
  await expect(target).toHaveCSS('padding-top', '16px')
  await expect(target).toHaveCSS('background-color', 'rgb(217, 212, 255)')
  await page.keyboard.down('Space')
  await radius(target, 30)
  await page.keyboard.up('Space')
  await radius(target, 14)
  await button('Older version').click()
  await radius(target, 4)
  await button('Compare').click()
  await radius(target, 30)
  await button('Compare').click()
  await radius(target, 4)
  for (const other of [first, last]) {
    await radius(other, 30)
    await expect(other).toHaveCSS('padding-top', '12px')
  }
  await expect(page.locator('#count')).toHaveText('1 saved')
  await expect(first).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('End')
  await radius(target, 30)
  // Grab the luminous band, rotate anticlockwise by slightly over two stops.
  const grip = dialog.locator('.dial-grip')
  const { x, y, width, height } = await grip.boundingBox()
  const distance = Number(await grip.locator('circle').getAttribute('r'))
  const point = angle => page.mouse.move(x + width / 2 + distance * Math.cos(angle), y + height / 2 + distance * Math.sin(angle))
  await point(0)
  await page.mouse.down()
  for (let i = 1; i <= 8; i++) await point(-i / 10)
  await page.mouse.up()
  await radius(target, 4)
  await page.mouse.wheel(0, 100)
  await radius(target, 14)
  await button('Style sources').click()
  await radius(target, 30)
  await button('Rewind').click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Home')
  await radius(target, 4)
  await page.keyboard.press('Escape')
  await radius(target, 30)
  await target.click()
  await expect(page.locator('#count')).toHaveText('2 saved')
  await finish(before)
})

const documentText = '<!doctype html><link rel="stylesheet" href="theme.css"><script defer src="main.js"></script>' +
  '<main style="padding: 180px 50px"><input aria-label="Name"><button id="book">Book</button><output></output></main>'
const script = 'document.querySelector("button").addEventListener("click", () => document.querySelector("output").textContent = document.querySelector("input").value)'
const style = '#book { border-radius: 24px; padding: 12px }'
async function booking(t) {
  const project = await site(t, { 'index.html': documentText, 'main.js': script, 'theme.css': style.replace('24px', '2px') })
  project.save('theme.css', style)
  await project.recorded('button#book', 2)
  await project.page.goto(project.url)
  return { ...project, book: project.button('Book') }
}

test('Escape returns keyboard focus, selection and form data, with an optional hover shortcut on narrow screens', async t => {
  const { page, book, rows, rewind, dialog, finish } = await booking(t)
  const before = await rows()
  await page.setViewportSize({ width: 390, height: 844 })
  const field = page.getByRole('textbox')
  await field.fill('Radio Kite')
  await field.evaluate(el => el.setSelectionRange(2, 6))
  await rewind(book)
  await page.keyboard.press('ArrowLeft')
  await radius(book, 2)
  const controls = await dialog.locator('.controls').boundingBox()
  assert.ok(controls.x >= 0 && controls.x + controls.width <= 390 && controls.y >= 0 && controls.y + controls.height <= 844)
  await page.keyboard.press('Escape')
  await expect(field).toBeFocused()
  assert.deepEqual(await field.evaluate(el => [el.value, el.selectionStart, el.selectionEnd]), ['Radio Kite', 2, 6])
  await book.click()
  await expect(page.locator('output')).toHaveText('Radio Kite')
  const shortcut = page.getByRole('switch', { name: 'Use print shortcut' })
  await expect(shortcut).toHaveAttribute('aria-checked', 'false')
  await shortcut.click()
  await book.hover()
  await page.keyboard.press(await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform)) ? 'Meta+p' : 'Control+p')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Home')
  await radius(book, 2)
  await page.keyboard.press('Escape')
  await radius(book, 24)
  await finish(before)
})

test('replacement, navigation, atomic edits and stopping the preview release the selected node', async t => {
  const { page, book, dialog, save, rewind, finish } = await booking(t)
  const earlier = async () => {
    await rewind(book)
    await page.keyboard.press('Home')
    await radius(book, 2)
  }
  await earlier()
  await book.evaluate(el => { window.original = el; el.replaceWith(el.cloneNode(true)) })
  await expect(dialog).toBeHidden()
  await radius(book, 24)
  assert.equal(await page.evaluate(() => window.original.getAnimations().length), 0)
  for (const action of [
    () => page.evaluate(() => { location.hash = 'times' }),
    () => page.evaluate(() => history.pushState(null, '', '?next')),
    () => save('theme.css', style + ' /* edit */'),
    () => save('index.html', documentText + '<p>Updated</p>'),
    () => save('main.js', script + '\n// updated'),
  ]) {
    await page.reload()
    await earlier()
    await action()
    await expect(dialog).toBeHidden()
    await radius(book, 24)
  }
  await page.reload()
  await earlier()
  await finish()
  await expect(dialog).toBeHidden()
  await radius(book, 24)
})

test('runtime and editor changes cannot leave a stale style over the current design', async t => {
  const { page, book, dialog, button, pick, rewind, save, finish } = await booking(t)
  const sources = page.getByRole('region', { name: 'Style sources' })
  await pick(book)
  await expect(button('Rewind')).toBeVisible()
  await page.evaluate(() => { document.styleSheets[0].disabled = true })
  await button('Rewind').click()
  await expect(sources).toContainText('Reload the preview')
  await expect(dialog).toBeHidden()
  await page.reload()
  await rewind(book)
  await page.keyboard.press('Home')
  await radius(book, 2)
  await page.evaluate(() => document.styleSheets[0].cssRules[0].style.borderRadius = '7px')
  await expect(dialog).toBeHidden()
  await radius(book, 7)
  await page.reload()
  await rewind(book)
  await page.keyboard.press('Home')
  await radius(book, 2)
  await book.evaluate(el => { el.style.borderRadius = '13px' })
  await expect(dialog).toBeHidden()
  await radius(book, 13)
  await page.reload()
  await pick(book)
  await expect(button('Rewind')).toBeVisible()
  save('index.html', documentText.replace('>Book<', '>Reserve<'))
  await button('Rewind').click()
  await expect(sources).toContainText('Reload the preview')
  await expect(dialog).toBeHidden()
  await radius(book, 24)
  await finish()
})

test('inline styles preview without replaying markup, old handlers or resource-bearing CSS', async t => {
  const html = (radius, extra = '') => '<!doctype html><button style="padding: 8px; border-radius: ' + radius +
    'px; ' + extra + '" id="book">Book</button>'
  const { page, url, button, dialog, save, rewind, recorded, rows, finish } = await site(t, {
    'index.html': html(2, 'background-image: url(https://old.invalid/art.png)') + '<script>window.old = true</script>',
  })
  save('index.html', html(9))
  await recorded('button#book', 2)
  save('index.html', html(20))
  await recorded('button#book', 3)
  const before = await rows()
  const requests = []
  await page.route('https://old.invalid/**', route => { requests.push(route.request().url()); return route.abort() })
  await page.goto(url)
  const book = button('Book')
  const markup = await book.evaluate(el => el.outerHTML)
  await rewind(book)
  await page.keyboard.press('ArrowLeft')
  await radius(book, 9)
  assert.equal(await book.evaluate(el => el.outerHTML), markup)
  await page.keyboard.press('Home')
  await expect(dialog.getByRole('alert')).toContainText('background-image')
  await radius(book, 20)
  await button('Close inspector').click()
  assert.equal(await page.evaluate(() => window.old), undefined)
  assert.deepEqual(requests, [])
  await finish(before)
})
