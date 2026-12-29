import assert from 'node:assert/strict'
import { renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { matchDesigns } from '../apps/mac/git-designs.mjs'
import { recoverHistory, scanHistory } from '../apps/mac/git-history.mjs'
import { repo } from './support/git.mjs'

const file = 'src/Actions.tsx'
const button = (style, label = 'Play') =>
  `export const Play = () => <button className="${style}">${label}</button>`
const conditional = (yes, no) =>
  `export const Play = ({busy}) => <button className={busy ? '${yes}' : '${no}'}/>`

test('the earliest commit in each style run owns the design, including deliberate returns', async t => {
  const { root, save, commit } = repo(t)
  const add = source => { save(file, source); return commit() }
  const initial = add(button('round', 'Listen'))
  add(button('round'))
  const square = add(button('square'))
  add(button('square').replace('<button ', '<button onClick={() => alert(1)} '))
  const back = add(button('round'))
  save(file, button('mint'))
  const { summary, candidates } = await recoverHistory(root)
  assert.deepEqual(candidates.map(c => [c.hash, c.className]), [[initial, 'round'], [square, 'square'], [back, 'round']])
  assert.equal(summary.designs, 3)
  assert.equal(summary.components, 1)
  assert.deepEqual(summary.exclusions, { duplicate: 2 })
  assert.doesNotMatch(JSON.stringify(summary), /className|round|square|Play|Listen|alert|Actions|mint/)
  save(file, button('round', 'Resume'))
  const unchanged = await recoverHistory(root)
  assert.deepEqual(unchanged.candidates.map(c => c.hash), [initial, square])
  assert.deepEqual(unchanged.summary.exclusions, { duplicate: 3 })
})

test('matches both style branches independently across direct helpers, aliases and local constants', async t => {
  const { root, save, commit } = repo(t)
  const player = (yes, no, base, alias) => `
    import { clsx as ${alias} } from 'clsx'
    export function Play({kind}) {
      const color = kind === 'loud' ? '${yes}' : '${no}'
      return <button className={${alias}('${base}',color,'after')}/>
    }`
  save(file, player('red', 'blue', 'old-base', 'cx'))
  save('src/Mini.tsx', conditional('hot', 'cold'))
  const base = commit()
  save(file, player('lime', 'blue', 'old-base', 'cx'))
  save('src/Mini.tsx', conditional('hot', 'warm'))
  const second = commit()
  save(file, player('lime', 'blue', 'new-base', 'cn'))
  commit()
  save(file, player('mint', 'navy', 'current-base', 'cn'))
  save('src/Mini.tsx', conditional('hot', 'warm'))
  const { summary, candidates } = await recoverHistory(root)
  assert.equal(summary.components, 2)
  assert.equal(summary.designs, 4)
  assert.deepEqual(candidates.map(c => [c.hash, c.file, c.key, c.className]), [
    [base, file, 'Play#kind=loud#0#clsx.1', 'blue'],
    [base, file, 'Play#kind=loud#1#clsx.1', 'red'],
    [base, 'src/Mini.tsx', 'Play#busy#0', 'cold'],
    [second, file, 'Play#kind=loud#1#clsx.1', 'lime'],
  ])
  assert.doesNotMatch(JSON.stringify(candidates), /old-base|current-base|new-base|after|button/)
})

test('a different tag, selector, class helper, slot or component identity cannot inherit a style', async t => {
  const { root, save, commit } = repo(t)
  const helper = `import cn from 'clsx'
    export const Play = p => <button className={cn('base', p.busy ? 'round' : 'square')}/>`
  const old = [
    helper.replace('<button', '<span'),
    helper.replace('p.busy', 'p.large'),
    helper.replace("'clsx'", "'classnames'"),
    helper.replace("'base', ", ''),
    helper.replace('Play', 'Listen'),
    button('literal'),
  ]
  for (const [i, code] of old.entries()) save('src/F' + i + '.tsx', code)
  commit()
  for (const i of old.keys()) save('src/F' + i + '.tsx', helper.replace('round', 'mint'))
  const result = await scanHistory(root)
  assert.equal(result.files, old.length)
  assert.equal(result.designs, 0)
  assert.equal(result.components, 0)
  assert.equal(result.exclusions.changed, 11)
})

test('path reuse, moves, removals, broken TSX and missing or ambiguous components cut off only the affected histories', async t => {
  const { root, save, commit } = repo(t)
  const old = button('private-old')
  const path = name => join(root, 'src', name + '.tsx')
  const files = ['Deleted', 'Moved', 'Reused', 'Syntax', 'Tag', 'Alias', 'Dynamic', 'Missing', 'Nul']
  for (const name of files) save('src/' + name + '.tsx', old)
  save(file, old + '\nexport const Keep = () => <i className="old"/>')
  const first = commit()
  rmSync(path('Deleted'))
  renameSync(path('Moved'), path('Other'))
  rmSync(path('Reused'))
  save('src/Syntax.tsx', 'const Play = (')
  save('src/Tag.tsx', 'export const Play = () => <a className="other"/>')
  save('src/Alias.tsx', old + '\nconst Wrapper = Play')
  save('src/Dynamic.tsx', 'export const Play = p => <button className={p.color}/>')
  save('src/Missing.tsx', 'export const Other = () => null')
  save('src/Nul.tsx', 'oops\0')
  save(file, 'export const Keep = () => <i className="new"/>')
  commit()
  for (const name of files.slice(2)) save('src/' + name + '.tsx', button('current'))
  save(file, button('current') + '\nexport const Keep = () => <i className="new"/>')
  commit()
  const { summary, candidates } = await recoverHistory(root)
  assert.deepEqual(candidates.map(c => [c.hash, c.key, c.className]), [[first, 'Keep', 'old']])
  assert.equal(summary.skipped, 1)
  assert.equal(summary.exclusions.paths, 2)
  assert.equal(summary.exclusions.gaps, 8)
  for (const reason of ['invalid','changed','ambiguous','unsupported']) assert.equal(summary.exclusions[reason], 1)
  assert.doesNotMatch(JSON.stringify(summary), /private-old|\.tsx|Wrapper|color|Play/)
})

test('uses the current quote and opposite arm for safety, keeping JSX spelling for the writer', async t => {
  const { root, save, commit } = repo(t)
  save(file, conditional('same', 'then'))
  save('src/Quote.tsx', `export const Tag = p => <i className={p.on ? "can't" : "off"}/>`)
  save('src/Entity.tsx', button('rock&amp;roll'))
  save('src/Same.tsx', button('rock&amp;roll'))
  commit()
  save(file, conditional('now', 'same'))
  save('src/Quote.tsx', `export const Tag = p => <i className={p.on ? 'here' : 'off'}/>`)
  save('src/Entity.tsx', button('plain'))
  save('src/Same.tsx', button('rock&#38;roll'))
  const { candidates, summary } = await recoverHistory(root)
  assert.equal(summary.exclusions.unsafe, 2)
  assert.equal(summary.exclusions.duplicate, 2)
  assert.deepEqual(candidates.map(c => [c.key, c.className]), [['Play#busy#0', 'then'], ['Play', 'rock&amp;roll']])
})

test('unreadable, invalid and ambiguous working files cannot receive historical designs', async t => {
  const { root, save, commit } = repo(t)
  for (const name of ['Huge','Binary','Broken','Alias','Spread']) save('src/' + name + '.tsx', button('old'))
  commit()
  save('src/Huge.tsx', 'x'.repeat(1024 * 1024 + 1))
  save('src/Binary.tsx', Buffer.from([0xff, 0]))
  save('src/Broken.tsx', 'const Play = <')
  save('src/Alias.tsx', button('new') + '\nconst Copy = Play')
  save('src/Spread.tsx', 'const Play = p => <button className="new" {...p}/>')
  const { designs, exclusions } = await scanHistory(root)
  assert.equal(designs, 0)
  assert.equal(exclusions.unreadable, 2)
  assert.equal(exclusions.invalid, 1)
  assert.equal(exclusions.ambiguous, 1)
  assert.equal(exclusions.unsupported, 1)
})

test('a skipped conflict cannot take attribution away from the newer design', async t => {
  const { root, save, commit } = repo(t)
  save(file, conditional('mint', 'old'))
  commit()
  save(file, conditional('off', 'old'))
  commit()
  save(file, conditional('mint', 'old'))
  const latest = commit()
  save(file, conditional('current', 'off'))
  const { candidates, summary } = await recoverHistory(root)
  assert.equal(summary.exclusions.unsafe, 1)
  assert.equal(candidates.find(c => c.key === 'Play#busy#1').hash, latest)
})

test('discard a scan when the working file changes during analysis', async t => {
  const { root, save } = repo(t)
  save(file, button('current'))
  function* files() {
    yield [file, [{ hash: 'test', blob: 'previous', date: 0, source: button('previous') }]]
    save(file, button('other'))
  }
  await assert.rejects(matchDesigns(root, files(), AbortSignal.timeout(10000)), /Working source changed/)
})
