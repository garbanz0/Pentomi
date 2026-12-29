import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { expect } from '@playwright/test'
import { attachInterface, connectManager } from '../apps/mac/probe.mjs'
import { buildUI } from '../scripts/mac-ui.mjs'
import { harness } from './support/external.mjs'
import { fixture, gitAt } from './support/git.mjs'

test('Mac matches Git designs to a dirty React checkout without touching it or seeding the dial', { timeout: 60000 }, async t => {
  const { page, create, action } = await harness(t)
  const app = create()
  const file = 'src/components/Badge.tsx'
  const source = style =>
    `export function Badge() { return <button className="${style}" onClick={() => document.title = 'Still works'}>Reserve</button> }`
  app.save('package.json', JSON.stringify({ type: 'module', dependencies: { react: '19', vite: '8' } }))
  app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
    import { Badge } from './components/Badge'
    import './index.css'
    createRoot(document.getElementById('app')).render(<Badge/>)`)
  app.save('src/Skipped.test.tsx', 'export function Skipped() { return <div className="border"/> }')
  const config = `import { writeFileSync } from 'node:fs'
    writeFileSync('vite-started', 'yes')
    ` + app.read('vite.config.ts')
  app.save('vite.config.ts', config)

  const git = gitAt(app.root)
  const branch = 'feature/reservations'
  git('init', '-q', '-b', branch)
  // A → B → B → A. A label edit should collapse, but returning to A
  // should still count even when Git reuses the original blob.
  const latest = source('p-12 bg-black')
  const middle = source('p-4')
  for (const revision of [latest, middle.replace('Reserve', 'Book'), middle, latest]) {
    app.save(file, revision)
    git('add', 'src', 'package.json', 'vite.config.ts', 'index.html')
    git('commit', '-qm', 'Private design notes')
  }
  const head = git('rev-parse', 'HEAD')
  const staged = source('p-8')
  app.save(file, staged)
  git('add', file)
  const index = () => readFileSync(join(app.root, '.git/index'))
  const originalIndex = index()
  const current = source('p-10 bg-apricot')
  app.save(file, current)
  app.save('scratch.txt', 'Keep this untracked file')
  function unchanged(expected = current) {
    assert.equal(git('rev-parse', 'HEAD'), head)
    assert.equal(git('symbolic-ref', '--short', 'HEAD'), branch)
    assert.deepEqual(index(), originalIndex)
    assert.equal(git('show', ':' + file), staged)
    assert.equal(app.read(file), expected)
    assert.equal(app.read('scratch.txt'), 'Keep this untracked file')
    assert.equal(app.read('vite.config.ts'), config)
  }

  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-git-ui-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bundle = process.env.PENTOMI_TEST_BUNDLE
  const ui = bundle ? join(bundle, 'Contents/Resources/ui') : join(dir, 'ui')
  if (!bundle) await buildUI(ui)
  const { send } = await connectManager(t, dir, bundle)
  const other = create()
  other.save('package.json', app.read('package.json'))
  other.save('src/main.tsx', source('p-6'))
  const plain = await send('add', null, other.root)
  const project = await send('add', null, app.root)
  const scans = []
  const opens = await attachInterface(page, async (...args) => {
    const result = await send(...args)
    if (args[0] === 'git-scan') scans.push(result)
    return result
  })
  const shot = async name => {
    if (process.env.PENTOMI_GIT_SHOTS) await page.screenshot({ path: join(process.env.PENTOMI_GIT_SHOTS, name + '.png') })
  }
  await page.setViewportSize({ width: 1100, height: 706 })
  await page.goto(pathToFileURL(join(ui, 'index.html')).href)
  await page.getByRole('main').getByRole('button', { name: project.name, exact: true }).click()
  const history = page.getByRole('region', { name: 'Git history' })
  const scan = action('Scan Git history')
  await expect(history).toContainText(branch)
  await expect(history).toContainText(head.slice(0, 8))
  await expect(scan).toBeEnabled()
  assert.equal(scans.length, 0)
  await shot('Ready')
  await scan.click()
  await expect(history).toContainText('3 recoverable designs across 1 component')
  await expect(history).toContainText('5 revisions across 2 TSX files')
  await expect(history).toContainText('4 commits scanned')
  await expect(history).not.toContainText('Partial scan')
  await expect(history).toContainText('No designs are imported')
  assert.equal(scans.length, 1)
  assert.equal(scans[0].head, head)
  assert.equal(scans[0].designs, 3)
  assert.equal(scans[0].components, 1)
  assert.equal(scans[0].exclusions.duplicate, 1)
  const { scope, ...summary } = scans[0]
  assert.deepEqual(scope.components, [{ name: 'Badge', designs: 3 }])
  assert.equal(scope.pending, 3)
  assert.doesNotMatch(JSON.stringify(summary), /Badge/)
  assert.doesNotMatch(JSON.stringify(scans[0]), /Private design notes|test@example|Still works|className|\.tsx|Reserve|Book|p-4|bg-black|bg-apricot/)
  await shot('Scanned')
  const skipped = history.getByText('What was skipped')
  await skipped.click()
  await expect(history.getByText(/Consecutive repeats/)).toBeVisible()
  await shot('Skipped')
  await skipped.click()
  await history.getByText('Recent changes').click()
  const changes = history.getByRole('listitem')
  await expect(changes).toHaveCount(4)
  await expect(changes.first()).toContainText(head.slice(0, 8))
  await expect(changes.last()).toContainText('2 TSX files')
  await expect(changes.last()).toBeInViewport({ ratio: 1 })
  await shot('Recent')
  await page.setViewportSize({ width: 860, height: 560 })
  await history.scrollIntoViewIfNeeded()
  await shot('Compact')
  await action('Check again').click()
  await expect(scan).toBeEnabled()
  await expect(history).not.toContainText('5 revisions')
  await expect(history).not.toContainText('3 recoverable designs')
  assert.equal(scans.length, 1)
  assert.equal(existsSync(join(dir, project.id, 'history.sqlite3')), false)
  assert.equal(existsSync(join(app.root, 'vite-started')), false)
  unchanged()

  // The scan is read-only. The recorder's baseline must still be the live
  // working file, including the unstaged change made before connecting.
  await action('Start preview').click()
  await expect.poll(() => opens, { timeout: 20000 }).toEqual([project.id])
  const { url } = await send('state')
  const preview = await page.context().browser().newPage({ reducedMotion: 'reduce' })
  await preview.goto(url)
  const button = name => preview.getByRole('button', { name, exact: true })
  const reserve = button('Reserve')
  const versions = n => expect(button(`Browse history · ${n} version${n === 1 ? '' : 's'}`)).toBeVisible({ timeout: 15000 })
  await expect(reserve).toHaveCSS('background-color', 'rgb(255, 169, 96)')
  await button('Inspect').click()
  await reserve.click()
  await versions(1)
  assert.equal(app.read('vite-started'), 'yes')
  app.save(file, latest)
  await versions(2)
  await expect(reserve).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  await preview.keyboard.press('ArrowLeft')
  await expect(reserve).toHaveCSS('background-color', 'rgb(255, 169, 96)')
  await button('Review restore').click()
  assert.equal(app.read(file), latest)
  await button('Confirm restore').click()
  await versions(3)
  unchanged()
  await button('Undo restore').click()
  await versions(4)
  assert.equal(app.read(file), latest)
  assert.deepEqual(index(), originalIndex)
  await preview.keyboard.press('Escape')
  await reserve.click()
  await expect(preview).toHaveTitle('Still works')
  await preview.close()
  await action('Stop').click()
  await expect(action('Start preview')).toBeEnabled()

  // The working file now matches HEAD. Only the adjacent A drops out.
  // Neither the staged style nor the four recorder versions should affect this scan.
  const recorded = page.getByText('4 versions', { exact: true })
  await expect(recorded).toBeVisible()
  await action('Setup').click()
  await scan.click()
  await expect(history).toContainText('2 recoverable designs across 1 component')
  await expect(history).toContainText('5 revisions across 2 TSX files')
  assert.equal(scans.length, 2)
  const { scope: rescanned, ...after } = scans[1]
  assert.deepEqual(after, { ...summary, designs: 2, exclusions: { ...summary.exclusions, duplicate: 2 } })
  assert.deepEqual(rescanned.components, [{ name: 'Badge', designs: 2 }])
  assert.equal(rescanned.pending, 2)
  await shot('CompactScanned')
  unchanged(latest)
  await action('History').click()
  await expect(recorded).toBeVisible()

  // Project switches and rechecks must not reuse another checkout's results.
  await action(plain.name).click()
  await expect(history).toContainText('No Git repository')
  await expect(scan).toHaveCount(0)
  await expect(action('Start preview')).toBeEnabled()
  await shot('None')
  const otherGit = gitAt(other.root)
  otherGit('init', '-q', '-b', 'main')
  await action('Check again').click()
  await expect(history).toContainText('No commits')
  await expect(scan).toHaveCount(0)
  await expect(action('Start preview')).toBeEnabled()
  await shot('Empty')

  // A single commit identical to the live file has no earlier design.
  otherGit('add', 'src/main.tsx')
  otherGit('commit', '-qm', 'Initial commit')
  await action('Check again').click()
  await scan.click()
  await expect(history).toContainText('No recoverable designs found')
  await expect(history).toContainText('1 revision across 1 TSX file')
  assert.equal(scans[2].components, 0)
  assert.equal(scans[2].exclusions.duplicate, 1)
  await shot('Unchanged')

  // A failure on rescan should clear the previous result and leave preview usable.
  otherGit('config', 'core.bare', 'true')
  await scan.click()
  await expect(history).toContainText('Could not read local Git history')
  await expect(history).not.toContainText('No recoverable designs found')
  await expect(action('Start preview')).toBeEnabled()
  await shot('Failed')
  await action('Check again').click()
  await expect(history).toContainText('Git history is unavailable')
  await expect(scan).toHaveCount(0)
  await expect(action('Start preview')).toBeEnabled()
  assert.equal(scans.length, 3)
})

test('a replacement scan cancels the previous read while the supervisor still serves state requests', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-scan-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { send } = await connectManager(t, dir, process.env.PENTOMI_TEST_BUNDLE)
  const { root, setup: git } = fixture(t)
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { react: '19', vite: '8' } }))
  git('init', '-q', '-b', 'main')
  git('commit', '--allow-empty', '-qm', 'Initial')
  const { id } = await send('add', null, root)
  const [, state, result] = await Promise.all([
    assert.rejects(send('git-scan', id), /Git scan cancelled/),
    send('state'),
    send('git-scan', id),
  ])
  assert.equal(state.projects[1].id, id)
  assert.equal(result.commits, 1)
  assert.equal(result.revisions, 0)
})
