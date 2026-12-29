import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { projectId } from '../apps/mac/library.mjs'
import { connectManager } from '../apps/mac/probe.mjs'
import { harness } from './support/external.mjs'

const bundle = process.env.PENTOMI_TEST_BUNDLE

test('recent projects follow successful opens across restarts and a stale stop cannot interrupt a switch', { timeout: 60000 }, async t => {
  const { page, action, create } = await harness(t)
  function fixture(name) {
    const app = create()
    app.save('package.json', JSON.stringify({ type: 'module', dependencies: { react: '^19', vite: '^8' } }))
    app.save('src/Chip.tsx', `export function Chip() { return <button className="bg-apricot">${name}</button> }`)
    app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
      import { Chip } from './Chip'
      import './index.css'
      createRoot(document.getElementById('app')).render(<Chip/>)`)
    const root = realpathSync(app.root)
    return { ...app, root, id: projectId(root) }
  }
  const a = fixture('First')
  const b = fixture('Second')
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi recent ')))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  const path = join(data, 'desktop.json')
  const legacy = { id: a.id, root: a.root, name: 'First', theme: 'src/index.css' }
  writeFileSync(path, JSON.stringify({ projects: [legacy], licence: '' }))
  const inode = statSync(path).ino
  const { send, close } = await connectManager(t, data, bundle)
  const ids = state => state.projects.map(p => p.id)
  assert.deepEqual((await send('state')).projects[1], { ...legacy, missing: false })
  assert.equal((await send('check', a.id)).ready, true)
  assert.equal(statSync(path).ino, inode)

  const added = await send('add', null, b.root)
  assert.ok(Number.isSafeInteger(added.lastOpened) && added.lastOpened > 0)
  const initial = await send('state')
  assert.deepEqual(ids(initial), ['demo', b.id, a.id])
  const css = a.read('src/index.css')
  rmSync(join(a.root, 'src/index.css'))
  await assert.rejects(send('start', a.id), /Project settings/)
  assert.deepEqual(await send('state'), initial)
  a.save('src/index.css', css)

  const first = await send('start', a.id)
  assert.deepEqual(ids(first), ['demo', a.id, b.id])
  assert.ok(first.projects[1].lastOpened >= added.lastOpened)
  await page.goto(first.url)
  await expect(action('First')).toBeVisible({ timeout: 14000 })
  await page.goto('about:blank')
  const second = await send('start', b.id)
  assert.deepEqual(ids(second), ['demo', b.id, a.id])
  assert.ok(second.projects[1].lastOpened >= first.projects[1].lastOpened)
  await assert.rejects(send('stop', a.id), /preview changed/)
  assert.equal((await send('state')).active, b.id)
  await page.goto(second.url)
  await expect(action('Second')).toBeVisible({ timeout: 14000 })
  await page.goto('about:blank')

  // A failed write must not change the in-memory order or lose the active lock.
  renameSync(path, path + '.backup')
  mkdirSync(path)
  await assert.rejects(send('add', null, a.root))
  assert.deepEqual(await send('state'), second)
  rmSync(path, { recursive: true })
  renameSync(path + '.backup', path)
  await send('add', null, b.root)
  await assert.rejects(send('forget', b.id))
  await assert.rejects(send('theme', b.id, 'test.css'))
  const alias = join(data, 'alias')
  symlinkSync(a.root, alias, 'dir')
  const reopened = await send('add', null, alias)
  assert.equal(reopened.theme, legacy.theme)
  assert.equal(reopened.port, first.projects[1].port)
  assert.ok(reopened.lastOpened >= second.projects[1].lastOpened)
  const recent = await send('state')
  assert.equal(recent.active, b.id)
  assert.deepEqual(ids(recent), ['demo', a.id, b.id])
  assert.equal(recent.projects[0].lastOpened, undefined)
  await close()
  await assert.rejects(fetch(second.url))

  const { send: restart } = await connectManager(t, data, bundle)
  assert.deepEqual((await restart('state')).projects, recent.projects)
  await restart('start', a.id)
  assert.equal((await restart('stop', a.id)).active, undefined)
  await assert.rejects(restart('stop', a.id), /preview changed/)
  assert.equal((await restart('stop', null)).active, undefined)
})

test('Mac projects retain their live history across supervisor restarts and busy ports', { timeout: 120000 }, async t => {
  const { page, action, versions, create } = await harness(t)
  const app = create()
  const root = realpathSync(app.root)
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi projects ')))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  const file = 'src/components/Badge.tsx'
  const original = 'rounded-full bg-apricot p-3'
  const latest = 'rounded-lg bg-black p-3'
  const source = (style, title = 'Latest handler') =>
    `export function Badge() { return <button className="${style}" onClick={() => document.title = '${title}'}>Launch</button> }`
  app.save(file, source(original, 'Old handler'))
  app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
    import { Badge } from '@/components/Badge'
    import './index.css'
    createRoot(document.getElementById('app')!).render(<Badge />)`)
  const config = app.read('vite.config.ts')
  const inspect = async (url, count) => {
    await page.goto(url)
    await action('Inspect').click()
    await action('Launch').click()
    await versions(count, 30000)
  }

  const manager = await connectManager(t, data, bundle)
  const { send } = manager
  const missing = /Project folder is missing/
  // A missing directory, a folder with no manifest and an unsupported package
  // must all leave the saved project list untouched.
  await assert.rejects(send('add', null, join(data, 'missing')), missing)
  await assert.rejects(send('add', null, data), /package\.json/)
  await assert.rejects(send('add', null, root), /React.*Vite/)
  assert.deepEqual((await send('state')).projects.map(p => p.id), ['demo'])
  app.save('package.json', JSON.stringify({
    private: true, type: 'module', dependencies: { react: '^19.0.0' }, devDependencies: { vite: '^8.0.0' },
  }))
  const { id } = await send('add', null, root)
  const alias = join(data, 'alias')
  symlinkSync(root, alias, 'dir')
  assert.equal((await send('add', null, alias)).id, id)
  assert.equal((await send('state')).projects.length, 2)
  assert.deepEqual(await send('library', id), [])
  await assert.rejects(send('theme', id, '../outside.css'))
  await send('theme', id, 'src/index.css')
  const modules = join(root, 'node_modules')
  renameSync(modules, modules + '.disabled')
  await assert.rejects(send('start', id), /dependencies/)
  renameSync(modules + '.disabled', modules)

  const { url, active } = await send('start', id)
  assert.equal(active, id)
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/)
  assert.equal((await send('start', id)).url, url)
  await assert.rejects(send('forget', id))
  await inspect(url, '1 version')
  app.save(file, source(latest))
  await versions('2 versions')
  await expect(action('Launch')).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  const library = await send('library', id)
  assert.deepEqual(library.map(({ file, key, count }) => [file, key, count]), [[file, 'Badge', 2]])
  const history = await send('versions', id, library[0])
  assert.deepEqual(history.map(v => v.style), [latest, original])
  assert.equal(history[0].id, library[0].latest)
  assert.equal(history[0].saved, library[0].saved)
  await page.goto('about:blank')
  assert.equal((await send('stop')).active, undefined)
  assert.equal((await send('stop')).url, undefined)
  await manager.close()

  // Hold the persisted port throughout the restart. Pentomi should leave
  // that listener alone and remember the new address for the next session.
  const occupied = createServer(socket => socket.destroy())
  occupied.listen(Number(new URL(url).port), '127.0.0.1')
  await once(occupied, 'listening')
  t.after(() => occupied.close())
  const moved = root + ' moved'
  renameSync(root, moved)
  const { send: reopen } = await connectManager(t, data, bundle)
  const project = (await reopen('state')).projects.find(p => p.id === id)
  assert.equal(project.missing, true)
  assert.equal(project.theme, 'src/index.css')
  assert.equal(project.port, Number(new URL(url).port))
  await assert.rejects(reopen('start', id), missing)
  assert.deepEqual(await reopen('library', id), library)
  assert.deepEqual(await reopen('versions', id, library[0]), history)
  renameSync(moved, root)
  const restarted = await reopen('start', id)
  assert.notEqual(restarted.url, url)
  assert.equal(occupied.listening, true)
  await inspect(restarted.url, '2 versions')
  await page.keyboard.press('ArrowLeft')
  await expect(action('Launch')).toHaveCSS('background-color', 'rgb(255, 169, 96)')
  await action('Compare').click()
  await expect(action('Launch')).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  await action('Compare').click()
  await action('Review restore').click()
  await expect(action('Confirm restore')).toBeVisible()
  assert.equal(app.read(file), source(latest))
  await action('Confirm restore').click()
  await versions('3 versions')
  assert.equal(app.read(file), source(original))
  assert.equal(app.read('vite.config.ts'), config)
  await page.reload()
  await expect(action('Launch')).toHaveCSS('background-color', 'rgb(255, 169, 96)')
  await action('Launch').click()
  await expect(page).toHaveTitle('Latest handler')
  await action('Inspect').click()
  await action('Launch').click()
  await action('Undo restore').click()
  await versions('4 versions')
  await expect(action('Launch')).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  assert.equal(app.read(file), source(latest))
  const afterUndo = await reopen('versions', id, library[0])
  assert.deepEqual(afterUndo.map(v => v.style), [latest, original, latest, original])
  await page.goto('about:blank')
  await reopen('stop')
  assert.equal((await reopen('start', id)).url, restarted.url)
  await reopen('stop')
  assert.deepEqual((await reopen('forget', id)).projects.map(p => p.id), ['demo'])
  await assert.rejects(reopen('start', id))
  assert.equal((await reopen('add', null, root)).id, id)
  assert.deepEqual(await reopen('versions', id, library[0]), afterUndo)
  assert.equal(app.read(file), source(latest))
  assert.equal(app.read('vite.config.ts'), config)
})
