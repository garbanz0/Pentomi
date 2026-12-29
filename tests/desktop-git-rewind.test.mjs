import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { expect } from '@playwright/test'
import { attachInterface, connectManager } from '../apps/mac/probe.mjs'
import { buildUI } from '../scripts/mac-ui.mjs'
import { harness } from './support/external.mjs'
import { fixture, gitAt } from './support/git.mjs'

test('Git rewind shares named previews with Mac and restores only the reviewed style across two React instances',
  { timeout: 90000 }, async t => {
    const { page, create, action, versions } = await harness(t)
    const app = create()
    async function shot(view, name) {
      if (process.env.PENTOMI_GIT_SHOTS) await view.screenshot({ path: join(process.env.PENTOMI_GIT_SHOTS, name + '.png') })
    }
    const file = 'src/Reserve.tsx'
    const first = 'rounded-full bg-apricot px-6 py-3'
    const middle = 'rounded-xl bg-white px-6 py-3'
    const latest = 'rounded-md bg-black text-white px-6 py-3'
    const source = (style, label, handler) => `// Café sessions
export function Reserve({ slot }) {
  return <button className="${style}" onClick={() => document.title = '${handler} ' + slot}>
    ${label} {slot}
  </button>
}
`
    app.save('package.json', JSON.stringify({ type: 'module', dependencies: { react: '19', vite: '8' } }))
    app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
      import { Reserve } from './Reserve'
      import './index.css'
      createRoot(document.getElementById('app')).render(
        <main className="flex h-screen items-center justify-evenly">
          <Reserve slot="morning"/><Reserve slot="evening"/>
        </main>)`)
    const git = gitAt(app.root)
    git('init', '-q', '-b', 'main')
    const subject = 'Citrus <em data-note> & lime'
    const author = 'Zoë Nunes'
    app.save(file, source(first, 'Old label', 'Retired'))
    git('add', 'src')
    git('commit', '-qm', subject, '--author', author + ' <private@example.invalid>', '-m', 'Private body')
    const commit = git('rev-parse', 'HEAD')
    const hash = commit.slice(0, 8)
    const date = new Date(Number(git('show', '-s', '--format=%ct', 'HEAD')) * 1000)
    const year = String(date.getFullYear())
    const day = [year, String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
    app.save(file, source(middle, 'Reserve', 'Original'))
    git('add', file)
    git('commit', '-qm', 'Paper background')
    const head = git('rev-parse', 'HEAD')

    // The second commit is already a recorded save. Only the first needs
    // a new row. The working edit differs from both HEAD and the index.
    const { root } = fixture(t)
    const bundle = process.env.PENTOMI_TEST_BUNDLE
    const { send } = await connectManager(t, root, bundle)
    const { id, name } = await send('add', null, app.root)
    const start = async (label, count) => {
      await page.goto((await send('start', id)).url)
      await action('Inspect').click()
      await action(label).click()
      await versions(count, 15000)
    }
    await start('Reserve morning', '1 version')
    await page.goto('about:blank')
    await send('stop', id)
    const staged = source('p-6', 'On hold', 'Staged')
    app.save(file, staged)
    git('add', file)
    const index = () => readFileSync(join(app.root, '.git/index'))
    const originalIndex = index()
    const working = source(latest, 'Book', 'Current')
    app.save(file, working)
    await send('git-scan', id)
    assert.deepEqual(await send('git-import', id, { head }), { head, branch: 'main', imported: 1, linked: 1 })

    await start('Book morning', '3 versions')
    const lead = action('Book morning')
    const other = action('Book evening')
    const history = page.getByRole('dialog', { name: 'Version history' })
    const browse = action('Browse history · 3 versions')
    const original = history.getByRole('button', { name: /^Preview version 1,/ })
    const search = history.getByLabel('Search history')
    await browse.click()
    await expect(history.getByRole('button', { name: /^Preview version 2,/ })).toContainText('Saved + Git')
    for (const text of ['Git ' + hash, subject, author, year]) await expect(original).toContainText(text)
    await expect(history).not.toContainText(/private@example|Private body/)
    await expect(history.locator('[data-note]')).toHaveCount(0)
    for (const query of [hash, commit, 'zoë', 'CITRUS', day + ' #1']) {
      await search.fill(query)
      await expect(history.locator('.save')).toHaveCount(1)
      await expect(original).toBeVisible()
    }
    // Resizing while the pointer is over Compare must release the dial's
    // old position, even when the linked commit has the longest label.
    await search.fill('paper #2')
    await history.getByRole('button', { name: /^Preview version 2,/ }).click()
    const scrubber = page.getByRole('group', { name: 'Style history' })
    await expect(scrubber).toContainText('Saved + Git')
    const viewport = page.viewportSize()
    for (const width of [320, 457]) {
      await page.setViewportSize({ width, height: 568 })
      await action('Compare').hover()
      await expect.poll(async () => {
        const box = await scrubber.boundingBox()
        return box && box.x >= 4 && box.x + box.width <= width - 4
      }).toBe(true)
    }
    await page.setViewportSize(viewport)
    await browse.click()
    await search.fill(hash)
    await action('Pin version 1').click()
    await expect(action('Pin version 1')).toHaveAttribute('aria-pressed', 'true')
    await action('Clear search').click()
    await expect(history.locator('img')).toHaveCount(0)
    await action('Save thumbnails').click()
    await action('Enable capture').click()
    await expect(history.getByRole('img', { name: 'Live capture' })).toBeVisible()
    await original.click()
    await expect(lead).toHaveCSS('background-color', 'rgb(255, 169, 96)')
    await expect(other).toHaveClass(latest)
    await expect(page.getByRole('group', { name: 'Style history' })).toContainText(hash)
    await action('Compare').click()
    await expect(lead).toHaveClass(latest)
    await action('Compare').click()
    await expect(lead).toHaveClass(first)
    await browse.click()
    await expect(original.getByRole('img', { name: 'Recreated preview' })).toBeVisible()
    await shot(page, 'GitVersions')
    await action('Close history').click()

    const ui = bundle ? join(bundle, 'Contents/Resources/ui') : join(root, 'ui')
    if (!bundle) await buildUI(ui)
    const mac = await page.context().browser().newPage({ viewport: { width: 1100, height: 706 }, reducedMotion: 'reduce' })
    await attachInterface(mac, send)
    await mac.goto(pathToFileURL(join(ui, 'index.html')).href)
    await mac.getByRole('main').getByRole('button', { name, exact: true }).click()
    const button = name => mac.getByRole('button', { name, exact: true })
    const strip = mac.locator('.strip')
    await expect(strip).toContainText('Saved + Git')
    for (const query of [hash, commit, 'zoë', 'CITRUS', day + ' #1']) {
      await mac.getByLabel('Search versions').fill(query)
      await expect(strip.locator('.save')).toHaveCount(1)
      await expect(button('Compare version 1')).toBeVisible()
    }
    await button('Pinned only').click()
    await button('Compare version 1').click()
    const past = mac.locator('.past')
    for (const text of [subject, hash, author, year]) await expect(past).toContainText(text)
    await expect(mac.locator('[data-note]')).toHaveCount(0)
    await expect(past.locator('code')).toHaveText(first)
    await expect(mac.locator('.next code')).toHaveText(latest)
    await expect(mac.locator('.captions')).toContainText('Recreated')
    await expect(mac.locator('.captions')).toContainText('Live capture')
    await button('Split view').click()
    await expect(mac.getByRole('slider', { name: 'Comparison divider' })).toBeVisible()
    await button('Rename version 1').click()
    await mac.getByLabel('Version name').fill('Sunrise')
    await button('Save name').click()
    await expect(strip).toContainText('Sunrise')
    await shot(mac, 'GitComparison')

    await browse.click()
    await search.fill('Sunrise')
    await expect(original).toContainText(subject)
    await action('Thumbnails on').click()
    await action('Stop and clear').click()
    await expect(action('Save thumbnails')).toBeVisible()
    await expect(original.locator('img')).toHaveCount(0)
    await expect(action('Pin version 1')).toHaveAttribute('aria-pressed', 'true')
    await expect(mac.locator('.comparison img')).toHaveCount(0, { timeout: 7000 })
    await mac.close()
    await original.click()
    await action('Review restore').click()
    const review = page.getByRole('region', { name: 'Restore preview' })
    await expect(review).toContainText('2 matching instances')
    await expect(review).toContainText(file + ':3')
    await expect(review).toContainText(subject)
    await expect(review).toContainText(hash)
    await expect(review.locator('.change code')).toHaveText([latest, first])
    await expect(other).toHaveClass(latest)
    assert.equal(app.read(file), working)
    await shot(page, 'GitRestore')
    await action('Restore all 2').click()
    await versions('4 versions')
    assert.equal(app.read(file), working.replace(latest, first))
    await expect(lead).toHaveClass(first)
    await expect(other).toHaveClass(first)

    await page.reload()
    await action('Inspect').click()
    await other.click()
    await action('Undo all 2').click()
    await versions('5 versions')
    assert.equal(app.read(file), working)
    await expect(lead).toHaveClass(latest)
    await expect(other).toHaveClass(latest)
    await page.keyboard.press('Escape')
    await lead.click()
    await expect(page).toHaveTitle('Current morning')
    await page.goto('about:blank')
    await send('stop', id)
    assert.equal(git('rev-parse', 'HEAD'), head)
    assert.equal(git('show', ':' + file), staged.trimEnd())
    assert.deepEqual(index(), originalIndex)
  })
