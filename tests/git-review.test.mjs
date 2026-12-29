import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { gitStatus, reviewGit, updateGit } from '../apps/mac/git-import.mjs'
import { projectId } from '../apps/mac/library.mjs'
import { fixture, gitAt, repo } from './support/git.mjs'

const file = 'src/Private.tsx'
const source = (style, on, off, label = 'Example') => [
  `export const Tile = () => <div className="${style}">${label}</div>`,
  `export const Switch = ({secret}) => <button className={secret ? '${on}' : '${off}'}/>`,
].join('\n')

function library(t) {
  const app = repo(t)
  const { root: base } = fixture(t)
  const project = { id: projectId(app.root), root: app.root }
  const db = join(base, project.id, 'history.sqlite3')
  const scan = () => reviewGit(project, AbortSignal.timeout(15000), base)
  const apply = ({ review }, beforeWrite) => updateGit(base, project, 'git-import', { head: review.head },
    review, AbortSignal.timeout(30000), beforeWrite)
  return { ...app, base, project, db, scan, apply }
}

test('review groups conditional arms and dates only matched styles without opening a new library', async t => {
  const { root, save, scan, base } = library(t)
  const snapshots = [
    [1700000000, source('start', 'small', 'dim')],
    [1600000000, source('middle', 'medium', 'dim')],
    [1800000000, source('middle', 'medium', 'dim', 'Label only')],
  ]
  const input = snapshots.map(([date, text]) => [
    'commit refs/heads/main', 'committer Name <test@example.invalid> ' + date + ' +0000',
    'data 1', 'x', 'M 100644 inline ' + file, 'data ' + Buffer.byteLength(text), text, '',
  ].join('\n')).join('\n')
  gitAt(root, input)('fast-import', '--quiet')
  save(file, source('working', 'large', 'bright'))
  const { summary } = await scan()
  assert.equal(summary.components, 2)
  assert.equal(summary.designs, 5)
  const { bytes, ...scope } = summary.scope
  assert.deepEqual(scope, {
    earliest: 1600000000000, latest: 1700000000000,
    components: [{ name: 'Switch', designs: 3 }, { name: 'Tile', designs: 2 }],
    pending: 5, omitted: 0, compatible: true,
  })
  assert.ok(bytes > 0 && bytes < 100 * 1024)
  assert.doesNotMatch(JSON.stringify(summary), /Private|\.tsx|className|secret|working|bright|Name|example|Label/)
  assert.deepEqual(readdirSync(base), [])
})

test('refresh counts new links by timeline and rejects stale decisions and other branches', async t => {
  const { save, commit, setup, scan, apply, project, db, base } = library(t)
  save(file, source('red', 'small', 'dim'))
  commit()
  save(file, source('green', 'small', 'dim'))
  commit()
  save(file, source('yellow', 'small', 'dim'))
  const first = await scan()
  assert.equal(first.summary.scope.pending, 2)
  assert.equal(existsSync(db), false)
  const initial = await apply(first)
  assert.equal(initial.imported, 2)
  const original = readFileSync(db)
  const again = await scan()
  assert.equal(again.summary.scope.pending, 0)
  assert.equal(again.summary.scope.bytes, 0)
  await assert.rejects(apply(first), /Scan changed/)
  assert.deepEqual(readFileSync(db), original)

  // One new commit overlaps the live Tile. The Switch matches an older
  // commit for the first time, before the last imported Tile step.
  const head = commit()
  save(file, source('orange', 'large', 'dim'))
  const next = await scan()
  assert.equal(next.summary.designs, 4)
  assert.equal(next.summary.scope.pending, 2)
  assert.equal(next.summary.scope.compatible, true)
  assert.ok(next.summary.scope.bytes > 0 && next.summary.scope.bytes < first.summary.scope.bytes)
  let writes = 0
  const refreshed = await apply(next, () => writes++)
  assert.equal(writes, 1)
  assert.deepEqual(refreshed, { head, branch: 'main', imported: 3, linked: 1 })
  assert.equal((await scan()).summary.scope.pending, 0)
  setup('switch', '-qc', 'other')
  const different = await scan()
  assert.equal(different.summary.head, head)
  assert.equal(different.summary.scope.compatible, false)
  assert.equal(different.summary.scope.pending, 0)
  await assert.rejects(apply(different, () => writes++), /lineage changed/)
  assert.equal(writes, 1)
  assert.deepEqual({ ...gitStatus(base, project.id) }, refreshed)

  setup('switch', '-q', 'main')
  setup('commit', '-q', '--amend', '-m', 'Rewritten')
  assert.equal((await scan()).summary.scope.compatible, false)
})

test('empty and large reviews keep the desktop payload bounded and distinct same-name files separate', async t => {
  const { save, commit, scan } = library(t)
  const batch = style => Array.from({ length: 51 }, (_, i) =>
    `export const Card${i} = () => <div className="${style}"/>`).join('\n')
  save(file, batch('old'))
  save('src/Another.tsx', source('old', 'small', 'dim'))
  save('src/Third.tsx', source('old', 'small', 'dim'))
  commit()
  assert.deepEqual((await scan()).summary.scope, {
    earliest: null, latest: null, bytes: 0, components: [], pending: 0, omitted: 0, compatible: true,
  })
  save(file, batch('new'))
  save('src/Another.tsx', source('new', 'small', 'dim'))
  save('src/Third.tsx', source('new', 'small', 'dim'))
  const { summary } = await scan()
  assert.equal(summary.components, 53)
  assert.equal(summary.scope.components.length, 50)
  assert.equal(summary.scope.omitted, 3)
  assert.equal(summary.scope.pending, 53)
  assert.doesNotMatch(JSON.stringify(summary), /Another|Third|Private|\.tsx|Sensitive|secret/)
})
