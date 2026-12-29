import assert from 'node:assert/strict'
import { existsSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { readRevisions, scanHistory } from '../apps/mac/git-history.mjs'
import { gitAt, repo } from './support/git.mjs'

test('a nested scan reads only matching regular TSX paths and keeps raw Git contents local', async t => {
  const { root, setup, save, commit } = repo(t)
  const app = 'apps/Player [v2]'
  const file = 'src/Green button 💚.tsx'
  const first = 'import {writeFileSync} from "node:fs"\nwriteFileSync("ran", "yes")\n// 💚\r\n'
  const path = app + '/' + file
  save(path, first)
  for (const other of ['src/Other.tsx', 'apps/other/src/App.tsx', app + '/outside.tsx',
    ...['Temp.tsx', 'test/Page.tsx', 'Page.test.tsx', 'Page.stories.tsx', 'Removed.tsx',
      'generated/Icon.tsx', 'Page\nSection.tsx', 'Card.jsx'].map(f => app + '/src/' + f)]) {
    save(other, 'Excluded')
  }
  const link = join(root, app, 'src/Link.tsx')
  symlinkSync('Green button 💚.tsx', link)
  const base = commit()
  rmSync(link)
  rmSync(join(root, app, 'src/Removed.tsx'))
  rmSync(join(root, app, 'src/Temp.tsx'))
  symlinkSync('Green button 💚.tsx', join(root, app, 'src/Temp.tsx'))
  save(path, 'Last design')
  const head = commit()
  save(app + '/src/Link.tsx', 'Local only')
  save(path, 'Uncommitted')
  const project = join(root, app)
  setup('config', 'diff.external', 'touch ran')
  setup('config', 'diff.trap.textconv', 'touch ran')
  save(app + '/.gitattributes', '*.tsx diff=trap')
  const { entries } = await readRevisions(project)
  assert.deepEqual(entries.map(row => [row.hash, row.file, row.source]), [[head, file, 'Last design'], [base, file, first]])
  assert.equal(existsSync(join(project, 'ran')) || existsSync(join(root, 'ran')), false)
  const result = await scanHistory(project)
  assert.equal(result.revisions, 2)
  assert.equal(result.files, 1)
  assert.deepEqual(result.recent.map(c => c.hash), [head, base])
  assert.equal(result.recent[0].date, Number(setup('show', '-s', '--format=%ct', head)) * 1000)
  assert.doesNotMatch(JSON.stringify(result), /Green|Sensitive|example|Last design|writeFileSync|Uncommitted/)
})

test('the first-parent walk includes merge results once, skips mode changes and preserves returns to an older blob', async t => {
  const { root, setup, save, commit } = repo(t)
  const file = 'src/Button.tsx'
  save(file, 'A')
  const base = commit()
  setup('switch', '-qc', 'side')
  save(file, 'B')
  commit()
  save(file, 'C')
  commit()
  setup('switch', '-q', 'main')
  save('README.md', 'Unrelated')
  commit()
  setup('merge', '--no-ff', '-qm', 'Merge styles', 'side')
  const merge = setup('rev-parse', 'HEAD')
  save(file, 'A')
  const back = commit()
  setup('update-index', '--chmod=+x', file)
  setup('commit', '-qm', 'Mode only')
  const { commits, entries, limited } = await readRevisions(root)
  assert.equal(commits, 5)
  assert.equal(limited, false)
  assert.deepEqual(entries.map(row => [row.hash, row.source]), [[back, 'A'], [merge, 'C'], [base, 'A']])
})

test('large, binary, malformed and LFS objects are counted as skips without losing valid text', async t => {
  const { root, save, commit } = repo(t)
  save('src/Large.tsx', Buffer.alloc(1024 * 1024 + 1, 65))
  save('src/Binary.tsx', 'abc\0def')
  save('src/Invalid.tsx', Buffer.from([0xc3, 0x28]))
  save('src/Pointer.tsx', 'version https://git-lfs.github.com/spec/v1\noid sha256:abc')
  save('src/Valid.tsx', 'export const Button = () => <button/>')
  commit()
  const report = await scanHistory(root)
  assert.equal(report.revisions, 1)
  assert.equal(report.files, 1)
  assert.equal(report.skipped, 4)
  assert.equal(report.limited, false)
  await assert.rejects(scanHistory(root, AbortSignal.abort()))
})

test('windowed scans never misreport an unchanged file as a new revision at the cutoff', async t => {
  const { root, setup, save, commit } = repo(t)
  save('src/App.tsx', 'Original')
  const base = commit()
  const empty = 'commit refs/heads/long\ncommitter Test <test@example.invalid> 1700000000 +0000\ndata 1\nx\n'
  gitAt(root, empty + 'from ' + base + '\n\n' + (empty + '\n').repeat(499))('fast-import', '--quiet')
  setup('switch', '-q', 'long')
  const report = await scanHistory(root)
  assert.equal(report.limited, true)
  assert.equal(report.commits, 500)
  assert.equal(report.revisions, 0)
  assert.deepEqual(report.recent, [])
})
