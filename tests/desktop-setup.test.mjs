import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { expect } from '@playwright/test'
import { attachInterface, connectManager } from '../apps/mac/probe.mjs'
import { buildUI, releaseInfo } from '../scripts/mac-ui.mjs'
import { harness } from './support/external.mjs'

test('Mac setup fixes a missing stylesheet and copies feedback without project details', { timeout: 60000 }, async t => {
  const { page, create, action } = await harness(t)
  const app = create()
  const theme = 'src/private-theme.css'
  renameSync(join(app.root, 'src/index.css'), join(app.root, theme))
  app.save('package.json', JSON.stringify({
    private: true, type: 'module', dependencies: { react: '^19.0.0' }, devDependencies: { vite: '^8.0.0' },
  }))
  app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
    import './private-theme.css'
    function PrivateBadge() { return <button className="rounded-full bg-apricot">Preview</button> }
    createRoot(document.getElementById('app')!).render(<PrivateBadge />)`)

  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-setup-ui-')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const bundle = process.env.PENTOMI_TEST_BUNDLE
  const ui = bundle ? join(bundle, 'Contents/Resources/ui') : join(temp, 'ui')
  if (!bundle) await buildUI(ui)
  const { send } = await connectManager(t, temp, bundle)
  const project = await send('add', null, app.root)
  const copies = []
  const opens = await attachInterface(page, async (action, id, value) => {
    if (action !== 'copy') return send(action, id, value)
    copies.push(value)
    return true
  })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setViewportSize({ width: 860, height: 560 })
  await page.goto(pathToFileURL(join(ui, 'index.html')).href)
  await page.getByRole('main').getByRole('button', { name:project.name, exact:true }).click()
  const guide = page.getByRole('region', { name: 'Getting started' })
  await expect(page.getByRole('heading', { name: 'Check your setup' })).toBeVisible()
  await expect(guide).toContainText('Check again')
  await expect(page.getByText('Stylesheet', { exact: true })).toBeVisible()
  await expect(action('Start preview')).toBeDisabled()
  await page.evaluate(() => document.fonts.ready)
  if (process.env.PENTOMI_SETUP_SHOTS) await page.screenshot({ path: '/tmp/pentomi-setup-needs.png' })

  await action('Project settings').click()
  await page.getByLabel('Tailwind stylesheet').fill(theme)
  await action('Save settings').click()
  await expect(page.getByRole('heading', { name: 'Ready to record' })).toBeVisible()
  await expect(guide).toContainText('Start preview')
  await expect(action('Start preview')).toBeEnabled()
  assert.equal((await send('state')).projects.find(p => p.id === project.id).theme, theme)
  if (process.env.PENTOMI_SETUP_SHOTS) await page.screenshot({ path: '/tmp/pentomi-setup-ready.png' })

  await action('Start preview').click()
  await expect(action('Open preview')).toBeVisible({ timeout: 20000 })
  await expect(guide).toContainText('Project connected')
  await expect.poll(() => opens).toEqual([project.id])
  await action('Stop').click()
  await expect(action('Start preview')).toBeVisible()
  await expect(guide).toBeHidden()
  assert.equal((await send('state')).active, undefined)

  await action('Beta feedback').click()
  await action('Copy feedback template').click()
  await expect.poll(() => copies.length).toBe(1)
  const { version, build } = releaseInfo()
  assert.match(copies[0], /If you tried Git, did you find an earlier design\?/)
  assert.equal(copies[0].split('\n')[0], `Pentomi for Mac ${version} (${build})`)
  for (const detail of [project.root, project.name, project.id, temp, theme, 'PrivateBadge', 'bg-apricot']) {
    assert.ok(!copies[0].includes(detail), 'Feedback included a private project detail.')
  }
  await action('Close').click()
  await expect(action('Close')).toBeHidden()
  assert.deepEqual(errors, [])
})
