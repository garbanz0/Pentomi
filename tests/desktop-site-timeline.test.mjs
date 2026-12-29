import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { connectManager } from '../apps/mac/probe.mjs'
import { openSiteHistory } from '../apps/mac/site-history.mjs'

const endpoint = '/__pentomi/timeline'
const query = '?line=3&column=1'
const html = `<!doctype html><base href="/assets/"><link rel=stylesheet href="book%20now.css?v=2">
<script type=module src="./buy.mjs"></script>
<button id=book style="margin:4px" onclick="doNotSend()">Book</button>`
const sheet = 'assets/book now.css'
const script = 'assets/buy.mjs'
const css = size => `button:hover, button, #book { padding: ${size}px !important }`

async function site(t, seed) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'Pentomi website dial ')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'site')
  const base = join(temp, 'library')
  mkdirSync(base)
  const save = (file, text) => {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path + '.saving', text)
    renameSync(path + '.saving', path)
  }
  save('index.html', html)
  save('shows/index.html', html.replace('4px', '23vh'))
  save(sheet, css(4))
  save(script, 'function doNotSend() {}')
  const { send } = await connectManager(t, base, process.env.PENTOMI_TEST_BUNDLE)
  const { id } = await send('add', null, root)
  if (seed) {
    const history = openSiteHistory(base, id)
    try { seed(history) }
    finally { history.close() }
  }
  const { url } = await send('start', id)
  function read(path, headers, method = 'GET') {
    return new Promise((resolve, reject) => {
      request(url, { path, headers, method }, response => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', data => { body += data })
        response.on('end', () => resolve({ status: response.statusCode, body, headers: response.headers }))
        response.on('error', reject)
      }).on('error', reject).end()
    })
  }
  async function load(path = '/') {
    const document = await read(path, { 'sec-fetch-dest': 'document' })
    const marker = document.body.match(/site-bind\.js#(data-pentomi-[0-9a-f]+)/)[1]
    const headers = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin', 'x-pentomi-page': marker }
    const get = (params = query, overrides) => read(endpoint + params, { ...headers, ...overrides })
    const check = () => read(endpoint, headers, 'HEAD')
    return { headers, get, check }
  }
  const library = () => readFileSync(join(base, id, 'site-history.sqlite3'))
  return { root, save, load, read, library }
}

test('only current element coordinates on the loaded page resolve to recorded styles', async t => {
  const { root, save, load, read, library } = await site(t)
  save(sheet, css(14))
  const { headers, get, check } = await load()
  const current = await get()
  assert.equal(current.status, 200)
  assert.equal(current.headers['cache-control'], 'no-store')
  assert.match(current.headers['content-type'], /^application\/json/)
  assert.doesNotMatch(current.body, /doNotSend|23vh|shows|buy\.mjs/)
  assert.ok(!current.body.includes(root))
  const { versions, truncated } = JSON.parse(current.body)
  assert.equal(truncated, false)
  assert.deepEqual(versions.map(v => v.rules[0].declarations[0].value), ['4px', '14px'])
  assert.deepEqual(versions[0].rules[0].selectors, [
    { text: 'button', specificity: [0, 0, 1] }, { text: '#book', specificity: [1, 0, 0] },
  ])
  assert.ok(versions[1].id > versions[0].id && versions[1].saved >= versions[0].saved)
  assert.equal(versions[1].rules[1].kind, 'inline')
  const before = library()
  const nested = await load('/shows/')
  assert.match((await nested.get()).body, /23vh/)
  assert.equal((await get()).body, current.body)
  assert.deepEqual(JSON.parse((await get('?line=3&column=2')).body).versions, [])
  assert.equal((await check()).status, 204)
  for (const params of ['', query + '&file=shows/index.html', query + '&key=button', '?line=3&column=0']) {
    assert.equal((await get(params)).status, 400)
  }
  for (const overrides of [{ 'x-pentomi-page': '' }, { 'sec-fetch-mode': 'cors' }, { 'sec-fetch-site': 'cross-site' }]) {
    assert.equal((await get(query, overrides)).status, 403)
  }
  assert.equal((await get(query, { 'x-pentomi-page': 'unknown' })).status, 409)
  assert.equal((await read(endpoint + query, headers, 'POST')).status, 405)
  assert.deepEqual(library(), before)
})

test('atomic changes to HTML, linked CSS and scripts invalidate the old page even before the next scan', async t => {
  const { save, load } = await site(t)
  let page = await load()
  save('shows/index.html', html)
  assert.equal((await page.check()).status, 204)
  for (const [file, text] of [[script, 'function doNotSend() {}'], [sheet, css(9)], ['index.html', html.replace('book style', 'new style')]]) {
    save(file, text)
    assert.equal((await page.check()).status, 409)
    assert.equal((await page.get()).status, 409)
    page = await load()
    assert.equal((await page.check()).status, 204)
  }
  // Reusing the same line and column with a different ID cannot retrieve
  // the deleted button's history, even though the Mac library retains it.
  assert.equal(JSON.parse((await page.get()).body).versions.length, 1)
  save('index.html', html.split('<button')[0] + '<main>Shows</main>')
  const removed = await load()
  assert.deepEqual(JSON.parse((await removed.get()).body).versions, [])
  save('index.html', html)
  save(sheet, 'button { color:')
  const invalid = await load()
  assert.deepEqual(JSON.parse((await invalid.get()).body).versions, [])
})

test('browser timelines take only complete recent versions within both caps', async t => {
  const { load } = await site(t, history => {
    const rule = value => ({
      key: 'button', selector: 'button', kind: 'linked', file: sheet, conditions: [], line: 1, column: 1,
      declarations: [{ property: '--length', value, important: false }],
    })
    const snapshot = (file, rules) => ({
      file, elements: [{ key: 'button#book', label: 'button#book', line: 3, column: 1, rules }],
    })
    const recent = Array.from({ length: 501 }, (_, i) => snapshot('index.html', [rule(i + 'px')]))
    const large = rule('a'.repeat(800_000))
    history.record([...recent, snapshot('shows/index.html', [large, large, large])])
  })
  const recent = JSON.parse((await (await load()).get()).body)
  assert.equal(recent.truncated, true)
  assert.equal(recent.versions.length, 500)
  assert.equal(recent.versions[0].rules[0].declarations[0].value, '2px')
  assert.equal(recent.versions.at(-1).rules[0].declarations[0].property, 'padding')
  const large = JSON.parse((await (await load('/shows/')).get()).body)
  assert.equal(large.truncated, true)
  assert.equal(large.versions.length, 1)
  assert.equal(large.versions[0].rules.length, 2)
})
