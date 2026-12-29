import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseStyles } from '../apps/mac/site-css.mjs'

const linked = { file: 'css/main.css', kind: 'linked' }

test('inline style ranges point inside the original HTML, including UTF-16 and CRLF', () => {
  const text = '  --Accent: teal;\r\n  color: var(--Accent) ! IMPORTANT; color: blue '
  const prefix = '<main>\r\n🎧 <div style="'
  const document = prefix + text + '"></div></main>'
  const file = 'shows/index.html'
  const offset = prefix.length
  const { rules, issues } = parseStyles(text, { file, kind: 'inline', document, offset })
  assert.deepEqual(issues, [])
  assert.equal(rules.length, 1)
  const [rule] = rules
  assert.equal(rule.selector, 'style')
  assert.deepEqual(rule.selectors, [])
  assert.deepEqual(rule.conditions, [])
  assert.deepEqual(rule.source, { file, line: 2, column: 16, start: offset, end: offset + text.length })
  assert.deepEqual(rule.declarations.map(({ property, value, important, source }) =>
    [property, value, important, source.file, source.line, source.column, document.slice(source.start, source.end)]), [
    ['--Accent', 'teal', false, file, 2, 18, '--Accent: teal;'],
    ['color', 'var(--Accent)', true, file, 3, 3, 'color: var(--Accent) ! IMPORTANT;'],
    ['color', 'blue', false, file, 3, 37, 'color: blue'],
  ])
})

test('embedded rules retain grouped selectors, specificity and the enclosing queries in order', () => {
  const selector = 'button:is(.save, #pin), :where(.list) [data-key="a,b"]:hover, .a\\:b:not(.muted)'
  const ruleText = selector + ' { padding: 1.2em; color: var(--a, rgb(1, 2, 3)) }'
  const text = '@media (width < 40em) {\n@supports (display: grid) {\n  ' + ruleText + '\n} }\na { color: green }'
  const document = '<!doctype html>\n<style>' + text + '</style>'
  const { rules, issues } = parseStyles(text, { file: 'index.html', kind: 'embedded', offset: document.indexOf(text), document })
  assert.deepEqual(issues, [])
  assert.equal(rules.length, 2)
  const [rule, other] = rules
  assert.equal(rule.selector, selector)
  assert.deepEqual(rule.selectors, [
    { text: 'button:is(.save, #pin)', specificity: [1, 0, 1] },
    { text: ':where(.list) [data-key="a,b"]:hover', specificity: [0, 2, 0] },
    { text: '.a\\:b:not(.muted)', specificity: [0, 2, 0] },
  ])
  assert.deepEqual(rule.conditions, [
    { type: 'media', query: '(width < 40em)' }, { type: 'supports', query: '(display: grid)' },
  ])
  assert.deepEqual(other.conditions, [])
  const { source } = rule
  assert.equal(source.line, 4)
  assert.equal(source.column, 3)
  assert.equal(document.slice(source.start, source.end), ruleText)
  const color = rule.declarations[1]
  assert.equal(color.value, 'var(--a, rgb(1, 2, 3))')
  assert.equal(document.slice(color.source.start, color.source.end), 'color: var(--a, rgb(1, 2, 3))')
})

test('linked CSS uses local source offsets even with a BOM and source map annotation', () => {
  const css = '\uFEFF.a { background: url("a;b.svg"); }\r\n/*# sourceMappingURL=data:application/json,invalid */'
  const { rules, issues } = parseStyles(css, linked)
  assert.deepEqual(issues, [])
  assert.deepEqual(rules[0].source, { file: linked.file, start: 1, end: css.indexOf('\r'), line: 1, column: 2 })
  const { source } = rules[0].declarations[0]
  assert.equal(css.slice(source.start, source.end), 'background: url("a;b.svg");')
})

test('pseudo-elements do not contribute to an element, including in a mixed list', () => {
  const { rules, issues } = parseStyles(`
    .card:before { content: "A" }
    .card::after, .card:has(> button) { COLOR: blue }
  `, linked)
  assert.deepEqual(issues, [])
  assert.equal(rules.length, 1)
  assert.deepEqual(rules[0].selectors, [{ text: '.card:has(> button)', specificity: [0, 1, 1] }])
  assert.equal(rules[0].declarations[0].property, 'color')
})

test('unsupported at-rules, nesting and selectors never escape into the ordinary cascade', () => {
  const { rules, issues } = parseStyles(`
    @import "another.css";
    @layer theme { .save { color: red } }
    .card { & .save { color: green } }
    .save::before { content: "+" }
    & .save { color: yellow }
    .save { color: blue }
  `, linked)
  assert.deepEqual(rules.map(r => r.selector), ['.save'])
  assert.match(issues.join(' '), /@import/)
  assert.match(issues.join(' '), /@layer/)
  assert.match(issues.join(' '), /nest/i)
})

test('invalid CSS, non-declarations in attributes and stale source ranges fail closed', () => {
  for (const [text, options] of [
    ['.a { color: red } .b { color: blue', linked],
    ['.a { color: red }', { file: 'page.html', kind: 'inline' }],
    ['\uFEFF.a { color: red }', { file: 'page.html', kind: 'embedded' }],
    ['color: red', { file: 'page.html', kind: 'inline', document: 'color: tan' }],
    ['.a, { color: red }', linked],
    ['.a, [id=] { color:red }', linked],
    ['.a, # { color:red }', linked],
  ]) {
    const { rules, issues } = parseStyles(text, options)
    assert.deepEqual(rules, [])
    assert.ok(issues.length)
  }
})

test('inspection has finite size, nesting and selector limits', () => {
  for (const text of [
    ' '.repeat(1024 * 1024 + 1),
    '@media all {'.repeat(40) + 'a{color:red}' + '}'.repeat(40),
    ':is('.repeat(1024) + 'a' + ')'.repeat(1024) + '{color:red}',
    '@media (' + 'x'.repeat(990) + '){' + 'a{color:red}'.repeat(1200) + '}',
    '.a{color:red}'.repeat(12000),
  ]) {
    const { rules, issues } = parseStyles(text, linked)
    assert.deepEqual(rules, [])
    assert.ok(issues.length)
  }
})
