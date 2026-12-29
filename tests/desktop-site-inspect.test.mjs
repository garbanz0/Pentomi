import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { connectManager } from '../apps/mac/probe.mjs'
import { harness } from './support/external.mjs'

async function preview(t, files) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'Pentomi Inspect ')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'website')
  const library = join(temp, 'library')
  mkdirSync(library)
  const save = (name, text) => {
    const path = join(root, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    files[name] = text
  }
  for (const [name, text] of Object.entries(files)) save(name, text)
  const before = readdirSync(root, { recursive: true }).sort()
  const { send } = await connectManager(t, library, process.env.PENTOMI_TEST_BUNDLE)
  const { id } = await send('add', null, root)
  const { url } = await send('start', id)
  const initial = await send('library', id)
  const { page } = await harness(t)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const button = name => page.getByRole('button', { name, exact: true })
  const panel = page.getByRole('region', { name: 'Style sources' })
  const pick = async locator => {
    await button('Inspect').click()
    await locator.click()
    await expect(panel).toBeVisible()
    await expect(panel).not.toContainText('Tracing styles')
  }
  const row = (value, active) => panel.locator('.declaration[data-active="' + active + '"]').filter({ hasText: value })
  const finish = async () => {
    await send('stop')
    assert.deepEqual(errors, [])
    // Inspecting, interacting and navigating alone never manufacture saves.
    if (unchanged) assert.deepEqual(await send('library', id), initial)
    assert.deepEqual(readdirSync(root, { recursive: true }).sort(), before)
    for (const [name, text] of Object.entries(files)) assert.deepEqual(readFileSync(join(root, name)), Buffer.from(text))
  }
  let unchanged = true
  return { url, page, button, panel, pick, row, save(name, text) { unchanged = false; save(name, text) }, finish }
}

test('Low Tide traces repeated buttons and inline artwork without firing a click or adding versions', async t => {
  const { page, url, button, panel, pick, row, finish } = await preview(t, Object.fromEntries(
    ['index.html', 'script.js', 'styles.css'].map(name => [name, readFileSync(join('examples/vanilla', name))])))
  await page.goto(url)
  const first = button('Save Mirage Club')
  const second = button('Save Ines Sol')
  await first.click()
  await pick(second)
  await expect(panel).toContainText('index.html:39:7')
  await expect(panel).toContainText('styles.css:63:1')
  await expect(panel).toContainText('3 matches')
  await expect(panel).not.toContainText('styles.css:87:')
  await expect(row('color: var(--blue)', true)).toContainText('rgb(75, 55, 223)')
  await expect(row('color: var(--blue)', true).locator('[title="styles.css:70:3"]')).toHaveCount(1)
  await expect(page.locator('#count')).toHaveText('1 saved')
  await expect(second).toHaveAttribute('aria-pressed', 'false')
  await button('3 matches').click()
  await expect(button('Inspect Save Radio Kite')).toContainText('index.html:45:7')
  await button('Inspect Save Mirage Club').click()
  await expect(panel).toContainText('index.html:33:7')
  await expect(panel).toContainText('styles.css:76:1')
  await expect(row('color: var(--blue)', false)).toHaveCount(1)
  await expect(row('color: var(--paper)', true)).toHaveCount(1)
  await pick(page.locator('.art.orbit'))
  await expect(panel).toContainText('index.html:37:37')
  await expect(row('background-color: #9defd1', true)).toContainText('rgb(157, 239, 209)')
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await second.click()
  await expect(page.locator('#count')).toHaveText('2 saved')
  await page.setViewportSize({ width: 390, height: 844 })
  await pick(second)
  await expect(panel).toContainText('styles.css:87:3')
  await expect(panel).toContainText('@media (max-width: 650px)')
  await expect(panel).toContainText('Overridden for font-size')
  await expect(row('padding: 12px', false)).toHaveCount(1)
  await expect(row('padding: 8px', true)).toHaveCount(1)
  await button('Close inspector').click()
  await button('Inspect').click()
  await button('Cancel').click()
  await second.click()
  await expect(page.locator('#count')).toHaveText('1 saved')
  await finish()
})

test('nested pages trace source order, matching specificity, !important, queries and browser-inserted parents', async t => {
  const { page, url, panel, button, pick, row, finish } = await preview(t, {
    'index.html': '<a href="shows/">Shows</a>',
    'shows/index.html': [
      '<!doctype html><title>Late sets</title>',
      '<link rel="stylesheet" href="../css/gig%20list.css?v=2">',
      '<style>',
      '  #unrelated, span { color: red !important; padding: 10px }',
      '  @supports (display: grid) { #track { margin: 0; margin: 3px; direction: rtl; border-right-width: 2px; border-inline-start-width: 4px } }',
      '  @media print { span { display: none } }',
      '</style>',
      '<table><tr><td><button>',
      '  <span id="track" class="name" style="color: green; padding: 6px">Ines Sol</span>',
      '</button></td></tr></table>',
    ].join('\r\n'),
    'css/gig list.css': '\uFEFF.name { color: navy !important }\n.name { padding: 1px }',
  })
  await page.goto(url)
  await page.getByRole('link', { name: 'Shows' }).click()
  const target = page.locator('#track')
  await expect(target).toHaveCSS('color', 'rgb(0, 0, 128)')
  await pick(target)
  await expect(panel).toContainText('shows/index.html:9:3')
  await expect(panel).toContainText('css/gig list.css:1:2')
  await expect(panel).toContainText('shows/index.html:4:3')
  await expect(panel).toContainText('@supports (display: grid)')
  await expect(row('color: navy !important', true)).toHaveCount(1)
  await expect(row('color: red !important', false)).toHaveCount(1)
  await expect(row('color: green', false)).toHaveCount(1)
  await expect(row('padding: 6px', true)).toHaveCount(1)
  await expect(row('margin: 0', false)).toHaveCount(1)
  await expect(row('margin: 3px', true)).toHaveCount(1)
  await expect(row('border-right-width: 2px', false)).toHaveCount(1)
  await expect(row('border-inline-start-width: 4px', true)).toHaveCount(1)
  await expect(panel).not.toContainText('display: none')
  for (const location of ['8:16', '8:12', '8:8', 'No unique HTML source', '8:1']) {
    await button('Select parent').click()
    await expect(panel).toContainText(location)
  }
  await button('Close inspector').click()
  // A new sibling does not move an existing source association by one index.
  await page.evaluate(() => document.body.prepend(document.createElement('span')))
  await page.getByRole('button', { name: 'Inspect', exact: true }).click()
  await target.evaluate(el => { el.tabIndex = 0; el.focus() })
  await page.keyboard.press('Enter')
  await expect(panel).toContainText('shows/index.html:9:3')
  await finish()
})

test('generated, cloned and ambiguous elements never borrow an existing source range', async t => {
  const { url, page, pick, panel, finish } = await preview(t, {
    'index.html': '<!doctype html><p id="same">First</p><p id="same">Second</p><p id="one">One</p><p>Original</p>' +
      '<p id="replace">Early clone</p><script>const old = document.querySelector("#replace"); old.replaceWith(old.cloneNode(true));' +
      'const p = document.createElement("p"); p.textContent="Runtime"; document.body.append(p)</script>',
  })
  await page.goto(url)
  await page.evaluate(() => {
    const clone = document.querySelectorAll('p')[3].cloneNode(true)
    clone.textContent = 'Copy'
    document.body.prepend(clone)
    document.querySelector('#one').id = 'changed'
  })
  for (const [text, warning] of [
    ['First', 'Multiple elements'], ['Second', 'Multiple elements'], ['One', 'ID changed'],
    ['Copy', 'No unique HTML source'], ['Early clone', 'No unique HTML source'], ['Runtime', 'No unique HTML source'],
  ]) {
    await pick(page.getByText(text, { exact: true }))
    await expect(panel).toContainText(warning)
    await expect(panel).not.toContainText('index.html:')
  }
  await pick(page.getByText('Original', { exact: true }))
  await expect(panel).toContainText('index.html:1:')
  await finish()
})

test('live edits, CSSOM changes, unsupported rules and remote CSS cannot produce false winners', async t => {
  const { url, page, panel, pick, row, save, finish } = await preview(t, {
    'index.html': '<!doctype html><link rel="stylesheet" href="site.css"><style>p { color: green }</style>' +
      '<p style="padding: 1px">Hello</p>',
    'site.css': 'p { color: red }',
  })
  const target = page.locator('body p')
  await page.goto(url)
  await pick(target)
  await expect(row('color: green', true)).toHaveCount(1)
  await expect(row('color: red', false)).toHaveCount(1)
  save('site.css', 'p { color: pink }')
  await pick(target)
  await expect(panel).toContainText('Styles changed')
  await expect(panel).not.toContainText('color: pink')
  await expect(row('color: green', null)).toHaveCount(1)
  await page.reload()
  await pick(target)
  await expect(row('color: pink', false)).toHaveCount(1)
  await page.evaluate(() => {
    document.querySelector('p').style.padding = '5px'
    document.querySelector('style').sheet.insertRule('p{margin:2px}')
  })
  await pick(target)
  await expect(panel).toContainText('Inline styles changed at runtime')
  await expect(panel).toContainText('Styles changed')
  await expect(panel).not.toContainText('padding: 1px')
  await expect(panel).not.toContainText('color: green')
  save('index.html', '<!doctype html><link rel="stylesheet" href="https://example.invalid/sheet.css">' +
    '<style>@layer theme { p { display: block } } p { margin: 8px }</style><p>Hello</p>')
  const remote = []
  await page.route('https://example.invalid/**', route => {
    remote.push(route.request().resourceType())
    return route.fulfill({ contentType: 'text/css', body: 'p { color: gray }' })
  })
  await page.reload()
  await pick(target)
  await expect(panel).toContainText('Remote stylesheets')
  await expect(panel).toContainText('@layer')
  await expect(row('margin: 8px', null)).toHaveCount(1)
  assert.deepEqual(remote, ['stylesheet'])
  await finish()
})
