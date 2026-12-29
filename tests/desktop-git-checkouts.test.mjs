import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { expect } from '@playwright/test'
import { connectManager } from '../apps/mac/probe.mjs'
import { harness } from './support/external.mjs'
import { fixture, repo } from './support/git.mjs'

const file = 'src/Badge.tsx'
const target = { file, key: 'Badge' }
const source = style => `export const Badge = () => <button className="${style}">Reserve</button>`
const dependencies = JSON.stringify({ type: 'module', dependencies: { react: '19', vite: '8' } })

async function supervisor(t) {
  const { send } = await connectManager(t, fixture(t).root, process.env.PENTOMI_TEST_BUNDLE)
  return send
}

test('a detached linked worktree rewinds a nested React app along the first parent and keeps both indexes intact',
  { timeout: 60000 }, async t => {
    const { create, page, action, versions } = await harness(t)
    const app = create()
    const main = repo(t)
    const nested = 'apps/Studio [v2]'
    const path = join(nested, file)
    for (const name of ['index.html', 'src/index.css', 'vite.config.ts']) main.save(join(nested, name), app.read(name))
    main.save(join(nested, 'package.json'), dependencies)
    main.save(join(nested, 'src/main.tsx'), `import { createRoot } from 'react-dom/client'
      import { Badge } from './Badge'
      import './index.css'
      createRoot(document.getElementById('app')).render(<Badge/>)`)
    main.save(path, source('p-2'))
    main.save(join('apps/Other', file), source('p-16'))
    const base = main.commit()
    main.setup('switch', '-qc', 'feature')
    main.save(path, source('p-3'))
    main.commit()
    main.save(path, source('p-4'))
    main.commit()
    main.setup('switch', '-q', 'main')
    main.save(join('apps/Other', file), source('p-20'))
    main.commit()
    main.setup('merge', '--no-ff', '-qm', 'Merge styles', 'feature')
    const merge = main.setup('rev-parse', 'HEAD')
    main.save(path, source('p-6'))
    const tip = main.commit()

    // The linked checkout shares objects with main but has a separate
    // detached HEAD and index. Populate both using only disposable fixtures.
    const linked = fixture(t)
    const metadata = join(main.root, '.git/worktrees/linked')
    mkdirSync(metadata, { recursive: true })
    writeFileSync(join(metadata, 'HEAD'), merge + '\n')
    writeFileSync(join(metadata, 'commondir'), '../..\n')
    writeFileSync(join(metadata, 'gitdir'), join(linked.root, '.git') + '\n')
    writeFileSync(join(linked.root, '.git'), 'gitdir: ' + metadata + '\n')
    linked.setup('read-tree', '-m', '-u', 'HEAD')
    assert.ok(main.setup('worktree', 'list', '--porcelain').includes('HEAD ' + merge + '\ndetached'))
    renameSync(join(app.root, 'node_modules'), join(linked.root, 'node_modules'))
    writeFileSync(join(linked.root, path), source('p-8'))
    linked.setup('add', path)
    writeFileSync(join(linked.root, path), source('p-10'))
    const index = readFileSync(join(metadata, 'index'))
    const otherIndex = readFileSync(join(main.root, '.git/index'))

    const send = await supervisor(t)
    const { id } = await send('add', null, join(linked.root, nested))
    const review = await send('git-scan', id)
    assert.equal(review.branch, null)
    assert.equal(review.head, merge)
    assert.equal(review.commits, 3)
    assert.deepEqual(review.recent.map(c => c.hash), [merge, base])
    assert.deepEqual(review.scope.components, [{ name: 'Badge', designs: 2 }])
    assert.deepEqual(await send('git-import', id, { head: merge }), { head: merge, branch: null, imported: 2, linked: 0 })
    const rows = await send('versions', id, target)
    assert.deepEqual(rows.map(row => [row.style, row.git?.hash]), [['p-10', undefined], ['p-4', merge], ['p-2', base]])
    const other = await send('add', null, join(main.root, nested))
    assert.equal(await send('git-status', other.id), null)
    assert.deepEqual(await send('library', other.id), [])

    await page.goto((await send('start', id)).url)
    const button = action('Reserve')
    await action('Inspect').click()
    await button.click()
    await versions('3 versions', 15000)
    await page.keyboard.press('ArrowLeft')
    await expect(button).toHaveClass('p-4')
    await action('Review restore').click()
    await expect(page.getByRole('region', { name: 'Restore preview' })).toContainText('Merge styles')
    await action('Confirm restore').click()
    await versions('4 versions')
    assert.equal(readFileSync(join(linked.root, path), 'utf8'), source('p-4'))
    await action('Undo restore').click()
    await versions('5 versions')
    await page.goto('about:blank')
    await send('stop', id)
    assert.equal(readFileSync(join(linked.root, path), 'utf8'), source('p-10'))
    assert.equal(readFileSync(join(metadata, 'HEAD'), 'utf8'), merge + '\n')
    assert.deepEqual(readFileSync(join(metadata, 'index')), index)
    assert.equal(linked.setup('show', ':' + path), source('p-8'))
    assert.equal(readFileSync(join(main.root, path), 'utf8'), source('p-6'))
    assert.deepEqual(readFileSync(join(main.root, '.git/index')), otherIndex)
    assert.equal(main.setup('rev-parse', 'HEAD'), tip)
  })

test('a shallow clone keeps imported designs once when its boundary moves across a label-only commit', async t => {
  const remote = repo(t)
  const icon = { file: 'src/Icon.tsx', key: 'Icon' }
  const iconSource = style => `export const Icon = () => <i className="${style}"/>`
  remote.save('package.json', dependencies)
  for (const style of ['p-1', 'p-2']) {
    remote.save(file, source(style))
    remote.save(icon.file, iconSource(style))
    remote.commit()
  }
  remote.save(file, source('p-2').replace('Reserve', 'Book'))
  remote.save(icon.file, iconSource('p-3'))
  const head = remote.commit()
  const clone = fixture(t)
  clone.setup('clone', '-q', '--depth=2', pathToFileURL(remote.root).href, '.')
  const boundary = readFileSync(join(clone.root, '.git/shallow'))
  writeFileSync(join(clone.root, file), source('p-4'))
  const send = await supervisor(t)
  const { id } = await send('add', null, clone.root)
  const versions = selection => send('versions', id, selection)
  const review = await send('git-scan', id)
  assert.equal(review.shallow, true)
  assert.equal(review.commits, 2)
  assert.equal(review.scope.pending, 2)
  const initial = await send('git-import', id, { head })
  const saved = await versions(target)
  assert.deepEqual(saved.map(row => row.style), ['p-4', 'p-2'])
  assert.equal(saved[1].git.hash, clone.setup('rev-parse', 'HEAD~1'))
  assert.deepEqual(readFileSync(join(clone.root, '.git/shallow')), boundary)

  // Only the fixture changes depth. The checkout is now missing the
  // original p-2 commit, so the scan first encounters p-2 at HEAD.
  clone.setup('fetch', '-q', '--depth=1', 'origin', 'main')
  const shorter = await send('git-scan', id)
  assert.equal(shorter.commits, 1)
  assert.equal(shorter.designs, 1)
  assert.equal(shorter.scope.pending, 0)
  assert.deepEqual(await send('git-import', id, { head }), initial)
  assert.deepEqual(await versions(target), saved)

  // A separate component's p-3 was current during the first import. Its
  // link to that very same HEAD is genuinely new and must still be offered.
  writeFileSync(join(clone.root, icon.file), iconSource('p-4'))
  assert.equal((await send('git-scan', id)).scope.pending, 1)
  assert.deepEqual(await send('git-import', id, { head }), { head, branch: 'main', imported: 2, linked: 1 })
  assert.deepEqual(await versions(target), saved)
  assert.deepEqual((await versions(icon)).map(row => row.style), ['p-4', 'p-3', 'p-2'])
  assert.equal(clone.setup('rev-list', '--count', 'HEAD'), '1')
})

test('a missing blob interrupts only its file, and losing it after review requires a new scan', async t => {
  const app = repo(t)
  app.save('package.json', dependencies)
  app.save('src/Avatar.tsx', 'export const Avatar = () => <div className="rounded"/>')
  for (const value of ['p-1', 'p-2', 'p-3']) {
    app.save(file, source(value))
    app.commit()
  }
  app.save(file, source('p-4'))
  app.save('src/Avatar.tsx', 'export const Avatar = () => <div className="rounded-full"/>')
  const send = await supervisor(t)
  const { id } = await send('add', null, app.root)
  const { head, designs } = await send('git-scan', id)
  assert.equal(designs, 4)
  const blob = app.setup('rev-parse', 'HEAD~1:' + file)
  const path = join(app.root, '.git/objects', blob.slice(0, 2), blob.slice(2))
  renameSync(path, join(app.root, 'unavailable'))
  await assert.rejects(send('git-import', id, { head }), /scan again/)
  assert.equal(await send('git-status', id), null)
  const partial = await send('git-scan', id)
  assert.equal(partial.skipped, 1)
  assert.equal(partial.exclusions.gaps, 1)
  assert.equal(partial.scope.pending, 2)
  await send('git-import', id, { head })
  assert.deepEqual((await send('versions', id, target)).map(row => row.style), ['p-4', 'p-3'])
  const avatar = await send('versions', id, { file: 'src/Avatar.tsx', key: 'Avatar' })
  assert.deepEqual(avatar.map(row => row.style), ['rounded-full', 'rounded'])
  assert.equal(existsSync(path), false)
})
