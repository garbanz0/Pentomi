import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { expect } from '@playwright/test'
import { attachInterface, connectManager } from '../apps/mac/probe.mjs'
import { buildUI } from '../scripts/mac-ui.mjs'
import { harness } from './support/external.mjs'

const bundle = process.env.PENTOMI_TEST_BUNDLE

function site(t) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-vanilla-')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'Café sessions')
  const data = join(temp, 'library')
  mkdirSync(data)
  const files = {
    'index.html': `<!doctype html><meta charset="utf-8"><title>Sessions</title>
      <link rel="stylesheet" href="/styles/site%20colours.css?v=1">
      <img src="./art/ticket.svg" alt="Ticket">
      <button>Book</button><output></output><a href="about/">About</a>
      <script src="js/session.js"></script>
      <script type="module" src="./js/main.js"></script>`,
    'art/ticket.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="20"><rect width="32" height="20"/></svg>',
    'styles/site colours.css': 'button { background: #ffa960 }',
    'js/session.js': "window.sessionTime = '18:00'",
    'js/main.js': `import { label } from './labels.js'
      document.querySelector('button').onclick = () => {
        document.querySelector('output').value = label + ' ' + window.sessionTime
      }`,
    'js/labels.js': "export const label = 'Booked'",
    'about/index.html': '<!doctype html><title>About us</title><a href="/">Home</a>',
  }
  const save = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
    files[file] = text
  }
  for (const [file, text] of Object.entries(files)) save(file, text)
  const entries = () => readdirSync(root, { recursive: true }).sort()
  const initial = entries()
  function unchanged() {
    assert.deepEqual(entries(), initial)
    for (const [file, text] of Object.entries(files)) assert.deepEqual(readFileSync(join(root, file)), Buffer.from(text))
  }
  return { temp, root, data, save, unchanged }
}

test('Mac records a vanilla site, browses saved CSS and serves updated ES modules on reload', { timeout: 60000 }, async t => {
  const { temp, root, data, save, unchanged } = site(t)
  const { page: mac, action } = await harness(t)
  const ui = bundle ? join(bundle, 'Contents/Resources/ui') : join(temp, 'ui')
  if (!bundle) await buildUI(ui)
  const { send } = await connectManager(t, data, bundle)
  const opens = await attachInterface(mac, (command, id, value) =>
    command === 'choose' ? send('add', null, root) : send(command, id, value))
  const errors = []
  mac.on('pageerror', error => errors.push(error.message))
  await mac.setViewportSize({ width: 860, height: 560 })
  await mac.goto(pathToFileURL(join(ui, 'index.html')).href)
  await action('Open project').click()
  const main = mac.getByRole('main')
  const history = main.getByRole('region', { name: 'Style history' })
  const search = main.getByRole('searchbox', { name: 'Find element' })
  await expect(main.getByRole('heading', { name: 'Ready to record' })).toBeVisible()
  await expect(main).toContainText('records supported HTML and CSS styles locally')
  await expect(main).toContainText('Rewind previews one element without editing files')
  await expect(action('Scan Git history')).toHaveCount(0)
  await expect(main).not.toContainText(/Tailwind|Vite|TSX|React/)
  const { id, kind } = (await send('state')).projects.find(p => p.root === root)
  assert.equal(kind, 'vanilla')
  const report = await send('check', id)
  assert.equal(report.ready, true)
  assert.equal(report.git.status, 'none')
  assert.ok(report.checks.some(row => row.status === 'ok' && (row.label + row.detail).includes('index.html')))
  unchanged()

  await action('Start preview').click()
  await expect(action('Open preview')).toBeEnabled({ timeout: 20000 })
  await expect.poll(() => opens).toEqual([id])
  await expect(main.getByText('Recording', { exact: true })).toBeVisible()
  await expect(action('Git history')).toBeVisible()
  await expect(action('button index.html:4:7')).toHaveAttribute('aria-pressed', 'true')
  await expect(history).toContainText('styles/site colours.css:1:1')
  await expect(history).toContainText('background: #ffa960')
  await expect(history).toContainText('1 version')
  await expect(history).toContainText('Save a style change')
  await expect(action('Older version')).toBeDisabled()
  await search.fill('missing')
  await expect(main.getByRole('heading', { name: 'No matching element' })).toBeVisible()
  await search.press('Escape')
  await expect(history).toBeVisible()
  const { active, url } = await send('state')
  assert.equal(active, id)
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/)
  const page = await mac.context().browser().newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(url)
  const book = page.getByRole('button', { name: 'Book' })
  await expect(page.getByRole('img', { name: 'Ticket' })).toHaveJSProperty('naturalWidth', 32)
  await expect(book).toHaveCSS('background-color', 'rgb(255, 169, 96)')
  await book.click()
  await expect(page.locator('output')).toHaveText('Booked 18:00')
  await expect(page.getByRole('button', { name: 'Inspect', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'About' }).click()
  await expect(page).toHaveTitle('About us')
  await page.getByRole('link', { name: 'Home' }).click()
  await expect(page).toHaveTitle('Sessions')
  unchanged()
  save('index.html', readFileSync(join(root, 'index.html'), 'utf8').replace('Sessions', 'Late sessions'))
  save('styles/site colours.css', 'button { background: #101010 }')
  save('js/labels.js', "export const label = 'Confirmed'")
  await page.reload()
  await expect(page).toHaveTitle('Late sessions')
  await expect(book).toHaveCSS('background-color', 'rgb(16, 16, 16)')
  await book.click()
  await expect(page.locator('output')).toHaveText('Confirmed 18:00')
  await page.close()

  await expect(history).toContainText('2 versions', { timeout: 10000 })
  await expect(history).toContainText('select the element and choose Rewind')
  await expect(history).toContainText('background: #101010')
  await action('Older version').click()
  await expect(history).toContainText('background: #ffa960')
  await expect(action('Older version')).toBeDisabled()
  const warning = main.getByRole('status').filter({ hasText:'Some pages could not be recorded' })
  save('styles/site colours.css', 'button { background: #235fee')
  await expect(warning).toBeVisible({ timeout: 10000 })
  await expect(history).toContainText('2 versions')
  await expect(history).toContainText('background: #ffa960')
  // An incoming save should not jump away from a deliberately selected version.
  save('styles/site colours.css', '@media (min-width: 500px) { button { background: #235fee !important } }')
  await expect(history).toContainText('3 versions', { timeout: 10000 })
  await expect(warning).toBeHidden()
  await expect(history).toContainText('background: #ffa960')
  await action('Newer version').click()
  await expect(history).toContainText('background: #101010')
  await history.getByLabel('Saved version').selectOption({ label:'Version 3' })
  await expect(history).toContainText('background: #235fee !important')
  await expect(history).toContainText('@media (min-width: 500px)')
  await expect(action('Newer version')).toBeDisabled()
  assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth))

  await action('Dashboard').click()
  await expect(main.getByText('Recording', { exact: true }).first()).toBeVisible()
  await action('View history').click()
  await action('Stop').click()
  await expect(action('Start preview')).toBeEnabled()
  await assert.rejects(fetch(url))
  await expect(main.getByText('Saved history', { exact: true })).toBeVisible()
  await expect(history).toContainText('3 versions')
  await action('Setup').click()
  await expect(history).toBeHidden()
  await action('History').click()
  await expect(history).toContainText('background: #235fee !important')
  await action('Project settings').click()
  await expect(mac.getByRole('dialog')).toBeVisible()
  await expect(mac.getByLabel('Tailwind stylesheet')).toHaveCount(0)
  await action('Remove from list').click()
  await expect(action('Try Sonora')).toBeVisible()
  assert.deepEqual((await send('state')).projects.map(p => p.id), ['demo'])
  assert.equal(existsSync(join(data, id, 'site-history.sqlite3')), true)
  unchanged()
  assert.deepEqual(errors, [])
})

test('the Mac starts with empty site history and searches beyond the first page of elements', { timeout: 60000 }, async t => {
  const { temp, root, data, save, unchanged } = site(t)
  save('index.html', '<!doctype html><p>Waiting for styles</p>')
  const { page: mac, action } = await harness(t)
  const ui = bundle ? join(bundle, 'Contents/Resources/ui') : join(temp, 'ui')
  if (!bundle) await buildUI(ui)
  const { send } = await connectManager(t, data, bundle)
  await attachInterface(mac, (command, id, value) =>
    command === 'choose' ? send('add', null, root) : send(command, id, value))
  await mac.setViewportSize({ width: 860, height: 560 })
  await mac.goto(pathToFileURL(join(ui, 'index.html')).href)
  await action('Open project').click()
  await action('Start preview').click()
  await expect(mac.getByRole('heading', { name:'Listening for saved styles' })).toBeVisible()
  save('index.html', '<!doctype html><style>p { color: #112233 }</style>\n' + '<p>Item</p>\n'.repeat(105))
  const list = mac.getByRole('region', { name:'Elements' })
  const entries = list.getByRole('button', { name:/^p index\.html:/ })
  await expect(entries).toHaveCount(100, { timeout: 10000 })
  const search = list.getByRole('searchbox')
  await search.fill('index.html:2:1')
  await expect(entries).toHaveCount(1)
  await action('p index.html:2:1').click()
  await search.press('Escape')
  await expect(action('p index.html:2:1')).toHaveAttribute('aria-pressed', 'true')
  await action('Show more elements').click()
  await expect(entries).toHaveCount(105)
  await action('Stop').click()
  await expect(action('Start preview')).toBeEnabled()
  await mac.reload()
  await mac.getByRole('main').getByRole('button', { name:'Café sessions', exact:true }).click()
  await expect(mac.getByRole('region', { name:'Style history' })).toContainText('color: #112233')
  unchanged()
})

test('a failed vanilla switch keeps React running and both style libraries survive restart', { timeout: 60000 }, async t => {
  const { root, data, unchanged } = site(t)
  const { page, create, action } = await harness(t)
  const app = create()
  app.save('package.json', JSON.stringify({ type: 'module', dependencies: { react: '19', vite: '8' } }))
  app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
    import './index.css'
    function Badge() { return <button className="p-4 bg-apricot">Listen</button> }
    createRoot(document.getElementById('app')).render(<Badge/>)`)
  const { send, close } = await connectManager(t, data, bundle)
  const react = await send('add', null, app.root)
  const { id, kind } = await send('add', null, root)
  assert.equal(kind, 'vanilla')
  const first = await send('start', react.id)
  await page.goto(first.url)
  await expect(action('Inspect')).toBeVisible({ timeout: 15000 })
  await expect(action('Listen')).toHaveCSS('background-color', 'rgb(255, 169, 96)')
  const index = join(root, 'index.html')
  renameSync(index, index + '.bak')
  assert.equal((await send('check', id)).ready, false)
  await assert.rejects(send('start', id), /index\.html/)
  assert.equal((await send('state')).active, react.id)
  assert.equal((await fetch(first.url)).status, 200)
  renameSync(index + '.bak', index)
  await page.goto('about:blank')
  const next = await send('start', id)
  assert.equal(next.active, id)
  await assert.rejects(send('stop', react.id), /preview changed/)
  await page.goto(next.url)
  await expect(action('Book')).toBeVisible()
  await close()
  await assert.rejects(fetch(next.url))

  const { send: restart } = await connectManager(t, data, bundle)
  const saved = await restart('state')
  assert.equal(saved.active, undefined)
  assert.equal(saved.projects.find(p => p.id === id).kind, 'vanilla')
  const rows = await restart('library', id)
  assert.deepEqual(rows.map(row => [row.file, row.label, row.count]), [['index.html', 'button', 1]])
  const versions = await restart('versions', id, rows[0])
  assert.equal(versions[0].rules[0].declarations[0].value, '#ffa960')
  assert.deepEqual(await restart('versions', id, {}), [])
  assert.ok((await restart('library', react.id)).some(row => row.key === 'Badge'))
  assert.equal(await restart('git-status', id), null)
  await assert.rejects(restart('git-scan', id), /Could not read local Git history/)
  await assert.rejects(restart('git-import', id, {}), /verify this review/)
  await assert.rejects(restart('git-remove', id, {}), /remove the Git import/)
  await assert.rejects(restart('theme', id, 'styles/site colours.css'), /inspection and recording/)
  await assert.rejects(restart('gallery', id, { file: 'index.html', key: 'Book', op: { type: 'edit' } }), /inspection and recording/)
  assert.equal((await restart('start', id)).active, id)
  await restart('stop', id)
  assert.deepEqual(await restart('library', id), rows)
  assert.equal(existsSync(join(data, id, 'site-history.sqlite3')), true)
  unchanged()
})
