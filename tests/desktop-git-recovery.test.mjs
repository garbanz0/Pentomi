import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { connectManager } from '../apps/mac/probe.mjs'
import { harness } from './support/external.mjs'
import { fixture, gitAt } from './support/git.mjs'

// Identify only the direct child of this disposable project's supervisor.
function interruptWriter(supervisor) {
  assert.ok(Number.isInteger(supervisor) && supervisor > 1)
  const children = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8' })
    .trim().split('\n').map(line => line.trim().split(/\s+/))
    .filter(([, parent, ...command]) => Number(parent) === supervisor && basename(command.join(' ')) === 'pentomi-engine')
  assert.equal(children.length, 1)
  process.kill(Number(children[0][0]), 'SIGKILL')
}

function database(path, run, readOnly = false) {
  const db = new DatabaseSync(path, { readOnly })
  try { return run(db) }
  finally { db.close() }
}

test('Mac recovers a killed Git writer and rejects a concurrent editor save before a safe retry',
  { timeout: 90000 }, async t => {
    const { create, page, action, versions } = await harness(t)
    const app = create()
    const file = 'src/Book.tsx'
    const target = { file, key: 'Book' }
    const source = n => `export const Book = () => <button className="p-${n}">Reserve</button>`
    const git = gitAt(app.root)
    git('init', '-q', '-b', 'main')
    app.save('package.json', JSON.stringify({ type: 'module', dependencies: { react: '19', vite: '8' } }))
    app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
      import { Book } from './Book'
      import './index.css'
      createRoot(document.getElementById('app')).render(<Book/>)`)
    app.save(file, source(2))
    git('add', 'src')
    git('commit', '-qm', 'Compact')
    app.save(file, source(4))

    const { root } = fixture(t)
    const connect = () => connectManager(t, root, process.env.PENTOMI_TEST_BUNDLE)
    const manager = await connect()
    let { send } = manager
    const { id } = await send('add', null, app.root)
    const path = join(root, id, 'history.sqlite3')
    const scan = () => send('git-scan', id)
    const apply = head => send('git-import', id, { head })
    const history = () => send('versions', id, target)
    const gallery = op => send('gallery', id, { ...target, op })
    const initial = await apply((await scan()).head)
    const before = await history()
    assert.deepEqual(before.map(v => v.style), ['p-4', 'p-2'])
    const pin = await gallery({ type: 'edit', id: before[0].id, name: 'Roomy', pinned: true })
    git('add', file)
    git('commit', '-qm', 'Roomy')
    app.save(file, source(5))
    git('add', file)
    const index = () => readFileSync(join(app.root, '.git/index'))
    const staged = index()
    app.save(file, source(6))
    const { head } = await scan()

    // Force real dirty pages out of SQLite's cache, then hold the writer
    // inside its transaction long enough to interrupt it without a timer race.
    database(path, db => db.exec(`
      CREATE TABLE spill(data BLOB);
      CREATE TRIGGER interrupt AFTER INSERT ON git_links BEGIN
        INSERT INTO spill VALUES(zeroblob(4194304));
        SELECT SUM(x) FROM (WITH RECURSIVE delay(x) AS (
          VALUES(1) UNION ALL SELECT x+1 FROM delay WHERE x<50000000
        ) SELECT x FROM delay);
      END;`))
    const size = statSync(path).size
    const interrupted = assert.rejects(apply(head), /Could not save Git designs/)
    await expect.poll(() => statSync(path).size, { timeout: 15000, intervals: [25] }).toBeGreaterThan(size)
    interruptWriter(manager.pid)
    await interrupted
    await manager.close()
    assert.throws(() => database(path, db => db.prepare('PRAGMA schema_version').get(), true), { errcode: 776 })

    // Refuse a linked journal. After restoring the original, the first read
    // must recover the previous commit without running the project's code.
    send = (await connect()).send
    const journal = path + '-journal'
    renameSync(journal, journal + '.original')
    symlinkSync(journal + '.original', journal)
    await assert.rejects(send('git-status', id), /Could not read the local Git import/)
    unlinkSync(journal)
    renameSync(journal + '.original', journal)
    assert.deepEqual(await send('git-status', id), initial)
    assert.equal(existsSync(journal), false)
    assert.deepEqual(await history(), before)
    assert.deepEqual(await gallery({ type: 'list' }), pin)
    assert.equal(app.read(file), source(6))
    database(path, db => {
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM spill').get().n, 0)
      db.exec('DROP TRIGGER interrupt; DROP TABLE spill')
    })
    await assert.rejects(apply(head), /scan again/)

    // An editor save after the Mac verified its review but before the engine
    // acquires the write lock must leave the prior library untouched.
    assert.equal((await scan()).scope.pending, 1)
    const lock = new DatabaseSync(path)
    lock.exec('BEGIN IMMEDIATE')
    const stale = assert.rejects(apply(head), /Could not save Git designs/)
    try {
      await expect.poll(() => send('git-progress', id), { timeout: 15000, intervals: [25] }).toBe('saving')
      app.save(file, source(8))
    } finally { lock.close() }
    await stale
    assert.deepEqual(await history(), before)
    assert.deepEqual(await send('git-status', id), initial)
    assert.equal((await scan()).scope.pending, 1)
    const refreshed = { head, branch: 'main', imported: 1, linked: 1 }
    assert.deepEqual(await apply(head), refreshed)
    assert.equal((await scan()).scope.pending, 0)
    const saved = await history()
    assert.deepEqual(saved.map(v => v.style), ['p-8', 'p-4', 'p-2'])
    assert.deepEqual(saved.slice(1).map(v => v.id), before.map(v => v.id))
    assert.deepEqual(await apply(head), refreshed)
    assert.deepEqual(await history(), saved)
    assert.deepEqual(await gallery({ type: 'list' }), pin)

    // Confirm the running preview uses the final editor save and retires
    // its open restore review when another save arrives.
    await page.goto((await send('start', id)).url)
    await action('Inspect').click()
    await action('Reserve').click()
    await versions('3 versions', 15000)
    await page.keyboard.press('ArrowLeft')
    await action('Review restore').click()
    const review = page.getByRole('region', { name: 'Restore preview' })
    await expect(review).toContainText('Roomy')
    app.save(file, source(10))
    await versions('4 versions')
    await expect(review).toBeHidden()
    await expect(action('Reserve')).toHaveClass('p-10')
    await page.goto('about:blank')
    await send('stop', id)
    assert.equal(app.read(file), source(10))
    assert.equal(git('rev-parse', 'HEAD'), head)
    assert.deepEqual(index(), staged)
  })
