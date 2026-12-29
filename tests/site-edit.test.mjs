import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseStyles } from '../apps/mac/site-css.mjs'
import { pageStyles } from '../apps/mac/site-designs.mjs'
import { planEdits } from '../apps/mac/site-edit.mjs'

const file = 'index.html'
const page = html => ({ [file]: html })
function element(files, label) {
  const { elements, issues } = pageStyles(files[file], file, name => parseStyles(files[name], { kind: 'linked', file: name }))
  assert.deepEqual(issues, [])
  const target = label ? elements.find(el => el.label === label) : elements[0]
  assert.ok(target)
  return target
}
function select(now, then, label) {
  const live = element(now, label)
  const earlier = element(then, label)
  const { line, column } = live
  return { file, line, column, live, earlier, read: name => now[name] }
}

test('one Low Tide shared declaration per review, using the latest source after line shifts', () => {
  const read = name => readFileSync(new URL('../examples/vanilla/' + name, import.meta.url), 'utf8')
  const css = read('styles.css')
  const now = { [file]: read(file), 'styles.css': css }
  const then = { ...now, 'styles.css': css.replace('padding: 12px;', 'padding: 8px;')
    .replace('border-radius: 30px;', 'border-radius: 4px;').replace('background: transparent;', 'background: #ffebca;') }
  const selection = select(now, then, 'button.save')
  const prefix = '\uFEFF/* 30px */\r\n'
  now['styles.css'] = prefix + css
  const edits = planEdits(selection)
  assert.deepEqual(edits.map(edit => edit.property), ['padding', 'border-radius', 'background'])
  for (const edit of edits) {
    assert.equal(edit.kind, 'linked')
    assert.equal(edit.selector, '.save')
    assert.equal(edit.file, 'styles.css')
    assert.equal(edit.ruleKey, selection.live.rules[0].key)
    assert.deepEqual([edit.ruleLine, edit.ruleColumn], [64, 1])
    assert.equal(edit.before, now['styles.css'])
    assert.equal(edit.after, edit.before.replace(edit.from, edit.to))
  }
  const radius = edits[1]
  assert.deepEqual([radius.line, radius.column], [69, 3])
  assert.equal(radius.from, 'border-radius: 30px;')
  assert.equal(radius.to, 'border-radius: 4px;')
  assert.equal(radius.after, prefix + css.replace('border-radius: 30px;', 'border-radius: 4px;'))
})

test('inline edits retain HTML, scripts, comments, priority, UTF-16 positions and CRLF', () => {
  const current = '\uFEFF<!doctype html>\r\n🎧<button id=save onclick="newHandler()" ' +
    'STYLE = \'COLOR /*red*/ : /*red*/ red /*red*/ ! IMPORTANT; padding: 4px\'>New title</button>\r\n' +
    '<script src="live.js"></script>'
  const old = '<button id=save onclick="oldHandler()" style="color: #34abcd !important">Old title</button>'
  const [edit] = planEdits(select(page(current), page(old)))
  assert.deepEqual([edit.kind, edit.file, edit.line, edit.column], ['inline', file, 2, current.indexOf('COLOR') - current.indexOf('\n')])
  assert.equal(edit.from, 'COLOR /*red*/ : /*red*/ red /*red*/ ! IMPORTANT;')
  assert.equal(edit.to, 'COLOR /*red*/ : /*red*/ #34abcd /*red*/ ! IMPORTANT;')
  assert.equal(edit.before, current)
  assert.equal(edit.after, current.replace(' red /*red*/', ' #34abcd /*red*/'))
})

test('embedded edits use the exact matching media and support context across moves', () => {
  const html = value => '<style media="screen">p { padding: 2px } @supports (display: grid) { @media (max-width: 640px) {' +
    ' p { padding: ' + value + '  ; border: none } } }</style><p id="one">One</p><p>Two</p>'
  const current = html('2px')
  const earlier = html('3px 5px')
  const [edit] = planEdits(select(page(current), page(earlier)))
  assert.equal(edit.kind, 'embedded')
  assert.deepEqual(edit.conditions.map(condition => condition.query), ['screen', '(display: grid)', '(max-width: 640px)'])
  assert.equal(edit.from, 'padding: 2px  ;')
  assert.equal(edit.to, 'padding: 3px 5px  ;')
  assert.equal(edit.after, earlier)
  assert.deepEqual(planEdits(select(page(current), page(earlier.replace('640px', '500px')))), [])
})

test('a stale selection, rule, priority or duplicate slot cannot propose a write', () => {
  const embedded = body => page('<style>' + body + '</style><button id=save>Save</button>')
  const now = embedded('button { color: red }')
  const old = embedded('button { color: blue }')
  const selection = select(now, old)
  for (const mismatch of [
    { line: selection.line + 1 }, { column: selection.column + 1 },
    { read: () => now[file].replace('red', 'tan') },
    { read: () => now[file].replace('red', '#') },
  ]) assert.deepEqual(planEdits({ ...selection, ...mismatch }), [])
  for (const ambiguous of ['button { color: blue; color: black }', 'button { color: blue }button { color: green }',
    'button { color: blue !important }', '#save { color: blue }', 'button { border-color: blue }']) {
    assert.deepEqual(planEdits(select(now, embedded(ambiguous))), [])
    assert.deepEqual(planEdits(select(embedded(ambiguous), now)), [])
  }
  const link = '<link rel="stylesheet" href="styles.css">'
  const repeated = { [file]: link + link.replace('<link', '<link media="screen"') + '<button>Save</button>' }
  assert.deepEqual(planEdits(select({ ...repeated, 'styles.css': 'button { color: red }' },
    { ...repeated, 'styles.css': 'button { color: blue }' })), [])
})

test('unsafe values, HTML boundaries and history paths are never used to construct a write', () => {
  const inline = style => page('<button style="' + style + '">Book</button>')
  for (const [property, live, historical] of [
    ['background', 'red', 'url(https://old.invalid/image.png)'], ['background', 'red', 'image-set(url(/old.png) 2x)'],
    ['color', 'blue', 'var(--old)'], ['padding', '1px', 'attr(data-old px)'],
    ['--tone', 'red', 'blue'], ['font-family', 'Arial', 'Earlier'], ['animation', 'none', 'old 1s'],
  ]) assert.deepEqual(planEdits(select(inline(property + ':' + live), inline(property + ':' + historical))), [])
  const unquoted = page('<button style=color:red>Save</button>')
  assert.deepEqual(planEdits(select(unquoted, inline('color:rgb(10 20 30)'))), [])
  const selection = select(inline('color:red'), inline('color:blue'))
  const [past] = selection.earlier.rules
  for (const value of ['red; background: red', "red' onclick='old()'", '</style><script>old()</script>',
    String.raw`u\72l(/old)`, 'no-such-colour']) {
    past.declarations[0].value = value
    assert.deepEqual(planEdits(selection), [])
  }
  past.file = '../secret.css'
  past.declarations[0].value = 'purple'
  const calls = []
  assert.deepEqual(planEdits({ ...selection, read: name => { calls.push(name); return selection.read(name) } }), [])
  assert.deepEqual(calls, [file])
})

test('reparsing rejects a change that also unmatches a rule based on the inline style text', () => {
  const input = color => page('<style>button[style*="red"] { opacity: 0.5 }</style><button style="color:' + color + '">Save</button>')
  assert.deepEqual(planEdits(select(input('red'), input('blue'))), [])
  const sibling = color => page(input(color)[file].replace('] {', '] + p {') + '<p>Result</p>')
  assert.deepEqual(planEdits(select(sibling('red'), sibling('blue'))), [])
})

test('a stylesheet integrity check protects the same local file even on an inactive link', () => {
  const link = '<link rel=stylesheet href="/css/style%20sheet.css">'
  const checks = '<link rel=stylesheet href="./style%20sheet.css?v=4" disabled integrity="sha384-example">'
  const pageWithCheck = '<base href="../css/">' + link + checks + '<button>Save</button>'
  const name = 'css/style sheet.css'
  const now = { [file]: pageWithCheck, [name]: 'button { color: red }' }
  const old = { [file]: link + '<button>Save</button>', [name]: 'button { color: blue }' }
  assert.deepEqual(planEdits(select(now, old)), [])
  const protectedPaths = new Set()
  const another = pageStyles(checks, 'css/index.html',
    () => assert.fail('A disabled sheet should not be loaded.'), undefined, protectedPaths)
  assert.deepEqual(another.issues, [])
  assert.deepEqual([...protectedPaths], [name])
})

test('one review caps choices without combining edits', () => {
  const styles = size => page('<i style="' +
    ['padding', 'margin', 'width', 'height', 'max-width', 'min-width', 'line-height', 'word-spacing', 'letter-spacing']
      .map(name => name + ': ' + size).join(';') + '"></i>')
  const options = planEdits(select(styles('3px'), styles('5px')))
  assert.equal(options.length, 8)
  for (const option of options) assert.equal(option.after.match(/5px/g).length, 1)
})
