import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { prepareImport, recoverHistory, scanHistory } from '../apps/mac/git-history.mjs'
import { gitAt, repo } from './support/git.mjs'

const file = 'src/Actions.tsx'
const source = (card, active, label) => [
  `export const Card = () => <section className="${card}">${label}</section>`,
  `export const Switch = ({on}) => <button className={on ? '${active}' : 'off'}/>`,
  'export const Stable = () => <span className="unchanged"/>',
].join('\r\n')

test('only matched timelines get working baselines and only introducing commits get attribution', async t => {
  const { root, setup, save, commit } = repo(t)
  save(file, source('start', 'small', 'first'))
  setup('add', file)
  setup('commit', '-q', '--author=Zoë 🐦 <address@example.invalid>', '--date=2021-01-01T00:00:00Z',
    '-m', 'Initial <strong>colors</strong> "%s"', '-m', 'private message body')
  const initial = setup('rev-parse', 'HEAD')
  save(file, source('start', 'small', 'label edit'))
  const label = commit()
  save(file, source('middle', 'small', 'label edit'))
  const middle = commit()
  save('notes.txt', 'unrelated')
  const head = commit()
  save(file, source('staged', 'staged', 'staged'))
  setup('add', file)
  save(file, source('new&amp;green', 'large', 'working 💚'))
  const index = readFileSync(join(root, '.git/index'))
  const fingerprint = createHash('sha256').update(readFileSync(join(root, file))).digest('hex')
  const date = hash => Number(setup('show', '-s', '--format=%ct', hash)) * 1000

  const { commits, ...match } = await prepareImport(root)
  assert.deepEqual(match.ancestry, [head, middle, label, initial])
  assert.deepEqual(match.working, [
    { file, key: 'Card', className: 'new&amp;green', fingerprint },
    { file, key: 'Switch#on#1', className: 'large', fingerprint },
  ])
  assert.deepEqual(match.candidates.map(c => [c.hash, c.key]), [
    [initial, 'Card'], [initial, 'Switch#on#1'], [middle, 'Card'],
  ])
  assert.deepEqual(commits, [
    { hash: initial, date: date(initial), author: 'Zoë 🐦', subject: 'Initial <strong>colors</strong> "%s"' },
    { hash: middle, date: date(middle), author: 'Test', subject: 'Sensitive subject' },
  ])
  assert.deepEqual(await recoverHistory(root), match)
  const summary = await scanHistory(root)
  assert.deepEqual(summary, match.summary)
  assert.doesNotMatch(JSON.stringify(summary), /Zoë|Sensitive|strong|subject|author|Actions|Card|Switch|fingerprint|ancestry/)
  assert.doesNotMatch(JSON.stringify({ ...match, commits }), /address@|private message body|staged|label edit|unchanged/)
  assert.deepEqual(readFileSync(join(root, '.git/index')), index)
})

test('untrusted commit text stays plain, bounded in UTF-8 bytes and independent of the checkout mailmap', async t => {
  const { root, setup, save } = repo(t)
  save(file, source('first', 'active', 'Play'))
  setup('add', file)
  setup('commit', '-q', '--author=Renée <old@example.invalid>', '-m',
    'left\t\u001b[31mred\u001b[0m\u202eright; $(touch nope)')
  save(file, source('second', 'active', 'Play'))
  setup('add', file)
  setup('commit', '-q', '--author=A' + '冬'.repeat(200) + ' <other@example.invalid>', '-m', 'abc' + '🎧'.repeat(1100))
  save('.mailmap', 'Override <old@example.invalid>\n')
  save(file, source('third', 'active', 'Play'))
  const { commits } = await prepareImport(root)
  assert.equal(commits.length, 2)
  assert.equal(commits[0].author, 'Renée')
  assert.equal(commits[0].subject, 'left red right; $(touch nope)')
  assert.equal(existsSync(join(root, 'nope')), false)
  assert.equal(commits[1].author, 'A' + '冬'.repeat(170))
  assert.equal(commits[1].subject, 'abc' + '🎧'.repeat(1023))
})

test('empty matches expose only the inspected ancestry without reading an unrelated subject', async t => {
  const { root, setup, save, commit } = repo(t)
  save(file, source('first', 'active', 'Play'))
  const base = commit()
  const empty = 'commit refs/heads/long\ncommitter Test <test@example.invalid> 1700000000 +0000\ndata 1\nx\n'
  gitAt(root, empty + 'from ' + base + '\n\n' + (empty + '\n').repeat(499))('fast-import', '--quiet')
  setup('switch', '-q', 'long')
  const result = await prepareImport(root)
  assert.equal(result.summary.limited, true)
  assert.equal(result.ancestry.length, 500)
  assert.equal(result.ancestry[0], result.summary.head)
  assert.ok(!result.ancestry.includes(base))
  assert.deepEqual(result.commits, [])
  assert.deepEqual(result.working, [])
  assert.deepEqual(result.candidates, [])
  await assert.rejects(prepareImport(root, AbortSignal.abort()))
})
