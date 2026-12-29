import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { connectManager } from '../apps/mac/probe.mjs'
import { fixture, gitAt, repo } from './support/git.mjs'

async function project(t) {
  const app = repo(t)
  app.save('package.json', JSON.stringify({ dependencies: { react:'19', vite:'8' } }))
  const { root } = fixture(t)
  const { send } = await connectManager(t, root, process.env.PENTOMI_TEST_BUNDLE)
  const { id } = await send('add', null, app.root)
  return { app, send, id, db: join(root, id, 'history.sqlite3') }
}

test('repeated blobs respect the revision, comparison and expanded import limits without a partial library',
  { timeout: 60000 }, async t => {
    const { app, send, id, db } = await project(t)
    // Two small blobs, 401 commits, 10 files, 26 components per file.
    // Even when the unique source fits easily, the repeated class strings
    // would expand to more than 96 MiB on the writer pipe.
    const source = style => Array.from({ length: 26 }, (_, n) =>
      `export const Item${n} = () => <div className="${style}"/>`).join('\n')
    const files = Array.from({ length:10 }, (_, n) => 'src/Group' + n + '.tsx')
    for (const file of files) app.save(file, source('current'))
    const stream = []
    for (const mark of [1, 2]) {
      const blob = source(String(mark).repeat(1024))
      stream.push(`blob\nmark :${mark}\ndata ${Buffer.byteLength(blob)}\n${blob}\n`)
    }
    for (let i = 0; i < 401; i++) {
      stream.push('commit refs/heads/main\ncommitter Test <test@example.invalid> 1700000000 +0000\ndata 1\nx\n')
      for (const file of files) stream.push(`M 100644 :${1 + i % 2} ${file}\n`)
      stream.push('\n')
    }
    gitAt(app.root, stream.join(''))('fast-import', '--quiet')
    const result = await send('git-scan', id)
    assert.equal(result.commits, 401)
    assert.equal(result.revisions, 4000)
    assert.equal(result.limited, true)
    assert.equal(result.designs, Math.floor(100000 / 26) * 26)
    assert.equal(result.scope.components.length, 50)
    assert.ok(Buffer.byteLength(JSON.stringify(result)) < 8192)
    await assert.rejects(send('git-import', id, { head: result.head }), /too large to import/)
    assert.equal(existsSync(db), false)
    assert.deepEqual(await send('library', id), [])
    assert.equal(app.setup('rev-parse', 'HEAD'), result.head)
  })

test('unique committed source stops at 32 MiB and reports a partial result', async t => {
  const { app, send, id, db } = await project(t)
  // Exactly one MiB each, different object IDs. The live files stay small.
  const paths = Array.from({ length: 33 }, (_, n) => 'src/Box' + n + '.tsx')
  for (const file of paths) {
    const source = `export const Box = () => <div className="p-2"/> // ${file}`
    app.save(file, source.padEnd(1024 * 1024, ' '))
  }
  app.commit()
  for (const file of paths) app.save(file, 'export const Box = () => <div className="p-4"/>')
  const result = await send('git-scan', id)
  assert.equal(result.limited, true)
  assert.equal(result.skipped, 1)
  assert.equal(result.revisions, 32)
  assert.equal(result.designs, 32)
  assert.equal(existsSync(db), false)
})
