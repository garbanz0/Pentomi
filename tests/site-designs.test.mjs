import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseStyles } from '../apps/mac/site-css.mjs'
import { pageStyles } from '../apps/mac/site-designs.mjs'

function designs(html, files = {}, path = 'index.html') {
  const { elements, issues } = pageStyles(html, path, file =>
    parseStyles(files[file], { kind: 'linked', file }))
  assert.deepEqual(issues, [])
  return elements
}

test('Low Tide records each Save button separately and shares only the two static rules', () => {
  const read = name => readFileSync(new URL('../examples/vanilla/' + name, import.meta.url), 'utf8')
  const html = read('index.html')
  const files = { 'styles.css': read('styles.css') }
  const before = designs(html, files)
  const buttons = before.filter(el => el.label === 'button.save')
  assert.equal(new Set(buttons.map(el => el.key)).size, 3)
  assert.deepEqual(buttons.map(el => el.line), [33, 39, 45])
  const [regular, mobile] = buttons[0].rules
  assert.deepEqual([regular.selector, regular.line, mobile.selector, mobile.line], ['.save', 63, '.save', 87])
  assert.deepEqual(mobile.conditions, [{ type: 'media', query: '(max-width: 650px)' }])
  for (const button of buttons) {
    assert.equal(button.rules.length, 2)
    assert.equal(button.rules[0], regular)
    assert.equal(button.rules[1], mobile)
  }
  const art = before.find(el => el.label === 'div.art.orbit')
  assert.equal(art.rules.at(-1).kind, 'inline')
  assert.equal(art.rules.at(-1).declarations[0].value, '#9defd1')
  const after = designs(html.replaceAll('Ines Sol', 'An edited title').replaceAll('>Save</button>', ' onclick="book()">Buy</button>'), files)
  // A longer label can shift the opening column of the following paragraph.
  const content = rows => rows.map(({ key, label, rules }) => ({ key, label, rules }))
  assert.deepEqual(content(after), content(before))
  assert.doesNotMatch(JSON.stringify(after), /book\(\)|An edited title|script.js/)
})

test('local CSS identities survive nested paths, queries, repeated matches and relative or root base URLs', () => {
  const css = '.card, #one { color: red; color: var(--ink) !important }'
  const files = { 'styles/gig list.css': css }
  const card = '<p id="one" class="card">Gig</p>'
  const home = designs('<link rel="stylesheet" href="/styles/gig%20list.css?v=2#fragment">' + card, files)
  const nested = designs('<base href="../styles/"><link rel="stylesheet" href="gig%20list.css">' + card, files, 'shows/index.html')
  assert.deepEqual(home[0].rules, nested[0].rules)
  assert.equal(home[0].rules.length, 1)
  assert.equal(home[0].rules[0].file, 'styles/gig list.css')
  assert.deepEqual(home[0].rules[0].declarations, [
    { property: 'color', value: 'red', important: false },
    { property: 'color', value: 'var(--ink)', important: true },
  ])
  const shifted = designs('<link rel=stylesheet href="../styles/gig%20list.css">' + card,
    { 'styles/gig list.css': '\n\n' + css.replace('red', 'green') }, 'shows/index.html')
  assert.equal(shifted[0].rules[0].key, home[0].rules[0].key)
  assert.equal(shifted[0].rules[0].line, 3)
})

test('rule order, duplication, priority, responsive conditions and separate style blocks survive extraction', () => {
  const html = '<style>p { width: 2px } p { width: 5% }</style>' +
    '<style media="screen">@supports (display:grid) { @media (width > 30em) { p { width: 6rem !important } } }</style>' +
    '<style>p { width: 2px }</style><p style="width: 1vh">Gig</p>'
  const [first] = designs(html)
  assert.equal(new Set(first.rules.map(rule => rule.key)).size, 5)
  assert.deepEqual(first.rules.map(rule => rule.declarations[0].value), ['2px', '5%', '6rem', '2px', '1vh'])
  assert.deepEqual(first.rules[2].conditions, [
    { type: 'media', query: 'screen' },
    { type: 'supports', query: '(display:grid)' },
    { type: 'media', query: '(width > 30em)' },
  ])
  assert.equal(first.rules[2].declarations[0].important, true)
  const [shifted] = designs('\n\n' + html.replace('6rem', '3em').replace('1vh', '4vw'))
  assert.deepEqual(first.rules.map(rule => rule.key), shifted.rules.map(rule => rule.key))
})

test('unique IDs follow moved elements while inserted anonymous siblings cannot steal a timeline', () => {
  const styles = '<style>button { padding: 5px }</style>'
  const buttons = '<button>First</button><button>Second</button>'
  const anchored = '<button id="book" style="color:blue">Book</button>'
  const before = designs(styles + buttons + anchored)
  const after = designs(styles + '<article>' + anchored + '</article><button>New</button>' + buttons)
  assert.equal(before[2].key, after[0].key)
  assert.equal(before[2].rules.at(-1).key, after[0].rules.at(-1).key)
  for (const item of after.slice(1)) assert.ok(before.every(old => old.key !== item.key))
  const ambiguous = '<button id="same">Pick</button><button id="same">Choose</button>'
  assert.deepEqual(designs(styles + ambiguous + '<template>' + buttons + '</template>'), [])
  assert.deepEqual(designs('<style>tbody { color:grey }</style><table><tr><td>Hi</table>'), [])
})

test('dynamic states, scripts, disabled and remote styles do not become local designs', () => {
  const page = '<style>button:hover, button:not(:hover), button:focus-visible { color:red }' +
    'button:first-child { color:blue }</style><link rel=stylesheet disabled href="unused.css">' +
    '<link rel=stylesheet href="//remote.invalid/x.css"><script>throw Error()</script><button>Hi</button>'
  const calls = []
  const loader = file => { calls.push(file) }
  const result = pageStyles(page, 'index.html', loader)
  assert.deepEqual(result.issues, [])
  assert.deepEqual(result.elements[0].rules.map(rule => rule.selector), ['button:first-child'])
  const remote = pageStyles('<base href="https://remote.invalid/"><link rel=stylesheet href="/scope.css"><p>Hi</p>', 'index.html', loader)
  assert.deepEqual(remote, { elements: [], issues: [] })
  assert.deepEqual(calls, [])
})

test('an incomplete local source never produces a partial replacement timeline', () => {
  const valid = '<style>button { color:red }</style><button>Hi</button>'
  for (const broken of ['<style>button { color:</style>', '<p style="color">Hi</p>',
    '<style>button { color: # }</style>', '<p style="padding:-3em">Hi</p>',
    '<style>button { color:notacolor }</style>',
    '<link rel=stylesheet href="lost.css">', '<link rel=stylesheet href="bad.css">',
    '<link rel=stylesheet href="%2Foutside.css">', '<i style="color:blue', '<span>'.repeat(130)]) {
    const result = pageStyles(valid + broken, 'index.html', file =>
      file === 'bad.css' ? parseStyles('p {', { file, kind: 'linked' }) : null)
    assert.deepEqual(result.elements, [], broken)
    assert.ok(result.issues.length, broken)
  }
})
