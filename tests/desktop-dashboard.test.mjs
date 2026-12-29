import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { expect } from '@playwright/test'
import { attachInterface, connectManager } from '../apps/mac/probe.mjs'
import { buildUI } from '../scripts/mac-ui.mjs'
import { harness } from './support/external.mjs'

async function dashboard(t) {
  const { page, create, action } = await harness(t)
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-dashboard-')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const bundle = process.env.PENTOMI_TEST_BUNDLE
  const ui = bundle ? join(bundle, 'Contents/Resources/ui') : join(temp, 'ui')
  if (!bundle) await buildUI(ui)
  const { send } = await connectManager(t, temp, bundle)
  function add(root) {
    const manifest = { type: 'module', dependencies: { react: '19', vite: '8' } }
    writeFileSync(join(root, 'package.json'), JSON.stringify(manifest))
    return send('add', null, root)
  }
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  const loading = Promise.withResolvers()
  const opens = await attachInterface(page, async (command, id, value) => {
    if (command === 'state') await loading.promise
    return send(command, id, value)
  })
  const main = page.getByRole('main')
  const recent = p => main.getByRole('button', { name: p.name, exact: true })
  const heading = name => main.getByRole('heading', { name, exact: true })
  async function launch() {
    await page.setViewportSize({ width: 860, height: 560 })
    await page.goto(pathToFileURL(join(ui, 'index.html')).href)
    await expect(main.getByText('Opening library…')).toBeVisible()
    loading.resolve()
    await expect(heading('Recent projects')).toBeVisible()
  }
  return { page, create, action, temp, add, send, opens, main, recent, heading, launch }
}

test('Mac dashboard recovers from a failed start and keeps recorded saves after a menu stop', { timeout: 90000 }, async t => {
  const { page, create, action, add, send, opens, main, recent, heading, launch } = await dashboard(t)
  const app = create()
  const source = colour => `import { createRoot } from 'react-dom/client'
    import './index.css'
    function Badge() { return <button className="p-4 bg-${colour}">Listen</button> }
    function Counter() { return <button className="p-2 bg-white">Count</button> }
    createRoot(document.getElementById('app')!).render(<><Badge/><Counter/></>)`
  app.save('src/main.tsx', source('apricot'))
  const config = app.read('vite.config.ts')
  app.save('vite.config.ts', "throw Error('Missing preview configuration')")
  const project = await add(app.root)
  const second = await add(create().root)
  const first = recent(project).or(recent(second)).first()
  await page.clock.install()
  await launch()
  await expect(first).toHaveAccessibleName(second.name)
  await first.press('ArrowDown')
  await expect(recent(project)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(action('Start preview')).toBeEnabled()
  await action('Project settings').press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(action('Project settings')).toBeFocused()

  await action('Start preview').press('Enter')
  await expect(page.getByRole('alert')).toContainText('Missing preview configuration', { timeout: 20000 })
  assert.deepEqual(opens, [])
  assert.equal((await send('state')).active, undefined)
  app.save('vite.config.ts', config)
  await expect(action('Start preview')).toBeEnabled()
  await action('Start preview').press('Enter')
  await expect(action('Open preview')).toBeEnabled({ timeout: 20000 })
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect.poll(() => opens).toEqual([project.id])
  const search = main.getByRole('searchbox', { name: 'Find component' })
  await expect(search).toBeVisible({ timeout: 12000 })
  await page.keyboard.press('Meta+f')
  await expect(search).toBeFocused()
  await search.fill('no-such-component')
  await expect(heading('No matching component')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(search).toHaveValue('')
  await expect(search).toBeFocused()
  await search.fill('Badge')
  await page.keyboard.press('ArrowDown')
  await expect(main.getByRole('button', { name: /Badge/ })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(heading('Badge')).toBeVisible()

  await action('Dashboard').press('Enter')
  await expect(heading('Recent projects')).toBeVisible()
  await expect(main.getByText('Recording', { exact: true }).first()).toBeVisible()
  await expect(heading(project.name)).toBeVisible()
  await expect(action('Stop')).toBeEnabled()
  const { active, url } = await send('state')
  assert.equal(active, project.id)
  const preview = await page.context().browser().newPage()
  await preview.goto(url)
  const button = preview.getByRole('button', { name: 'Listen' })
  await expect(button).toHaveCSS('background-color', 'rgb(255, 169, 96)')
  app.save('src/main.tsx', source('black'))
  await expect(button).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  await expect.poll(async () => (await send('library', project.id)).find(c => c.key === 'Badge')?.count).toBe(2)
  await preview.close()

  // Freeze periodic polling. Only the AppKit notification can refresh the dashboard.
  await page.clock.pauseAt(Date.now() + 5000)
  await send('stop', project.id)
  await page.evaluate(() => window.dispatchEvent(new Event('pentomi:refresh')))
  await expect(action('Stop')).toHaveCount(0)
  await expect(main.getByText('Recording', { exact: true })).toHaveCount(0)
  await page.clock.resume()
  await expect(first).toHaveAccessibleName(project.name)
  await recent(project).press('Enter')
  await expect(action('Start preview')).toBeEnabled()
  await expect(heading('Badge')).toBeVisible()
  await expect(main.getByText('2 versions', { exact: true })).toBeVisible()
  await action('Dashboard').click()
  await expect(main.getByText('Resume project', { exact: true })).toBeVisible()
  assert.equal((await send('state')).active, undefined)
  await action('Start preview').click()
  await expect(action('Open preview')).toBeEnabled({ timeout: 20000 })
  await expect.poll(() => opens).toEqual([project.id, project.id])
  await action('Stop').click()
  await expect(action('Start preview')).toBeEnabled()
  assert.equal(app.read('src/main.tsx'), source('black'))
})

test('Mac recents handle long names, a moved project and a retry after a history read error', async t => {
  const { page, action, temp, add, opens, main, recent, heading, launch } = await dashboard(t)
  const projects = []
  for (const name of ['Player', 'Shop', 'App', 'Sample', 'Work', 'Long-' + 'project-'.repeat(22)]) {
    const root = join(temp, name)
    mkdirSync(join(root, 'src'), { recursive: true })
    projects.push(await add(root))
  }
  const latest = projects.at(-1)
  renameSync(projects[1].root, join(temp, 'Moved'))
  const db = join(temp, latest.id, 'history.sqlite3')
  mkdirSync(join(temp, latest.id))
  writeFileSync(db, 'Invalid SQLite fixture')
  await launch()
  await expect(main.getByText('Folder missing', { exact: true })).toBeVisible()
  const search = main.getByRole('searchbox', { name: 'Find project' })
  await search.fill('absent-project')
  await expect(main.getByText(/No matching project/)).toBeVisible()
  await search.press('Escape')
  await expect(search).toHaveValue('')
  await search.press('ArrowDown')
  await expect(recent(latest)).toBeFocused()
  await page.keyboard.press('End')
  await expect(recent(projects[0])).toBeFocused()
  await page.keyboard.press('Home')
  await expect(recent(latest)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(heading('Couldn’t load history')).toBeVisible()
  assert.ok(await main.evaluate(node => node.scrollWidth <= node.clientWidth))
  renameSync(db, db + '.invalid')
  await action('Try again').click()
  await expect(heading('Check your setup')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await action('Dashboard').press('Enter')
  await recent(projects[1]).press('Enter')
  await expect(main.getByText(/Project folder is missing/)).toBeVisible()
  await expect(action('Start preview')).toBeDisabled()
  assert.deepEqual(opens, [])
})
