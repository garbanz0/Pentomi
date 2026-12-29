import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { expect } from '@playwright/test'
import { attachInterface, connectManager } from '../apps/mac/probe.mjs'
import { buildUI } from '../scripts/mac-ui.mjs'
import { harness } from './support/external.mjs'
import { fixture, gitAt } from './support/git.mjs'

test('Mac reviews imports, rejects stale results, refreshes a running React project and removes only Git versions',
  { timeout: 90000 }, async t => {
    const { page, create, action } = await harness(t)
    const app = create()
    const file = 'src/Reserve.tsx'
    const source = style => `export function Reserve() { return <button className="${style}">Book</button> }`
    app.save('package.json', JSON.stringify({ type: 'module', dependencies: { react: '19', vite: '8' } }))
    app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
      import { Reserve } from './Reserve'
      import './index.css'
      createRoot(document.getElementById('app')).render(<Reserve/>)`)
    const git = gitAt(app.root)
    git('init', '-q', '-b', 'main')
    const commit = style => {
      app.save(file, source(style))
      git('add', 'src')
      git('commit', '-qm', 'Private design notes')
      return git('rev-parse', 'HEAD')
    }
    const first = 'p-2 bg-apricot'
    const second = 'p-4 bg-white'
    const third = 'p-6 bg-black'
    const current = 'p-8 bg-white'
    commit(first)
    const head = commit(second)

    const { root } = fixture(t)
    const bundle = process.env.PENTOMI_TEST_BUNDLE
    const ui = bundle ? join(bundle, 'Contents/Resources/ui') : join(root, 'ui')
    if (!bundle) await buildUI(ui)
    const { send } = await connectManager(t, root, bundle)
    const { id, name } = await send('add', null, app.root)
    const opens = await attachInterface(page, send)
    const dialog = page.getByRole('dialog')
    const click = label => dialog.getByRole('button', { name: label, exact: true }).click()
    const status = () => send('git-status', id)
    const versions = () => send('versions', id, { file, key: 'Reserve' })
    const view = async count => {
      await click('View history')
      await expect(dialog).toBeHidden()
      await expect(page.getByText(count + ' versions', { exact: true })).toBeVisible()
    }
    const shot = async label => {
      if (process.env.PENTOMI_GIT_SHOTS) await page.screenshot({ path: join(process.env.PENTOMI_GIT_SHOTS, label + '.png') })
    }
    await page.setViewportSize({ width: 1100, height: 706 })
    await page.goto(pathToFileURL(join(ui, 'index.html')).href)
    await page.getByRole('main').getByRole('button', { name, exact: true }).click()
    await action('Scan Git history').click()
    await action('Review import').click()
    await expect(dialog.getByLabel('Matched components')).toContainText('Reserve')
    await expect(dialog.getByLabel('Design dates')).toContainText(/\d{4}/)
    await expect(dialog).toContainText(/\d+\s+KB/)
    await expect(dialog).toContainText('on this Mac')
    await expect(dialog).toContainText(head.slice(0, 8))
    await expect(dialog).toContainText('main')
    await expect(dialog).not.toContainText(/Private design notes|bg-apricot|test@example/)
    assert.equal(existsSync(join(root, id, 'history.sqlite3')), false)
    await shot('ReviewImport')
    await click('What was skipped')
    await expect(dialog.getByText(/Consecutive repeats/)).toBeVisible()
    await click('Import designs')
    await view(2)
    const original = await versions()
    assert.deepEqual(original.map(row => row.style), [second, first])
    assert.deepEqual(await status(), { branch: 'main', head, imported: 1, linked: 0 })

    await page.setViewportSize({ width: 860, height: 560 })
    await action('Git history').click()
    await click('Scan Git history')
    await expect(dialog).toContainText('No new designs to import')
    await expect(action('Refresh import')).toHaveCount(0)

    // Changing only the working file invalidates a review even with the same HEAD.
    app.save(file, source('p-5'))
    await click('Scan Git history')
    await expect(action('Refresh import')).toBeEnabled()
    app.save(file, source(third))
    await click('Refresh import')
    await expect(dialog.getByRole('alert')).toBeVisible()
    await shot('StaleReview')
    assert.deepEqual(await versions(), original)
    await click('Scan Git history')
    await click('Refresh import')
    await view(3)
    assert.equal((await status()).linked, 1)

    // The next commit overlaps a live version, while the index and disk disagree.
    const updated = commit(third)
    app.save(file, source('p-10'))
    git('add', file)
    const index = () => readFileSync(join(app.root, '.git/index'))
    const staged = index()
    app.save(file, source(current))
    await action('Start preview').click()
    await expect.poll(() => opens, { timeout: 20000 }).toEqual([id])
    const preview = await page.context().browser().newPage({ reducedMotion: 'reduce' })
    await preview.goto((await send('state')).url)
    await preview.getByRole('button', { name: 'Inspect', exact: true }).click()
    await preview.getByRole('button', { name: 'Book', exact: true }).click()
    await expect(preview.getByRole('button', { name: 'Browse history · 4 versions' })).toBeVisible({ timeout: 15000 })
    await action('Git history').click()
    await click('Scan Git history')
    await expect(action('Stop and refresh')).toBeEnabled()
    await expect(dialog).toContainText('1 new design')
    await expect(dialog).toContainText(/stop[s]? the preview/i)
    await shot('LiveRefresh')
    assert.equal((await send('state')).active, id)
    await click('Stop and refresh')
    await view(4)
    await preview.close()
    assert.equal((await send('state')).active, undefined)
    assert.deepEqual(await status(), { branch: 'main', head: updated, imported: 1, linked: 2 })
    assert.deepEqual(index(), staged)
    assert.equal(app.read(file), source(current))

    // A descendant on another branch cannot be folded into the first import.
    git('switch', '-qc', 'alternative')
    git('commit', '-qm', 'Another direction')
    const other = git('rev-parse', 'HEAD')
    const before = await versions()
    await action('Git history').click()
    await click('Scan Git history')
    await expect(dialog).toContainText('Different Git history')
    await expect(action('Refresh import')).toHaveCount(0)
    await shot('BranchConflict')
    await click('Remove import')
    await expect(dialog).toContainText(/names.*pins.*thumbnails/i)
    await shot('ConfirmRemoval')
    await click('Keep import')
    assert.deepEqual(await versions(), before)
    await click('Remove import')
    await click('Remove designs')
    await expect(dialog).toContainText('Import removed')
    await view(3)
    assert.equal(await status(), null)
    const retained = await versions()
    assert.deepEqual(retained.map(row => row.style), [current, third, second])
    assert.deepEqual(retained.map(row => row.id), before.slice(0, 3).map(row => row.id))
    assert.ok(retained.every(row => !row.git))
    assert.equal(git('rev-parse', 'HEAD'), other)
    assert.equal(app.read(file), source(current))
    assert.equal(git('show', ':' + file), source('p-10'))
  })
