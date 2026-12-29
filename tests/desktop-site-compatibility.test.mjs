import assert from 'node:assert/strict'
import { cpSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { test } from 'node:test'
import { chromium, expect, webkit } from '@playwright/test'
import { connectManager } from '../apps/mac/probe.mjs'
import { fixture, gitAt } from './support/git.mjs'

const bundle = process.env.PENTOMI_TEST_BUNDLE
const browserType = process.env.PENTOMI_SITE_BROWSER === 'webkit' ? webkit : chromium
const sheet = 'assets/studio.css'
const radius = (element, pixels) => expect(element).toHaveCSS('border-top-left-radius', pixels + 'px')
const eventually = check => expect.poll(check, { intervals: [50, 100, 200], timeout: 10000 })
// Page load alone does not wait for the inspector's dynamic module imports.
const ready = page => expect(page.getByRole('button', { name: 'Inspect', exact: true })).toBeVisible()

// Keep the original shop and the developer's Git configuration out of every
// exercise. The handoff passes the path of the installed app in the bundle.
async function kiln(t) {
  const { root: temp } = fixture(t)
  const root = join(temp, 'Kiln Studio')
  const data = join(temp, 'library')
  cpSync('examples/kiln', root, { recursive: true })
  mkdirSync(data)
  const read = file => readFileSync(join(root, file), 'utf8')
  const save = (file, source) => {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path + '.tmp', source)
    renameSync(path + '.tmp', path)
  }
  const snapshot = () => {
    const names = readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
      .map(entry => relative(root, join(entry.parentPath, entry.name))).filter(file => !file.startsWith('.git/'))
    return Object.fromEntries(names.map(file => [file, read(file)]))
  }
  const browser = await browserType.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1170, height: 860 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.hostname === '127.0.0.1') return route.continue()
    errors.push('Unexpected request to ' + url.hostname)
    return route.abort()
  })
  const start = async () => {
    let manager = await connectManager(undefined, data, bundle)
    t.after(() => manager.close())
    const { id } = await manager.send('add', null, root)
    const send = (action, value) => manager.send(action, id, value)
    async function preview() {
      const { url } = await send('start')
      await page.goto(url)
      await ready(page)
      return url
    }
    async function restart() {
      await manager.close()
      manager = await connectManager(undefined, data, bundle)
      await preview()
    }
    const button = name => page.getByRole('button', { name, exact: true })
    const pick = async target => {
      await button('Inspect').click()
      await target.click()
    }
    const rewind = async target => {
      await pick(target)
      await button('Rewind').click()
      await expect(page.getByRole('dialog', { name: 'Rewind styles' })).toBeVisible()
      await page.keyboard.press('Home')
    }
    const review = async () => {
      await button('Review restore').click()
      await expect(page.getByText(/Review ready/)).toBeVisible()
      const { siteReview } = await send('state')
      assert.equal(siteReview.action, 'restore')
      return siteReview
    }
    const approve = ({ token, options }) => {
      assert.equal(options.length, 1)
      return send('site-confirm', { token, index: 0, shared: options[0].kind !== 'inline' })
    }
    async function undo() {
      const { siteUndo } = await send('state')
      assert.equal(siteUndo.available, true)
      const { siteReview } = await send('site-undo-review', { id: siteUndo.id })
      assert.equal(siteReview.action, 'undo')
      await approve(siteReview)
    }
    async function finish(before) {
      await send('stop')
      assert.deepEqual(snapshot(), before)
      assert.deepEqual(errors, [])
    }
    const db = join(data, id, 'site-history.sqlite3')
    return { db, send, preview, restart, pick, rewind, review, approve, undo, finish }
  }
  return { root, page, read, save, snapshot, start }
}

test('Kiln keeps live bag behaviour and responsive styles through edits, stopped reviews and inline recovery', async t => {
  const { page, read, save, snapshot, start } = await kiln(t)
  const { preview, send, pick, rewind, review, approve, undo, finish } = await start()
  await preview()
  const source = read(sheet)
  const html = read('index.html')
  const records = async key => (await send('library')).find(row => row.key === key)?.count
  save(sheet, source + '\n.action { color:')
  await eventually(async () => (await send('state')).siteWarning).toMatch(/could not be recorded/)
  assert.equal(await records('button#add'), 1)
  save(sheet, source.replace('12px 18px', '16px 22px'))
  await eventually(() => records('button#clear')).toBe(2)
  assert.equal(await records('button#add'), 2)
  assert.ok(!(await send('state')).siteWarning)
  const current = html.replace('#405e50', '#98211e')
  save('index.html', current)
  await eventually(() => records('p#finish')).toBe(2)
  await page.reload()
  const add = page.locator('#add')
  const finishName = page.locator('#finish')
  const bag = page.getByRole('link', { name: 'View bag' })
  await add.click()
  await pick(bag)
  await expect(page.getByRole('region', { name: 'Style sources' })).toContainText('No unique HTML source')
  await expect(page.getByRole('button', { name: 'Rewind' })).toBeHidden()
  await page.keyboard.press('Escape')

  await rewind(add)
  await expect(page.getByRole('dialog')).toContainText('No active style changes')
  await expect(page.getByRole('button', { name: 'Review restore' })).toBeDisabled()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(add).toHaveCSS('padding-top', '16px')
  await rewind(add)
  await expect(add).toHaveCSS('padding-top', '12px')
  await expect(bag).toHaveCSS('padding-top', '16px')
  const stale = await review()
  assert.deepEqual(stale.options[0].conditions, [{ type: 'media', query: '(max-width: 640px)' }])
  // This is an imported module, not a script linked directly from the HTML.
  save('assets/totals.mjs', read('assets/totals.mjs').replace('quantity * 24', '(quantity * 24 - 4)'))
  const before = snapshot()
  await assert.rejects(approve(stale), /changed/)
  assert.deepEqual(snapshot(), before)
  await page.reload()
  await rewind(finishName)
  const cancelled = await review()
  await send('stop')
  await preview()
  await assert.rejects(approve(cancelled), /expired/)
  assert.deepEqual(snapshot(), before)
  await rewind(finishName)
  await expect(finishName).toHaveCSS('color', 'rgb(64, 94, 80)')
  const inline = await review()
  assert.equal(inline.options[0].kind, 'inline')
  await approve(inline)
  assert.deepEqual(snapshot(), { ...before, 'index.html': html })
  await page.reload()
  await ready(page)
  await expect(finishName).toHaveCSS('color', 'rgb(64, 94, 80)')
  await add.click()
  await bag.click()
  await expect(page.locator('#total')).toHaveText('Tide cup × 2 · £44')
  await undo()
  await page.getByRole('button', { name: 'Move toolbar down' }).click()
  await page.getByRole('link', { name: 'Back to studio' }).click()
  await expect(finishName).toHaveCSS('color', 'rgb(152, 33, 30)')
  await page.getByRole('button', { name: 'Move toolbar up' }).click()
  await finish(before)
})

test('Kiln still responds after a stop during inspector loading and gets one inspector on retry', async t => {
  const { page, snapshot, start } = await kiln(t)
  const before = snapshot()
  const { send, preview, pick, finish } = await start()
  const warnings = []
  page.on('console', message => {
    if (message.type() === 'warning' && message.text().startsWith('Pentomi')) warnings.push(message.text())
  })
  // Hold just the inspector module until the real preview child has exited.
  // Let the site finish loading its own modules first.
  let held
  await page.route('**/__pentomi/site-inspector.mjs', route => { held = route }, { times: 1 })
  const { url } = await send('start')
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await eventually(() => !!held).toBe(true)
  const add = page.locator('#add')
  const count = page.locator('#count')
  await add.click()
  await expect(count).toHaveText('1')
  await send('stop')
  await held.continue()
  await eventually(() => warnings).toEqual(['Pentomi could not load the inspector. Start the preview and reload this page.'])
  await expect(page.locator('pentomi-inspector')).toHaveCount(0)
  await add.click()
  await expect(count).toHaveText('2')
  await preview()
  await expect(page.locator('pentomi-inspector')).toHaveCount(1)
  await pick(add)
  await expect(page.getByRole('region', { name: 'Style sources' })).toContainText('One version')
  await page.keyboard.press('Escape')
  await expect(count).toHaveText('2')
  await add.click()
  await expect(count).toHaveText('3')
  assert.equal(warnings.length, 1)
  await finish(before)
})

test('Kiln recovers Git CSS across pages without changing staged work or sharing private history with the site', async t => {
  const { root, page, read, save, snapshot, start } = await kiln(t)
  const git = gitAt(root)
  const files = snapshot()
  const corners = px => files[sheet].replace('border-radius: 26px;', 'border-radius: ' + px + 'px;')
  git('init', '-q', '-b', 'main')
  save('index.html', files['index.html'].replace('Add to bag', 'RetiredLabel'))
  save('assets/shop.js', 'throw Error("RetiredHandler")')
  save(sheet, corners(3))
  git('add', '.')
  git('commit', '-qm', 'CopperSubject', '--author', 'CopperAuthor <private@example.invalid>', '-m', 'CopperBody')
  const first = git('rev-parse', 'HEAD')
  save('index.html', files['index.html'])
  save('assets/shop.js', files['assets/shop.js'])
  save(sheet, corners(14))
  git('add', '.')
  git('commit', '-qm', 'LatestSubject')
  const head = git('rev-parse', 'HEAD')
  save(sheet, corners(9))
  git('add', sheet)
  const index = () => readFileSync(join(root, '.git/index'))
  const staged = index()
  save(sheet, files[sheet] + '/* Uncommitted theme */\n')
  const before = snapshot()
  const { db, send, preview, restart, rewind, review, approve, undo, finish } = await start()
  const scan = await send('git-scan')
  assert.equal(scan.head, head)
  assert.equal(scan.scope.pending, 4)
  const privateText = /private@example|CopperBody|RetiredHandler|RetiredLabel/
  const attribution = /CopperSubject|CopperAuthor|LatestSubject/
  assert.doesNotMatch(JSON.stringify(scan), privateText)
  assert.doesNotMatch(JSON.stringify(scan), attribution)
  assert.equal((await send('git-import', { head })).imported, 4)
  assert.deepEqual(snapshot(), before)
  const row = (await send('library')).find(row => row.key === 'button#add')
  const versions = await send('versions', { file: row.file, key: row.key })
  assert.deepEqual(versions.map(version => version.git?.hash), [undefined, head, first])
  assert.equal(versions[2].git.author, 'CopperAuthor')
  assert.equal(versions[2].git.subject, 'CopperSubject')
  const url = await preview()
  assert.equal((await page.request.get(url + '.git/HEAD')).status(), 404)
  const add = page.getByRole('button', { name: 'Add to bag' })
  const bag = page.getByRole('link', { name: 'View bag' })
  await add.click()
  const response = page.waitForResponse(r => r.url().includes('/__pentomi/timeline?'))
  await rewind(add)
  const timeline = await (await response).text()
  assert.doesNotMatch(timeline, privateText)
  assert.doesNotMatch(timeline, attribution)
  for (const sensitive of [root, first, head, 'Uncommitted theme']) assert.ok(!timeline.includes(sensitive))
  await expect(page.getByRole('dialog')).toContainText('Git')
  await radius(add, 3)
  await radius(bag, 26)
  const proposal = await review()
  const [change] = proposal.options
  assert.equal(change.file, sheet)
  assert.equal(change.from, 'border-radius: 26px;')
  assert.equal(change.to, 'border-radius: 3px;')
  // The generated link is a real browser match, absent from the saved markup.
  assert.equal(change.matches, 2)
  assert.deepEqual(change.pages, [{ file: 'index.html', count: 1 }, { file: 'bag/index.html', count: 1 }])
  assert.deepEqual(snapshot(), before)
  await approve(proposal)
  assert.deepEqual(snapshot(), { ...before, [sheet]: corners(3) + '/* Uncommitted theme */\n' })
  await page.reload()
  await ready(page)
  await radius(add, 3)
  await radius(bag, 3)
  await add.click()
  await bag.click()
  await ready(page)
  await radius(page.locator('#clear'), 3)
  await expect(page.locator('#total')).toHaveText('Tide cup × 2 · £48')
  await page.locator('#clear').click()
  await expect(page.locator('#total')).toHaveText('Your bag is empty.')
  await send('stop')
  assert.equal(await send('git-remove', { head }), null)
  const retained = await send('versions', { file: row.file, key: row.key })
  assert.equal(retained.length, 2)
  assert.ok(retained.every(version => !version.git))
  await restart()
  await undo()
  await page.reload()
  await ready(page)
  await radius(add, 26)
  await finish(before)
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.equal(git('show', ':' + sheet), corners(9).trimEnd())
  assert.deepEqual(index(), staged)
  assert.doesNotMatch(readFileSync(db, 'utf8'), privateText)
})

test('Kiln records one shared save across 26 pages and reviews the full saved scope', async t => {
  const { page, read, save, snapshot, start } = await kiln(t)
  const grid = Array.from({ length: 24 }, (_, i) =>
    '<button class="action" id="item-' + i + '">Add ' + i + '</button>').join('\n')
  for (let n = 1; n <= 24; n++) save('collection/' + n + '/index.html',
    '<!doctype html><link rel="stylesheet" href="/assets/studio.css"><main>' + grid + '</main>')
  const { send, preview, rewind, review, finish } = await start()
  const begin = performance.now()
  await preview()
  const opened = performance.now()
  const rows = await send('library')
  const saved = performance.now()
  save(sheet, read(sheet).replace('border-radius: 26px;', 'border-radius: 16px;'))
  await eventually(async () => (await send('library')).filter(row => row.count === 2).length).toBe(578)
  assert.ok(!(await send('state')).siteWarning)
  const elapsed = performance.now() - saved
  const before = snapshot()
  await page.reload()
  await rewind(page.locator('#add'))
  const reviewing = performance.now()
  const { options } = await review()
  const duration = performance.now() - reviewing
  assert.equal(options.length, 1)
  assert.equal(options[0].pages.length, 26)
  assert.equal(options[0].incomplete, false)
  assert.equal(options[0].pages.reduce((sum, page) => sum + page.count, 0), 578)
  await finish(before)
  t.diagnostic(rows.length + ' styled elements · start to page load ' + Math.round(opened - begin) +
    ' ms · save to all 578 versions visible ' + Math.round(elapsed) + ' ms · review ' + Math.round(duration) + ' ms')
})
