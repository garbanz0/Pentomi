import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { transformWithOxc } from 'vite'
import { discoverStyles, markComponents } from '../../packages/vite-plugin/src/mark.ts'

const file = 'src/Choices.tsx'
const explain = (code: string, names?: string[], path = file) =>
  markComponents(code, path, names, true, { explainSkipped: true })

test('skipped roots have actionable diagnostics but no source ownership, history or raw expression', () => {
  const cases = [
    ['function Tile(p) { return <div className={p.secret} /> }', /prop supplies/],
    ['const Tile = ({ secret: label }) => <div className={label} />', /prop supplies/],
    ['const Tile = () => <div className={`bg-${secret}`} />', /template builds/],
    ['const Tile = () => <div className={cn("secret", more)} />', /helper call/],
    ['const Tile = () => <div className={on ? "x" : other ? "secret" : "z"} />', /Nested class/],
    ['const Tile = () => <div className={on ? "x" : secret} />', /two distinct/],
    ['const Tile = () => <div className={"secret"} />', /inside braces/],
    ['const Tile = () => <div className={secret + size} />', /computed/],
    ['const Tile = () => { const c = on ? "x" : "secret"; return <div className={c} title={c} /> }', /local const/],
    ['const Tile = () => <div className="secret" {...props} />', /spread props/],
    ['const Tile = () => { if (hidden) return null; return <div className="secret" /> }', /one direct return/],
  ] as const
  for (const [code, reason] of cases) {
    const result = explain(code)
    assert.ok(result, code)
    const tip = result.code.match(/ data-pentomi-skip="([^"]+)" data-pentomi-name="Tile" data-pentomi-source="src\/Choices.tsx"/)
    assert.ok(tip, code)
    assert.match(tip[1], reason)
    assert.doesNotMatch(tip[0], /secret/)
    assert.equal(result.code.replace(tip[0], ''), code)
    assert.deepEqual(result.map.sourcesContent, [code])
    assert.deepEqual(discoverStyles(code, file), [])
    assert.equal(explain(result.code), null)
  }
})

test('diagnostics respect the same file and component limits and skip structural roots', () => {
  const code = `function Tile(p) { return <div className={p.style} /> }
    function Label() { return <span className="p-2" /> }
    function Other(p) { return <div className={p.style} /> }`
  const result = explain(code, ['Label', 'Tile'])
  assert.ok(result)
  assert.match(result.code, /data-pentomi-name="Tile"/)
  assert.match(result.code, /data-pentomi-component="Label"/)
  assert.doesNotMatch(result.code, /data-pentomi-\w+="Other"/)
  assert.deepEqual(discoverStyles(code, file), ['Label'])
  assert.equal(explain(code, []), null)
  for (const unsafe of ['../File.tsx', 'src/"File.tsx', '/tmp/File.tsx']) {
    assert.equal(explain(code, undefined, unsafe), null)
  }
  for (const root of [
    '<section><span className={styles}/></section>', '<section {...attrs}/>',
    '<Tag className={style}/>', '<my-tag className={style}/>',
    '<div data-pentomi-private className={style}/>', '<div className={',
  ]) assert.equal(explain('const Card = () => ' + root), null, root)
})

test('diagnostics preserve spread precedence and read computed classes only once', async () => {
  const code = `const Badge = p => <button className={p.style} {...p.extra} />`
  const marked = explain(code)
  assert.ok(marked)
  const output = await transformWithOxc(marked.code, file, { jsx: { runtime: 'classic' } })
  const Badge = new Function('React', output.code + '\nreturn Badge')({ createElement })
  const reads: string[] = []
  const { props } = Badge({
    get style() { reads.push('class'); return 'bg-red' },
    get extra() { reads.push('spread'); return { className: 'bg-blue', disabled: true } },
  })
  assert.deepEqual(reads, ['class', 'spread'])
  assert.equal(props.className, 'bg-blue')
  assert.equal(props.disabled, true)
  assert.match(props['data-pentomi-skip'], /spread props/)
  assert.equal(props['data-pentomi-component'], undefined)
  assert.equal(props['data-pentomi-file'], undefined)
})
