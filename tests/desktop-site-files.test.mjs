import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { connectManager } from '../apps/mac/probe.mjs'

async function setup(t) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'Pentomi local site ')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'site')
  const state = join(temp, 'settings')
  mkdirSync(root)
  mkdirSync(state)
  const { send } = await connectManager(t, state, process.env.PENTOMI_TEST_BUNDLE)
  const save = (name, content = 'private') => {
    const file = join(root, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
  }
  const add = () => send('add', null, root)
  return { root, temp, save, add, send }
}

test('the Mac recognises a plain site, refuses linked entries and rechecks project type before launch', async t => {
  const { root, save, add, send } = await setup(t)
  await assert.rejects(add(), /index\.html/)
  const index = join(root, 'index.html')
  save('../outside.html')
  symlinkSync('../outside.html', index)
  await assert.rejects(add(), /index\.html/)
  rmSync(index)
  linkSync(join(root, '../outside.html'), index)
  await assert.rejects(add(), /index\.html/)
  rmSync(index)
  save('index.html', '<title>Site</title>')
  save('package.json', 'broken')
  await assert.rejects(add(), /package\.json/)
  save('package.json', '{"dependencies":{"react":"19"}}')
  await assert.rejects(add(), /React.*Vite/)
  assert.deepEqual((await send('state')).projects.map(p => p.id), ['demo'])

  // An optional metadata-only manifest never runs package scripts.
  save('package.json', '{"private":true,"scripts":{"start":"touch marker"}}')
  const vanilla = await add()
  assert.equal(vanilla.kind, 'vanilla')
  const { url } = await send('start', vanilla.id)
  assert.equal(await (await fetch(url)).text(), '<title>Site</title>')
  await send('stop')
  assert.ok(!existsSync(join(root, 'marker')))

  save('package.json', '{"dependencies":{"react":"19","vite":"8"}}')
  save('vite.config.js', "import { writeFileSync } from 'node:fs'; writeFileSync('ran', 'yes')")
  assert.equal((await send('check', vanilla.id)).ready, false)
  await assert.rejects(send('start', vanilla.id), /project type changed/)
  await send('forget', vanilla.id)
  const react = await add()
  assert.notEqual(react.kind, 'vanilla')
  assert.ok((await send('check', react.id)).checks.some(row => row.label === 'React'))
  rmSync(join(root, 'package.json'))
  await assert.rejects(send('start', react.id), /project type changed/)
  assert.equal(existsSync(join(root, 'ran')), false)
})

// Send literal path segments without the URL normalisation done by fetch.
function read(url, path, options = {}) {
  return new Promise((resolve, reject) => {
    const client = request(url, { path, ...options }, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', part => { body += part })
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }))
      response.on('error', reject)
    })
    client.on('error', reject)
    client.end()
  })
}

test('local preview serves only public website files under the original folder', async t => {
  const { root, save, add, send } = await setup(t)
  save('index.html', '<title>Home</title>')
  save('photos/index.html', 'Photos')
  save('photos/été 1.css', 'p { color: red }')
  save('folder/secret.txt')
  save('folder/private.json')
  save('vite.config.js', "throw Error('must never run')")
  save('.env')
  save('.git/index.html')
  save('node_modules/tool/index.js')
  save('../sibling/outside.css')
  symlinkSync('../sibling', join(root, 'linked'), 'dir')
  symlinkSync('../sibling/outside.css', join(root, 'alias.css'))
  linkSync(join(root, '../sibling/outside.css'), join(root, 'hard.css'))
  const site = await add()
  const { url } = await send('start', site.id)
  const head = await read(url, '/', { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.body, '')
  assert.equal(head.headers['cache-control'], 'no-store')
  assert.equal(head.headers['content-length'], '19')
  assert.match(head.headers['content-type'], /^text\/html/)
  assert.equal((await read(url, '/photos?tab=1')).headers.location, '/photos/?tab=1')
  assert.equal(await (await fetch(url + 'photos')).text(), 'Photos')
  assert.equal((await read(url, '/photos/%C3%A9t%C3%A9%201.css?v=3')).body, 'p { color: red }')
  for (const path of ['/folder/', '/folder/private.json', '/folder/secret.txt', '/missing.html',
    '/vite.config.js', '/.env', '/.git/index.html', '/%2egit/index.html', '/node_modules/tool/index.js',
    '/linked/outside.css', '/alias.css', '/hard.css', '/../sibling/outside.css', '/%2e%2e/sibling/outside.css',
    '/..%2fsibling/outside.css', '/photos%2Findex.html', '/%5cindex.html', '//photos', '/%00.css', '/bad%.css']) {
    const result = await read(url, path)
    assert.equal(result.status, 404, path)
    assert.equal(result.body, '', path)
  }
  for (const headers of [{ host: 'example.invalid' }, { origin: 'https://example.invalid' },
    { 'sec-fetch-site': 'cross-site' }, { 'service-worker': 'script' }]) {
    assert.equal((await read(url, '/', { headers })).status, 403)
  }
  assert.equal((await read(url, '/', { method: 'POST' })).status, 405)
  assert.equal((await read(url, '/')).body, '<title>Home</title>')
  renameSync(root, root + '-old')
  save('index.html', 'replacement')
  assert.equal((await read(url, '/')).status, 404)
  await send('stop')
})

test('a site can reopen on its last port or choose a new one if occupied', async t => {
  const { save, add, send } = await setup(t)
  save('index.html', 'Home')
  const { id } = await add()
  const { url } = await send('start', id)
  await send('stop')
  assert.equal((await send('start', id)).url, url)
  await send('stop')
  const other = createServer(socket => socket.end())
  other.listen(Number(new URL(url).port), '127.0.0.1')
  await once(other, 'listening')
  t.after(() => other.close())
  const next = await send('start', id)
  assert.notEqual(next.url, url)
  assert.equal(await (await fetch(next.url)).text(), 'Home')
  await send('stop')
})

test('only browser navigations are instrumented and CSS traces obey public file restrictions', async t => {
  const { root, save, add, send } = await setup(t)
  const html = '<!doctype html><h1>Tickets</h1>'
  save('index.html', html)
  save('large.html', html + ' '.repeat(1024 * 1024))
  save('style/this show.css', 'h1 { color: teal }')
  save('large.css', ' '.repeat(1024 * 1024 + 1))
  save('binary.css', Buffer.from([0xff, 0xfe]))
  save('../outside.css')
  save('.secret.css')
  symlinkSync('../outside.css', join(root, 'alias.css'))
  const { id } = await add()
  const { url } = await send('start', id)
  const document = { headers: { 'sec-fetch-dest': 'document' } }
  const styles = { headers: { 'x-pentomi-styles': '1' } }
  const page = await read(url, '/', document)
  assert.match(page.body, /__pentomi\/site-bind\.js#data-pentomi-/)
  assert.ok(!page.body.includes(root))
  assert.equal((await read(url, '/', { headers: { 'sec-fetch-dest': 'iframe' } })).body, html)
  assert.equal((await read(url, '/', styles)).body, html)
  assert.ok(!(await read(url, '/large.html', document)).body.includes('pentomi'))
  assert.equal((await read(url, '/__pentomi/site-trace.mjs', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await read(url, '/__pentomi/manager.mjs')).status, 404)
  for (const file of ['alias.css', '.secret.css', '%2e%2e/outside.css']) {
    assert.equal((await read(url, '/' + file, styles)).status, 404)
  }
  assert.equal((await read(url, '/large.css', styles)).status, 413)
  assert.equal((await read(url, '/binary.css', styles)).status, 415)
  const response = await read(url, '/style/this%20show.css?version=3', styles)
  assert.match(response.headers['content-type'], /^application\/json/)
  assert.ok(!response.body.includes(root))
  const { file, rules, text } = JSON.parse(response.body)
  assert.equal(file, 'style/this show.css')
  const { start, end } = rules[0].declarations[0].source
  assert.equal(text.slice(start, end), 'color: teal')
  await send('stop')
})
