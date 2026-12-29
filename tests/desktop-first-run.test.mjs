import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { expect } from '@playwright/test'
import { attachInterface, connectManager } from '../apps/mac/probe.mjs'
import { buildUI } from '../scripts/mac-ui.mjs'
import { harness } from './support/external.mjs'

test('first run guides a rewind, reviewed restore, undo and React project connection', { timeout: 120000 }, async t => {
  const { page: desktop, action, create } = await harness(t)
  const app = create()
  app.save('package.json', JSON.stringify({ type: 'module', dependencies: { react: '19', vite: '8' } }))
  const source = `import { createRoot } from 'react-dom/client'
    import './index.css'
    function Listen() { return <button className="p-4 bg-apricot">Listen</button> }
    createRoot(document.getElementById('app')!).render(<Listen/>)`
  app.save('src/main.tsx', source)
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-first-run-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bundle = process.env.PENTOMI_TEST_BUNDLE
  const ui = bundle ? join(bundle, 'Contents/Resources/ui') : join(dir, 'ui')
  if (!bundle) await buildUI(ui)
  const browser = desktop.context().browser()
  // In a short window the dial's controls share the top of the screen
  // with the walkthrough. Real clicks catch any overlap blocking Undo.
  const player = await browser.newPage({ viewport: { width: 860, height: 560 } })
  const button = name => player.getByRole('button', { name, exact: true })
  const guide = player.getByRole('region', { name: 'Sonora walkthrough' })
  const gettingStarted = desktop.getByRole('region', { name: 'Getting started' })

  // Cumulative automation times from supervisor launch. The bridge replaces
  // the OS folder picker and browser launch, with no simulated reading time.
  const start = performance.now()
  const mark = label => t.diagnostic(label + ' at ' + ((performance.now() - start) / 1000).toFixed(2) + 's')
  const { send } = await connectManager(t, dir, bundle)
  const opens = await attachInterface(desktop, (command, id, value) =>
    command === 'choose' ? send('add', null, app.root) : send(command, id, value))
  await desktop.goto(pathToFileURL(join(ui, 'index.html')).href)
  await action('Try Sonora').click()
  await expect.poll(() => opens, { timeout: 30000 }).toEqual(['demo'])
  await player.goto((await send('state')).url)
  await expect(guide).toContainText('Inspect', { timeout: 15000 })
  const demo = readdirSync(dir).find(name => name.startsWith('pentomi-sonora-'))
  const readPlayer = () => readFileSync(join(dir, demo, 'app/src/Player.tsx'), 'utf8')
  const original = readPlayer()
  const play = button('Play')
  const mint = 'rgb(140, 255, 196)'
  const peach = 'rgb(255, 172, 118)'
  await expect(play).toHaveCSS('background-color', mint)
  const before = await play.getAttribute('class')
  await button('Inspect').click()
  await expect(guide).toContainText(/play button/i)
  await play.click()
  await expect(guide).toContainText(/ring|←/)
  await player.keyboard.press('ArrowLeft')
  await expect(play).toHaveCSS('background-color', peach)
  mark('First rewind')
  const after = await play.getAttribute('class')
  await expect(guide).toContainText('Review restore')
  await button('Review restore').click()
  await expect(guide).toContainText('Confirm restore')
  await expect(button('Confirm restore')).toBeVisible()
  const review = player.getByRole('region', { name: 'Restore preview' })
  assert.deepEqual(await review.locator('code').allTextContents(), [before, after])
  assert.equal(readPlayer(), original)
  await button('Confirm restore').click()
  await expect(guide).toContainText('Undo restore')
  assert.equal(readPlayer(), original.replace(before, after))
  mark('Restore')

  await player.reload()
  await expect(play).toHaveCSS('background-color', peach)
  await expect(guide).toContainText('Inspect')
  await button('Inspect').click()
  await play.click()
  await expect(guide).toContainText('Undo restore')
  await button('Undo restore').click()
  await expect(play).toHaveCSS('background-color', mint)
  assert.equal(readPlayer(), original)
  mark('Undo after reload')
  await expect(guide).toContainText('Open project')
  await player.close()

  await gettingStarted.getByRole('button', { name: 'Open project' }).click()
  await expect(gettingStarted).toContainText('Start preview')
  await action('Start preview').click()
  await action('Switch preview').click()
  await expect.poll(() => opens.length, { timeout: 30000 }).toBe(2)
  const { active, projects, url } = await send('state')
  assert.equal(active, projects.find(p => p.root === realpathSync(app.root)).id)
  assert.equal(opens[1], active)
  const preview = await browser.newPage()
  await preview.goto(url)
  await expect(preview.getByRole('button', { name: 'Listen' })).toHaveCSS('background-color', 'rgb(255, 169, 96)')
  await expect(preview.getByRole('button', { name: 'Inspect' })).toBeVisible()
  await expect(preview.getByRole('region', { name: 'Sonora walkthrough' })).toHaveCount(0)
  await expect(gettingStarted).toContainText('Project connected')
  mark('Project connected')
  await gettingStarted.getByRole('button', { name: 'Done' }).click()
  await expect(gettingStarted).toBeHidden()
  assert.equal(app.read('src/main.tsx'), source)
  await preview.close()
  await action('Stop').click()
  await expect(action('Start preview')).toBeVisible()
})
