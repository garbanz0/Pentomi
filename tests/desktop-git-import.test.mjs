import assert from 'node:assert/strict'
import { cpSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { connectManager } from '../apps/mac/probe.mjs'
import { harness } from './support/external.mjs'
import { fixture, gitAt, repo } from './support/git.mjs'

test('Mac imports Git designs once, refreshes a dirty React project and keeps live saves and undo on removal',
  { timeout: 90000 }, async t => {
    const { page, create, action, versions } = await harness(t)
    const app = create()
    const file = 'src/Listen.tsx'
    const target = { file, key: 'Listen' }
    const source = (style, handler = 'Current') =>
      `export function Listen() { return <button className="${style}" onClick={() => document.title = '${handler}'}>Listen</button> }`
    app.save('package.json', JSON.stringify({ type: 'module', dependencies: { react: '19', vite: '8' } }))
    app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
      import { Listen } from './Listen'
      import './index.css'
      createRoot(document.getElementById('app')).render(<Listen/>)`)

    const git = gitAt(app.root)
    git('init', '-q', '-b', 'main')
    const commit = subject => {
      git('add', 'src')
      git('commit', '-qm', subject)
      return git('rev-parse', 'HEAD')
    }
    const original = 'p-2 bg-apricot'
    const shared = 'p-4 bg-white'
    const next = 'p-6 bg-black'
    const latest = 'p-8 bg-white'
    const subject = 'Try <button> & 🎧'
    app.save(file, source(original, 'Retired'))
    const first = commit(subject)
    app.save(file, source(shared))
    const head = commit('White')

    const { root: data } = fixture(t)
    const connect = () => connectManager(t, data, process.env.PENTOMI_TEST_BUNDLE)
    const manager = await connect()
    const { id } = await manager.send('add', null, app.root)
    let send = manager.send
    const history = () => send('versions', id, target)
    const inspect = async count => {
      await page.goto((await send('start', id)).url)
      await action('Inspect').click()
      await action('Listen').click()
      await versions(count, 30000)
    }
    const stop = async () => {
      await page.goto('about:blank')
      await send('stop', id)
    }
    const scan = async expected => {
      const result = await send('git-scan', id)
      assert.equal(result.head, expected)
      return { head: result.head }
    }

    // Record the second commit and a newer edit before Pentomi knows any Git history.
    await inspect('1 version')
    await action('Browse history · 1 version').click()
    await action('Save thumbnails').click()
    await action('Enable capture').click()
    await expect(page.getByRole('img', { name: 'Live capture' })).toBeVisible()
    await action('Close history').click()
    app.save(file, source(next))
    await versions('2 versions')
    await stop()
    const live = await history()
    const saved = live[1].id
    const gallery = op => send('gallery', id, { ...target, op })
    const pinned = () => gallery({ type: 'get', ids: [saved] })
    await gallery({ type: 'edit', id: saved, name: 'Studio', pinned: true })
    const art = await pinned()
    assert.equal(art[0].name, 'Studio')
    assert.equal(art[0].pinned, true)
    assert.match(art[0].image, /^data:image\/webp;base64,/)

    const review = await scan(head)
    assert.equal(await send('git-status', id), null)
    assert.deepEqual(await history(), live)
    const initial = await send('git-import', id, review)
    assert.deepEqual(initial, { head, branch: 'main', imported: 1, linked: 1 })
    const imported = await history()
    assert.deepEqual(imported.map(row => row.style), [next, shared, original])
    assert.deepEqual(imported.slice(0, 2).map(row => row.id), live.map(row => row.id))
    assert.equal(imported[1].git.hash, head)
    assert.deepEqual(imported[2].git, {
      hash: first, date: Number(git('show', '-s', '--format=%ct', first)) * 1000, author: 'Test', subject,
    })
    assert.deepEqual(await pinned(), art)
    await manager.close()
    send = (await connect()).send
    assert.deepEqual(await send('git-status', id), initial)
    await send('git-import', id, await scan(head))
    assert.deepEqual(await history(), imported)

    // A commit now overlaps the second live save. Refresh while a third
    // design is staged and an entirely different design is on disk.
    const updated = commit('Black')
    const staged = source('p-3 bg-green-500')
    app.save(file, staged)
    git('add', file)
    const current = source(latest, 'New handler')
    app.save(file, current)
    const index = () => readFileSync(join(app.root, '.git/index'))
    const untouched = index()
    assert.deepEqual(await send('git-import', id, await scan(updated)),
      { head: updated, branch: 'main', imported: 1, linked: 2 })
    const refreshed = await history()
    assert.deepEqual(refreshed.map(row => row.style), [latest, next, shared, original])
    assert.deepEqual(refreshed.slice(1).map(row => row.id), imported.map(row => row.id))
    assert.deepEqual(refreshed.slice(1).map(row => row.git.hash), [updated, head, first])
    assert.equal((await send('library', id))[0].latest, refreshed[0].id)
    assert.deepEqual(await pinned(), art)
    await assert.rejects(send('git-remove', id, { head }))
    assert.deepEqual(await history(), refreshed)
    assert.equal(app.read(file), current)
    assert.equal(git('show', ':' + file), staged)
    assert.deepEqual(index(), untouched)

    // Restore the oldest imported style through the guarded live writer.
    await inspect('4 versions')
    await assert.rejects(send('git-remove', id, { head: updated }))
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft')
    await expect(action('Listen')).toHaveCSS('background-color', 'rgb(255, 169, 96)')
    await action('Review restore').click()
    assert.equal(app.read(file), current)
    await action('Confirm restore').click()
    await versions('5 versions')
    const restored = source(original, 'New handler')
    assert.equal(app.read(file), restored)
    await stop()

    // Removing Git must keep the live restore, the original gallery and the recovery copy.
    await send('git-remove', id, { head: updated })
    assert.equal(await send('git-status', id), null)
    const retained = await history()
    assert.deepEqual(retained.map(row => row.style), [original, latest, next, shared])
    assert.deepEqual(retained.slice(2), live)
    assert.ok(retained.every(row => !row.git))
    assert.deepEqual(await pinned(), art)
    assert.equal(app.read(file), restored)
    await inspect('4 versions')
    await action('Undo restore').click()
    await versions('5 versions')
    assert.equal(app.read(file), current)
    await page.keyboard.press('Escape')
    await action('Listen').click()
    await expect(page).toHaveTitle('New handler')
    await stop()
    assert.equal(git('rev-parse', 'HEAD'), updated)
    assert.deepEqual(index(), untouched)
  })

test('a fresh import is bound to the reviewed project and working file even at identical HEADs', async t => {
  const app = repo(t)
  const file = 'src/Banner.tsx'
  const source = style => `export const Banner = () => <section className="${style}"/>`
  app.save('package.json', JSON.stringify({ dependencies: { react: '19', vite: '8' } }))
  app.save(file, source('p-2'))
  const head = app.commit()
  app.save(file, source('p-4'))
  const { root: copy } = fixture(t)
  cpSync(app.root, copy, { recursive: true })
  const { root: data } = fixture(t)
  const { send } = await connectManager(t, data, process.env.PENTOMI_TEST_BUNDLE)
  const { id } = await send('add', null, app.root)
  const other = await send('add', null, copy)
  const db = key => join(data, key, 'history.sqlite3')
  const review = { head }
  assert.equal((await send('git-scan', id)).designs, 1)
  await assert.rejects(send('git-import', other.id, review))
  await send('git-scan', id)
  app.save(file, source('p-6'))
  await assert.rejects(send('git-import', id, review))
  assert.equal(existsSync(db(id)), false)
  assert.equal(existsSync(db(other.id)), false)

  await send('git-scan', id)
  await send('git-import', id, review)
  const rows = await send('versions', id, { file, key: 'Banner' })
  assert.deepEqual(rows.map(row => row.style), ['p-6', 'p-2'])
  assert.equal(rows[0].git, undefined)
  assert.equal(rows[1].git.hash, head)
  assert.equal((await send('state')).active, undefined)
  assert.equal(await send('git-status', other.id), null)
  assert.equal(existsSync(db(other.id)), false)

  // Identical commits on a different branch must not silently mix histories.
  app.setup('switch', '-qc', 'another-branch')
  assert.equal((await send('git-scan', id)).head, head)
  await assert.rejects(send('git-import', id, review))
  assert.equal((await send('git-status', id)).branch, 'main')
  assert.deepEqual(await send('versions', id, { file, key: 'Banner' }), rows)
})
