import assert from 'node:assert/strict'
import {
  cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { connectManager } from '../apps/mac/probe.mjs'

const bundle = process.env.PENTOMI_TEST_BUNDLE
const eventually = fn => expect.poll(fn, { timeout: 8000, intervals: [50, 100, 200] })

async function website(t) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'Pentomi site saves ')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'site')
  const base = join(temp, 'library')
  mkdirSync(base)
  mkdirSync(root)
  const save = (file, contents) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file + '.tmp'), contents)
    renameSync(join(root, file + '.tmp'), join(root, file))
  }
  const read = file => readFileSync(join(root, file), 'utf8')
  const start = async () => {
    const { send, close } = await connectManager(t, base, bundle)
    const { id } = await send('add', null, root)
    const state = () => send('state')
    const library = () => send('library', id)
    const versions = row => send('versions', id, row)
    const stop = () => send('stop', id)
    return { id, send, close, state, library, versions, stop, begin: () => send('start', id) }
  }
  return { temp, root, base, save, read, start }
}

test('Low Tide records three distinct buttons, one shared edit and a single inline edit without Git or an open tab', async t => {
  const { root, base, read, save, start } = await website(t)
  cpSync('examples/vanilla', root, { recursive: true })
  const original = read('styles.css')
  const { id, begin, state, library, versions, close } = await start()
  assert.deepEqual(await library(), [])
  assert.ok(!existsSync(join(base, id)))
  await begin()
  assert.ok(!(await state()).siteWarning)
  const before = await library()
  const buttons = before.filter(row => row.label === 'button.save')
  const art = before.find(row => row.label === 'div.art.orbit')
  assert.equal(buttons.length, 3)
  assert.equal(new Set(buttons.map(row => row.key)).size, 3)
  assert.ok(before.every(row => row.count === 1))

  const dbPath = join(base, id, 'site-history.sqlite3')
  const ruleCount = () => {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try { return db.prepare('SELECT count(*) AS n FROM rules').get().n }
    finally { db.close() }
  }
  const initialRules = ruleCount()
  save('styles.css', original.replace('padding: 12px;', 'padding: 1.25rem !important;'))
  await eventually(async () => (await library()).filter(row => row.count === 2).length).toBe(3)
  assert.equal(ruleCount(), initialRules + 1)
  const changed = await Promise.all(buttons.map(versions))
  assert.deepEqual(changed.map(rows => rows.length), [2, 2, 2])
  for (const [latest, first] of changed) {
    assert.equal(latest.rules[0].key, first.rules[0].key)
    assert.deepEqual(latest.rules[0].declarations.find(d => d.property === 'padding'),
      { property: 'padding', value: '1.25rem', important: true })
    assert.deepEqual(latest.rules[1].conditions, [{ type: 'media', query: '(max-width: 650px)' }])
    assert.ok(latest.id > first.id)
  }
  save('index.html', read('index.html').replace('#9defd1', '#aae2ca'))
  await eventually(async () => (await versions(art)).length).toBe(2)
  assert.equal(ruleCount(), initialRules + 2)
  const after = await library()
  assert.equal(after.filter(row => row.count === 2).length, 4)

  // Behaviour and copy changes, a same-byte atomic write and shifted line
  // numbers must not manufacture versions. Force the final scan on close.
  save('index.html', '\n' + read('index.html').replaceAll('Ines Sol', 'PRIVATE LABEL')
    .replaceAll('>Save</button>', ' onclick="privateHandler()">New</button>'))
  save('script.js', 'function privateHandler() { throw Error("NEVER EXECUTE") }')
  save('styles.css', '\n/* new comment */\n' + read('styles.css'))
  await close()
  const resumed = await start()
  assert.equal((await resumed.state()).active, undefined)
  assert.deepEqual(await resumed.versions(buttons[0]), changed[0])
  await resumed.begin()
  const same = await resumed.library()
  assert.deepEqual(same.map(row => row.latest), after.map(row => row.latest))
  assert.equal(same.find(row => row.key === art.key).line, art.line + 1)
  assert.doesNotMatch(readFileSync(dbPath, 'utf8'), /PRIVATE LABEL|privateHandler|NEVER EXECUTE|new comment/)
  save('styles.css', original)
  await resumed.stop()
  for (const row of buttons) {
    const [reverted, middle, initial] = await resumed.versions(row)
    assert.deepEqual(reverted.rules, initial.rules)
    assert.notDeepEqual(reverted.rules, middle.rules)
  }
  assert.equal(ruleCount(), initialRules + 2)
  assert.deepEqual(readdirSync(root).sort(), ['index.html', 'script.js', 'styles.css'])
  assert.equal(read('styles.css'), original)
})

test('nested pages share a stylesheet and keep independent histories through bad CSS, deletion and restart', async t => {
  const { root, save, start } = await website(t)
  const html = '<!doctype html><link rel=stylesheet href="/css/show%20list.css?v=1">' +
    '<style>button { color: red; color: blue !important }</style><button id="book">Book</button>'
  const sheet = 'css/show list.css'
  const nested = 'shows/index.html'
  const css = '#book { margin: 2em }'
  save('index.html', html)
  save(sheet, css)
  save(nested, html)
  const { begin, library, versions, state, stop } = await start()
  await begin()
  const initial = await library()
  const top = initial.find(row => row.file === 'index.html')
  const other = initial.find(row => row.file === nested)
  assert.equal(initial.length, 2)
  assert.equal(top.key, other.key)
  save(nested, html.replace('blue', 'purple'))
  await eventually(async () => (await versions(other)).length).toBe(2)
  assert.equal((await versions(top)).length, 1)
  const saved = await library()
  save(sheet, '#book { margin: 3rem')
  await eventually(async () => (await state()).siteWarning).toMatch(/could not be recorded/)
  assert.deepEqual(await library(), saved)
  save(sheet, css)
  await eventually(async () => !!(await state()).siteWarning).toBe(false)
  assert.deepEqual(await library(), saved)
  rmSync(join(root, sheet))
  await eventually(async () => !!(await state()).siteWarning).toBe(true)
  assert.deepEqual(await library(), saved)
  save(sheet, '#book { margin: 3rem }')
  await eventually(async () => (await versions(other)).length).toBe(3)
  assert.equal((await versions(top)).length, 2)
  assert.ok(!(await state()).siteWarning)
  rmSync(join(root, nested))
  await stop()
  const archived = await versions(other)
  await begin()
  save(sheet, '#book { margin: 8px }')
  await eventually(async () => (await versions(top)).length).toBe(3)
  assert.deepEqual(await versions(other), archived)
  save('new/late.html', html)
  await eventually(async () => (await library()).length).toBe(3)
  await stop()
  const second = await start()
  assert.deepEqual(await second.versions(other), archived)
  assert.deepEqual((await second.versions(top)).map(v => v.rules[0].declarations[0].value), ['8px', '3rem', '2em'])
})

test('recording respects preview file restrictions, handles bad pages independently and keeps separate project libraries', async t => {
  const { root, temp, base, save, start } = await website(t)
  const html = '<button id="go" style="padding: 5px">Go</button>'
  const hidden = '<button id="other" style="padding: 9em">Outside</button>'
  save('index.html', html)
  save('../outside/page.html', hidden)
  save('../outside/hack.css', 'button { color: orange }')
  save('node_modules/lib/index.html', hidden)
  save('.git/settings.html', hidden)
  save('.hidden.html', hidden)
  save('other.htm', '<link rel="stylesheet" href="alias.css">' + hidden)
  symlinkSync('../outside/hack.css', join(root, 'alias.css'))
  symlinkSync('../outside', join(root, 'alias'), 'dir')
  linkSync(join(temp, 'outside/page.html'), join(root, 'hard.html'))
  const { id, begin, stop, library, send } = await start()
  await begin()
  const initial = await library()
  assert.deepEqual(initial.map(row => row.file), ['index.html'])
  save('index.html', html.replace('5px', '7px'))
  await eventually(async () => (await library())[0].count).toBe(2)
  await stop()
  assert.doesNotMatch(readFileSync(join(base, id, 'site-history.sqlite3'), 'utf8'), /orange|9em|other\.htm/)
  save('../second/index.html', html)
  const second = await send('add', null, join(temp, 'second'))
  await send('start', second.id)
  assert.equal((await send('library', second.id))[0].count, 1)
  assert.equal((await library())[0].count, 2)
  await send('stop', second.id)
})

test('recording counts unchanged pages against the same project limits as a cold start', async t => {
  const { start, save } = await website(t)
  const page = count => '<!doctype html><style>' + 'p { color: teal }'.repeat(count) +
    '</style>' + '<p>Item</p>'.repeat(400)
  save('index.html', page(50))
  save('other.html', page(100))
  save('shows.html', page(100))
  const { begin, library, state, stop } = await start()
  await begin()
  assert.ok(!(await state()).siteWarning)
  assert.equal((await library()).length, 1200)
  save('index.html', page(100))
  await eventually(async () => (await state()).siteWarning).toMatch(/recording limits/)
  await stop()
  await begin()
  assert.match((await state()).siteWarning, /recording limits/)
  assert.equal((await library()).length, 1200)
  save('index.html', page(50))
  await eventually(async () => !!(await state()).siteWarning).toBe(false)
  await stop()
})
