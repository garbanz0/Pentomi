import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { chromium, expect, webkit } from '@playwright/test'
import { attachInterface, connectManager } from '../apps/mac/probe.mjs'
import { buildUI } from '../scripts/mac-ui.mjs'

const bundle = process.env.PENTOMI_TEST_BUNDLE
const browserType = process.env.PENTOMI_SITE_BROWSER === 'webkit' ? webkit : chromium
const button = (page, name) => page.getByRole('button', { name, exact: true })
const lowTide = file => readFileSync(join('examples/vanilla', file), 'utf8')

async function website(t, files) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'Pentomi restore ')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'My website')
  const data = join(temp, 'library')
  mkdirSync(data)
  const read = file => readFileSync(join(root, file), 'utf8')
  const save = (file, text) => {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path + '.saving', text)
    renameSync(path + '.saving', path)
    files[file] = text
  }
  for (const [file, text] of Object.entries(files)) save(file, text)
  const names = () => readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory()).map(entry => join(entry.parentPath, entry.name).slice(root.length + 1)).sort()
  const errors = []
  const browser = await browserType.launch()
  t.after(() => browser.close())
  const tab = async (width, height) => {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(7000)
    page.on('pageerror', error => errors.push(error.message))
    return page
  }
  const page = await tab(1280, 850)
  let manager = await connectManager(undefined, data, bundle)
  t.after(() => manager.close())
  const { id } = await manager.send('add', null, root)
  const send = (action, value) => manager.send(action, id, value)
  let { url } = await send('start')
  const restart = async () => {
    await manager.close()
    manager = await connectManager(undefined, data, bundle)
    url = (await send('start')).url
    await page.goto(url)
  }
  async function desktop() {
    const ui = bundle ? join(bundle, 'Contents/Resources/ui') : join(temp, 'ui')
    if (!bundle) await buildUI(ui)
    const mac = await tab(860, 560)
    await attachInterface(mac, (...args) => manager.send(...args))
    await mac.goto(pathToFileURL(join(ui, 'index.html')).href)
    await button(mac.locator('.projects'), 'My website').click()
    return mac
  }
  const recorded = (label, count) => expect.poll(async () =>
    (await send('library')).find(el => el.label === label)?.count, { intervals: [50, 100, 200] }).toBe(count)
  const proposal = async (target, status = 202) => {
    await button(page, 'Inspect').click()
    await target.click()
    await button(page, 'Rewind').click()
    await expect(button(page, 'Review restore')).toBeDisabled()
    await page.keyboard.press('Home')
    const received = page.waitForResponse(r => r.url().endsWith('/__pentomi/review'))
    await button(page, 'Review restore').click()
    const reply = await received
    assert.equal(reply.status(), status)
    assert.equal(await reply.headerValue('content-length'), '0')
    if (status !== 202) return
    await expect(page.getByText(/Review ready/)).toBeVisible()
    const { siteReview } = await send('state')
    assert.equal(siteReview.action, 'restore')
    return siteReview
  }
  async function finish() {
    await send('stop')
    for (const [file, text] of Object.entries(files)) assert.deepEqual(readFileSync(join(root, file)), Buffer.from(text))
    assert.deepEqual(names(), Object.keys(files).sort())
    assert.deepEqual(errors, [])
  }
  return { page, url, send, desktop, restart, read, save, recorded, proposal, finish }
}

test('Low Tide reviews one shared declaration in the Mac app, records it and undoes after restarting', async t => {
  const source = lowTide('styles.css')
  const old = source.replace('border-radius: 30px;', 'border-radius: 4px;')
    .replace('padding: 12px;', 'padding: 8px;').replace('background: transparent;', 'background: #ffebca;')
  const other = '<!doctype html><link rel="stylesheet" media="screen" href="../styles.css"><button class="save">Save</button>'
  const { read, save, recorded, restart, url, desktop, send, page, proposal, finish } = await website(t, {
    'index.html': lowTide('index.html'), 'styles.css': old, 'script.js': 'throw Error("obsolete")',
    'shows/index.html': other, 'partial.html': '<link rel="stylesheet" href="missing.css">',
  })
  save('script.js', lowTide('script.js'))
  save('styles.css', source)
  await recorded('button.save', 2)
  const mac = await desktop()
  const action = name => button(mac, name)
  const sync = () => mac.evaluate(() => window.dispatchEvent(new Event('pentomi:refresh')))
  const dialog = mac.getByRole('dialog', { name: 'Review restore' })
  const all = mac.getByRole('checkbox', { name: 'Apply to all matches' })
  const target = button(page, 'Save Ines Sol')
  await page.goto(url)
  await page.locator('.save').last().evaluate(el => { el.hidden = true })
  await proposal(target)
  await sync()
  await expect(dialog).toBeVisible()
  await mac.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  assert.equal(read('styles.css'), source)
  const { token, options } = await proposal(target)
  assert.deepEqual(options.map(o => o.property), ['padding', 'border-radius', 'background'])
  assert.equal(options[1].matches, 3)
  assert.equal(options[1].visible, 2)
  assert.deepEqual(options[1].pages, [{ file:'index.html', count:3 }, { file:'shows/index.html', count:1 }])
  assert.equal(options[1].incomplete, true)
  await sync()
  await expect(dialog).toContainText('shows/index.html')
  await expect(dialog).toContainText('Some pages could not be checked')
  await expect(action('Confirm restore')).toBeDisabled()
  await all.check()
  await dialog.getByRole('combobox').selectOption('1')
  await expect(all).not.toBeChecked()
  await expect(dialog).toContainText('styles.css:68:3')
  await expect(dialog).toContainText('border-radius: 30px;')
  await expect(dialog).toContainText('border-radius: 4px;')
  await assert.rejects(send('site-confirm', { token, index:1, shared:false }), /all matches/)
  assert.equal(read('styles.css'), source)
  await all.check()
  await action('Confirm restore').click()
  await expect(mac.getByRole('region', { name:'Website changes' })).toContainText('Style restored')
  assert.equal(read('styles.css'), source.replace('border-radius: 30px;', 'border-radius: 4px;'))
  await assert.rejects(send('site-confirm', { token, index:1, shared:true }), /expired/)
  await recorded('button.save', 3)
  await page.reload()
  for (const save of await page.locator('.save').all()) {
    await expect(save).toHaveCSS('border-top-left-radius', '4px')
    await expect(save).toHaveCSS('padding-top', '12px')
  }
  await target.click()
  await expect(page.locator('#count')).toHaveText('1 saved')
  await page.goto(url + 'shows/')
  await expect(page.locator('button.save')).toHaveCSS('border-top-left-radius', '4px')
  await restart()
  await sync()
  await action('Undo restore').click()
  await expect(mac.getByRole('dialog', { name:'Review undo' })).toContainText('styles.css:68:3')
  await expect(action('Confirm undo')).toBeDisabled()
  await all.check()
  await action('Confirm undo').click()
  await expect(mac.getByRole('region', { name:'Website changes' })).toContainText('Restore undone')
  await recorded('button.save', 4)
  await page.reload()
  await expect(target).toHaveCSS('border-top-left-radius', '30px')
  await mac.close()
  await finish()
})

test('inline confirmation preserves changed markup, handlers and CRLF, with exact undo after a reload', async t => {
  const old = '\uFEFF<!doctype html>\r\n<button id="play" style="color: red; padding: 4px">Old</button>'
  const current = old.replace('Old', 'Play 🎵').replace('padding: 4px', 'padding :  12px')
    .replace('id="play"', 'id="play" onclick="this.textContent=\'Playing\'"')
  const { page, url, recorded, read, save, send, proposal, finish } = await website(t, { 'index.html':old })
  save('index.html', current)
  await recorded('button#play', 2)
  await page.goto(url)
  const play = page.locator('#play')
  const { token, options } = await proposal(play)
  assert.deepEqual(options.map(o => [o.kind, o.property]), [['inline', 'padding']])
  await assert.rejects(send('site-confirm', { token: 'invalid', index:0 }), /expired/)
  await assert.rejects(send('site-confirm', { token, index:1 }), /Choose one/)
  assert.equal(read('index.html'), current)
  const { siteUndo } = await send('site-confirm', { token, index:0 })
  assert.equal(read('index.html'), current.replace('12px', '4px'))
  await page.reload()
  await expect(play).toHaveCSS('padding-top', '4px')
  await play.click()
  await expect(play).toHaveText('Playing')
  const { siteReview } = await send('site-undo-review', { id:siteUndo.id })
  assert.equal(siteReview.options[0].to, options[0].from)
  await send('site-confirm', { token:siteReview.token, index:0 })
  await finish()
})

const html = '<!doctype html><link rel="stylesheet" href="site.css"><script src="app.js"></script><button id="book">Book</button>'
const css = '#book { padding: 20px }'
async function booking(t, extra = {}) {
  const app = await website(t, { 'index.html':html, 'site.css':css.replace('20', '6'), 'app.js':'', ...extra })
  app.save('site.css', css)
  await app.recorded('button#book', 2)
  await app.page.goto(app.url)
  return { ...app, book:button(app.page, 'Book') }
}

test('reviews reject concurrent HTML, CSS, script and scope changes including atomic replacements and stale undo', async t => {
  const { page, read, save, send, book, proposal, finish } = await booking(t)
  const confirm = token => send('site-confirm', { token, index:0, shared:true })
  for (const [file, text] of [['app.js', '// revised handler'], ['index.html', html + '<p>New</p>'],
    ['site.css', css], ['other.html', html], ['site.css', css.replace('20', '24')]]) {
    const { token } = await proposal(book)
    save(file, text)
    await assert.rejects(confirm(token), /changed/)
    await assert.rejects(confirm(token), /expired/)
    assert.equal(read('site.css'), file === 'site.css' ? text : css)
    await page.reload()
  }
  await expect(book).toHaveCSS('padding-top', '24px')
  const { siteUndo } = await confirm((await proposal(book)).token)
  assert.equal(read('site.css'), css.replace('20', '6'))
  const { siteReview } = await send('site-undo-review', { id:siteUndo.id })
  save('app.js', '// another save')
  await assert.rejects(confirm(siteReview.token), /changed/)
  save('site.css', css.replace('20', '10'))
  await assert.rejects(send('site-undo-review', { id:siteUndo.id }), /changed/)
  await finish()
})

test('a second page pinning the shared stylesheet prevents restore and undo', async t => {
  const { book, proposal, send, finish, read, save, page } = await booking(t, {
    'protected.html': '<link rel="stylesheet" href="site.css" integrity="sha384-example">',
  })
  await proposal(book, 422)
  assert.equal((await send('state')).siteReview, undefined)
  await page.keyboard.press('Escape')
  save('protected.html', html)
  const { token } = await proposal(book)
  const { siteUndo } = await send('site-confirm', { token, index:0, shared:true })
  const undo = () => send('site-undo-review', { id:siteUndo.id })
  save('protected.html', '<link rel="stylesheet" href="site.css" integrity="sha384-new">')
  await assert.rejects(undo(), /integrity check/)
  assert.equal(read('site.css'), css.replace('20', '6'))
  save('protected.html', html)
  const { siteReview } = await undo()
  await send('site-confirm', { token:siteReview.token, index:0, shared:true })
  await finish()
})

test('a site can request a review but cannot supply edits, approve a proposal, or replace a pending review', async t => {
  const make = n => '<!doctype html><style>@media screen {button { padding: ' + n +
    'px }}</style><button>Pay</button><button>Cancel</button>'
  const { page, url, save, recorded, send, proposal, read, finish } = await website(t, { 'index.html':make(4) })
  save('index.html', make(9))
  await recorded('button', 2)
  await page.goto(url)
  const request = page.waitForRequest(r => r.url().endsWith('/__pentomi/review'))
  const { token, options } = await proposal(button(page, 'Pay'))
  assert.equal(options[0].kind, 'embedded')
  assert.deepEqual(options[0].conditions, [{ type:'media', query:'screen' }])
  assert.equal(options[0].pages[0].count, 2)
  const original = await request
  const marker = await original.headerValue('x-pentomi-page')
  const data = original.postDataJSON()
  assert.deepEqual(Object.keys(data).sort(), ['column', 'line', 'scope', 'version'])
  const statuses = await page.evaluate(async ({ marker, data }) => {
    async function submit(body, key = marker, endpoint = 'review') {
      const response = await fetch('/__pentomi/' + endpoint, {
        method:'POST', mode:'same-origin', referrerPolicy:'same-origin',
        headers:{ 'Content-Type':'application/json', 'X-Pentomi-Page':key },
        body:JSON.stringify(body),
      })
      return [response.status, await response.text()]
    }
    return [
      await submit(data, ''), await submit(data, 'expired'), await submit({ ...data, file:'index.html' }),
      await submit({ ...data, scope:[{ index:0, visible:3, matches:2 }] }),
      await submit({ ...data, version:'x'.repeat(33000) }), await submit(data),
      await submit({ action:'site-confirm' }, marker, 'confirm'),
    ]
  }, { marker, data })
  assert.deepEqual(statuses, [403, 409, 400, 400, 400, 423, 405].map(code => [code, '']))
  assert.equal((await send('state')).siteReview.token, token)
  await assert.rejects(send('site-confirm', { token, index:0, shared:'yes' }), /all matches/)
  assert.equal(read('index.html'), make(9))
  const { siteUndo } = await send('site-confirm', { token, index:0, shared:true })
  assert.equal(read('index.html'), make(4))
  const { siteReview } = await send('site-undo-review', { id:siteUndo.id })
  await send('site-confirm', { token:siteReview.token, index:0, shared:true })
  await finish()
})
