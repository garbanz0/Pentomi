import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createElement } from 'react'
import { transformWithOxc } from 'vite'
import { discoverStyles, markComponents } from '../../packages/vite-plugin/src/mark.ts'

const file = 'src/Player.tsx'
const names = ['PlayButton', 'AlbumArt']
const markers = (name: string) => ` data-pentomi-component="${name}" data-pentomi-file="${file}"`

test('marks only the two owning roots in the real player and maps back to the original TSX', () => {
  const code = readFileSync(`apps/playground/${file}`, 'utf8')
  const result = markComponents(code, file, names)
  assert.ok(result)
  assert.equal(result.code, code
    .replace('<button', '<button' + markers('PlayButton'))
    .replace('<img', '<img' + markers('AlbumArt')))
  assert.deepEqual(result.map.sources, [file])
  assert.deepEqual(result.map.sourcesContent, [code])
  assert.ok(result.map.mappings)
  assert.equal(markComponents(result.code, file, names), null)
})

test('respects the allowlist, top-level declarations and JSX boundaries', () => {
  const code = `
    // 🎧 <button className="example" />
    export default function PlayButton() {
      const icon = <span className="icon" />
      return <button className='round'>{icon}</button>
    }
    export function AlbumArt() { return <img className="art" /> }
    function Other() { function Inner() { return <div className="x" /> } }
  `
  const result = markComponents(code, file, ['PlayButton', 'Inner'])
  const opening = "<button className='round'>"
  assert.equal(result?.code, code.replace(opening, `<button${markers('PlayButton')} className='round'>`))
  assert.equal(markComponents(code, file, []), null)
})

test('leaves unsupported, malformed or ambiguous components untouched', () => {
  for (const body of [
    'return <button className={styles} />',
    'return <button className="x" {...props} />',
    'return <button className="x" className="y" />',
    'return <button data-pentomi-file="existing" className="x" />',
    'return <button><span className="x" /></button>',
    'return <Button className="x" />',
    'return <><button className="x" /></>',
    'if (hidden) return null; return <button className="x" />',
    'return <button className="',
  ]) {
    assert.equal(markComponents(`function PlayButton() { ${body} }`, file, names), null, body)
  }
  const duplicate = 'function PlayButton() { return <button className="x" /> }'
  assert.equal(markComponents(duplicate + duplicate, file, names), null)
})

test('does not leak absolute paths or embed unsafe filenames', () => {
  const code = 'function PlayButton() { return <button className="x" /> }'
  for (const path of ['/tmp/File.tsx', 'C:/File.tsx', '../File.tsx', 'src/../File.tsx', 'bad".tsx']) {
    assert.equal(markComponents(code, path, names), null, path)
    assert.deepEqual(discoverStyles(code, path), [])
  }
})

test('discovery returns separate branch keys and honours an explicit component list', () => {
  const code = `
    export const Badge = () => <span className="simple" />
    export const LinkButton = ({variant = 'primary'}: {variant?: string}) => {
      const classes = variant === 'primary' ? 'rounded-full' : "rounded-md"
      return <a className={classes} href="#ready"><Badge /></a>
    }
    export default function Card(props) {
      return <article className={props.size !== "x-large" ? 'p-4' : 'p-8'} />
    }
    function Nested() { return <Badge /> }
  `
  const keys = ['Badge', 'LinkButton#variant=primary#1', 'LinkButton#variant=primary#0',
    'Card#props.size!=x-large#1', 'Card#props.size!=x-large#0']
  assert.deepEqual(discoverStyles(code, file), keys)
  assert.deepEqual(discoverStyles(code.replace('rounded-full', 'rounded-xl'), file), keys)
  const local = 'const Button = p => { const active = p.active ? "a" : "b"; return <button className={active} /> }'
  assert.deepEqual(discoverStyles(local, file), ['Button#p.active#1', 'Button#p.active#0'])
  const auto = markComponents(code, file, undefined, true)
  assert.ok(auto)
  assert.equal(auto.code.match(/data-pentomi-shared=""/g)?.length, 3)
  assert.deepEqual(auto.map.sourcesContent, [code])
  assert.deepEqual(discoverStyles(auto.code, file), [])
  const selected = markComponents(code, file, ['LinkButton'])
  assert.ok(selected)
  assert.ok(selected.code.includes(markers('LinkButton')))
  assert.doesNotMatch(selected.code, /data-pentomi-shared|data-pentomi-component="(Badge|Card)"/)
  assert.equal(markComponents(code, file, []), null)
})

test('transformed branches read a getter once and give React the matching key and class', async () => {
  for (const code of [
    `const Button = (p: Props) => <button className={p.active ? 'bg-blue' : 'bg-gray'} />`,
    `function Button(p: Props) {
       const className = p.active ? 'bg-blue' : 'bg-gray'
       return <button className={className} />
     }`,
  ]) {
    const marked = markComponents(code, file, undefined, true)
    assert.ok(marked)
    const output = await transformWithOxc(marked.code, file, { jsx: { runtime: 'classic' } })
    // Execute only this test fixture with React's real element factory.
    const Button = new Function('React', output.code + '\nreturn Button')({ createElement })
    for (const active of [true, false]) {
      let reads = 0
      const element = Button({ get active() { reads++; return active } })
      assert.equal(reads, 1)
      assert.deepEqual(element.props, {
        'data-pentomi-component': 'Button',
        'data-pentomi-file': file,
        'data-pentomi-shared': '',
        'data-pentomi-key': 'Button#p.active#' + Number(active),
        className: active ? 'bg-blue' : 'bg-gray',
      })
    }
  }
})

test('discovery skips unsafe bindings, expressions and unsupported roots', () => {
  const cases = [
    ...[
      'active ? dynamic : "fixed"', 'active ? "same" : "same"', 'test() ? "a" : "b"',
      'p["active"] ? "a" : "b"', 'p.flags.active ? "a" : "b"', 'a && b ? "a" : "b"',
      'kind == "ok" ? "a" : "b"', 'kind === "has space" ? "a" : "b"',
      'active ? "a" : other ? "b" : "c"', String.raw`active ? "a\tb" : "b"`,
    ].map(expr => `const Button = () => <button className={${expr}} />`),
    'const Button = async () => <button className="x" />',
    'let Button = () => <button className="x" />',
    'const Button = () => <button className="x" />, other = 1',
    'const Button = () => <button className="x" {...attrs} />',
    'const Button = () => <button className="x" data-pentomi-key="existing" />',
    'function Button() { let c = a ? "a" : "b"; return <button className={c} /> }',
    'function Button() { const c = a ? "a" : "b"; return <button title={c} className={c} /> }',
    'function Button() { const c = a ? "a" : "b"; log(c); return <button className={c} /> }',
    'const c = a ? "a" : "b"; function Button() { return <button className={c} /> }',
    'function Button() { return <button className={',
  ]
  for (const code of cases) {
    assert.deepEqual(discoverStyles(code, file), [], code)
    assert.equal(markComponents(code, file, undefined, true), null, code)
  }
})

test('imported helpers expose their active argument and both static segments without repeating effects', async () => {
  const imports = `import { clsx as cn } from 'clsx'
    import cx from 'classnames'
    import classes from 'clsx'
  `
  const code = imports + `
    const Button = p => <button className={cn('flex', p.active ? 'yes' : 'no', 'p-4')} />
    const Link = p => {
      const style = cx('p-2', '', (p.active ? 'x' : ''), 'ml-auto')
      return <a className={style} />
    }
    function Tag(p) {
      const size = p.active ? 'p-2' : 'p-4'
      return <span className={classes(size, 'tag')} />
    }
  `
  const cases = [
    ['Button', 'clsx.1', 'flex', 'yes', 'no', 'p-4'],
    ['Link', 'classnames.2', 'p-2', 'x', '', 'ml-auto'],
    ['Tag', 'clsx.0', '', 'p-2', 'p-4', 'tag'],
  ]
  const keys = cases.flatMap(([name, helper]) => [1, 0].map(bit => `${name}#p.active#${bit}#${helper}`))
  assert.deepEqual(discoverStyles(code, file), keys)
  assert.deepEqual(discoverStyles(code.replace('flex', 'grid'), file), keys)
  const marked = markComponents(code, file, undefined, true)
  assert.ok(marked)
  assert.deepEqual(discoverStyles(marked.code, file), [])
  const output = await transformWithOxc(marked.code.slice(imports.length), file, { jsx: { runtime: 'classic' } })
  let calls = 0
  const join = (...values: string[]) => {
    calls++
    return values.filter(Boolean).join(' ')
  }
  // Substitute counting functions for the imports in this test fixture.
  const roots = new Function('React', 'cn', 'cx', 'classes', output.code + '\nreturn { Button, Link, Tag }')(
    { createElement }, join, join, join)
  for (const [name, helper, before, yes, no, after] of cases) {
    for (const active of [true, false]) {
      let reads = 0
      calls = 0
      const { props } = roots[name]({ get active() { reads++; return active } })
      assert.equal(reads, 1)
      assert.equal(calls, 1)
      const value = active ? yes : no
      assert.equal(props.className, [before, value, after].filter(Boolean).join(' '))
      assert.equal(props['data-pentomi-key'], `${name}#p.active#${Number(active)}#${helper}`)
      assert.equal(props['data-pentomi-before'], before)
      assert.equal(props['data-pentomi-after'], after)
      assert.equal(props['data-pentomi-literal'], value)
    }
  }
})

test('helper support requires a direct value import and exactly one conditional argument', () => {
  const code = `import cn from 'clsx'
    function Button({active}) {
      return <button className={cn('flex', active ? 'a' : 'b')} />
    }`
  assert.deepEqual(discoverStyles(code, file), ['Button#active#1#clsx.1', 'Button#active#0#clsx.1'])
  for (const unsupported of [
    code.replace("from 'clsx'", "from '@/lib/utils'"),
    code.replace('import cn', 'import type cn'),
    code.replace('import cn', 'import { unknown as cn }'),
    code.replace('import cn', 'import { type clsx as cn }'),
    code.replace("import cn from 'clsx'", "function cn(...x) { return x.join(' ') }"),
    code.replace('{active}', '{active, cn}'),
    code.replace('return <', 'const cn = merge; return <'),
    code.replace('cn(', 'cn?.('),
    code.replace('cn(', 'cn.call('),
    code.replace("'flex'", 'base'),
    code.replace("'flex'", '...rest'),
    code.replace("'flex'", "wide ? 'w-6' : 'w-4'"),
    code.replace("'b')", "'b', props.className)"),
    code.replace("'b')", "'b', 'c\\td')"),
    code.replace('return <', "const value = active ? 'a' : 'b'; log(value); return <")
      .replace("cn('flex', active ? 'a' : 'b')", "cn('flex', value)"),
  ]) {
    assert.deepEqual(discoverStyles(unsupported, file), [], unsupported)
    assert.equal(markComponents(unsupported, file), null, unsupported)
  }
})
