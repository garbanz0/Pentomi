import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { eligible, sourceFiles, sourcePath } from '../../packages/vite-plugin/src/discovery.ts'

function project(t: TestContext, files: string[]) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-discovery-')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'app')
  for (const file of files) {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, 'export const Card = () => <article className="card" />')
  }
  return root
}

test('startup and watcher filtering agree on TSX sources under src', t => {
  const included = ['src/App.tsx', 'src/components/Card.tsx', 'src/pages/contest/index.tsx']
  const excluded = [
    'App.tsx', 'src-old/Card.tsx', 'lib/src/Card.tsx', 'src/Card.jsx', 'src/Card.ts',
    'src/Card.test.tsx', 'src/Card.spec.tsx', 'src/Card.stories.tsx', 'src/Card.story.tsx',
    'src/Card.generated.tsx', 'src/.Card.tsx', 'src/nested/.cache/Card.tsx',
    ...['test', 'tests', '__tests__', '__mocks__', 'stories', '__stories__', 'generated',
      'node_modules', 'dist', 'build', 'out', 'coverage', 'target'].map(dir => `src/ui/${dir}/Card.tsx`),
  ]
  const root = project(t, [...included, ...excluded])
  assert.deepEqual([...sourceFiles(root)].sort(), included)
  for (const file of included) assert.equal(eligible(file), true, file)
  for (const file of excluded) assert.equal(eligible(file), false, file)
})

test('startup skips linked files and directories, including a linked src', t => {
  const root = project(t, ['src/ui/Card.tsx', '../outside/Card.tsx'])
  const src = join(root, 'src')
  const outside = join(root, '../outside')
  symlinkSync(join(outside, 'Card.tsx'), join(src, 'Linked.tsx'))
  symlinkSync(outside, join(src, 'external'), 'dir')
  symlinkSync(join(src, 'ui'), join(src, 'alias'), 'dir')
  assert.deepEqual([...sourceFiles(root)], ['src/ui/Card.tsx'])
  assert.equal(sourcePath(root, 'src/ui/Card.tsx'), join(src, 'ui/Card.tsx'))
  for (const file of ['src/Linked.tsx', 'src/alias/Card.tsx', 'src/external/Card.tsx', '../outside/Card.tsx']) {
    assert.equal(sourcePath(root, file), undefined)
  }
  rmSync(src, { recursive: true })
  assert.deepEqual([...sourceFiles(root)], [])
  symlinkSync(outside, src, 'dir')
  assert.deepEqual([...sourceFiles(root)], [])
})

test('explicit targets replace automatic discovery and still require canonical project paths', t => {
  const root = project(t, ['src/App.tsx', 'src/ui/Card.tsx', 'lib/Card.tsx', '../Outside.tsx'])
  const unsafe = ['../Outside.tsx', 'src/../../Outside.tsx', join(root, '../Outside.tsx'),
    'C:/Outside.tsx', 'src/./App.tsx', 'src//App.tsx', 'src/App.tsx?raw', 'src/App.jsx']
  const targets = {
    ...Object.fromEntries(unsafe.map(file => [file, ['Card']])),
    'lib/Card.tsx': ['Card'],
    'src/App.tsx': [],
  }
  assert.deepEqual([...sourceFiles(root, {})], [])
  assert.deepEqual([...sourceFiles(root, targets)], ['lib/Card.tsx'])
  assert.equal(eligible('lib/Card.tsx', targets), true)
  assert.equal(eligible('src/App.tsx', targets), false)
  assert.equal(eligible('src/ui/Card.tsx', targets), false)
  for (const file of unsafe) {
    assert.equal(eligible(file), false, file)
    assert.equal(eligible(file, targets), false, file)
  }
})
