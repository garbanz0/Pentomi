import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parse } from 'parse5'
import { instrumentPage } from '../apps/mac/site-html.mjs'

const file = 'events/décembre/index.html'
const loader = 'http://127.0.0.1:4100/__pentomi/site-bind.js'

function page(html, path = file) {
  const output = instrumentPage(html, path, loader)
  const doc = parse(output.replace(/^\uFEFF/, ''))
  const elements = []
  function walk(node) {
    if (node.tagName) elements.push(node)
    for (const child of node.childNodes ?? []) walk(child)
  }
  walk(doc)
  const attr = (node, name) => node.attrs.find(a => a.name === name)?.value
  const binding = elements.find(node => attr(node, 'src')?.startsWith(loader + '#'))
  assert.deepEqual(binding.attrs.map(a => a.name), ['src'])
  const marker = attr(binding, 'src').slice(loader.length + 1)
  assert.match(marker, /^data-pentomi-[a-f0-9]+$/)
  const script = elements.find(node => attr(node, 'id') === marker)
  assert.equal(attr(script, 'type'), 'application/json')
  const data = JSON.parse(script.childNodes[0].value)
  assert.equal(data.marker, marker)
  assert.equal(data.file, path)
  const marked = elements.filter(node => attr(node, marker) !== undefined)
  assert.equal(marked.length, data.nodes.length)
  for (const node of marked) {
    const record = data.nodes[Number(attr(node, marker))]
    assert.equal(record.tag, node.tagName.toLowerCase())
    assert.equal(record.id, attr(node, 'id') ?? null)
    assert.equal(record.source.file, path)
  }
  return { ...data, output, elements, attr }
}

test('HTML maps explicit opening tags, including repeated nested targets and omitted wrappers', () => {
  const html = '\uFEFF<!doctype html>\r\n<table><tr><td>🎤<BUTTON ID=x>Save</BUTTON><td><BUTTON>Save</BUTTON></table>' +
    '<template><button>Later</button></template><img src=x/><svg viewBox="0 0 1 2"><path d="M1 0"/></svg>'
  const { nodes, issues, output, elements, attr } = page(html)
  assert.deepEqual(issues, [])
  assert.deepEqual(nodes.map(node => node.tag), ['table', 'tr', 'td', 'button', 'td', 'button', 'template', 'img', 'svg', 'path'])
  assert.ok(elements.some(node => node.tagName === 'tbody'))
  assert.equal(attr(elements.find(node => node.tagName === 'img'), 'src'), 'x/')
  assert.ok(output.startsWith('\uFEFF<!doctype html>'))
  assert.ok(output.includes('<button>Later</button>'))
  for (const [i, opening] of [[3, '<BUTTON ID=x>'], [5, '<BUTTON>'], [9, '<path d="M1 0"/>']]) {
    const start = html.indexOf(opening)
    assert.deepEqual(nodes[i].source, { file, start, end: start + opening.length, line: 2, column: start - html.indexOf('\n') })
  }
})

test('linked, embedded and inline CSS retain their original document offsets across line endings', () => {
  const html = '<link rel=icon href=icon.png><link rel="alternate StyleSheet" href="light.css?a&amp;b">' +
    '<style>\r\nbutton {\r\n  color: red;\r\n}</style>\r\n' +
    '<button STYLE = \'display: flex;\r\n color: blue !important\'>Go</button><b style=width:2em>Hi</b>'
  const { nodes, issues } = page(html)
  assert.deepEqual(issues, [])
  assert.equal(nodes[0].href, undefined)
  assert.equal(nodes[1].href, 'light.css?a&b')
  const embedded = nodes[2].embedded
  const inline = nodes[3].inline
  assert.equal(embedded.text, '\nbutton {\n  color: red;\n}')
  assert.equal(inline.text, 'display: flex;\n color: blue !important')
  for (const [declaration, text, line, column] of [
    [embedded.rules[0].declarations[0], 'color: red;', 3, 3],
    [inline.rules[0].declarations[1], 'color: blue !important', 6, 2],
    [nodes[4].inline.rules[0].declarations[0], 'width:2em', 6, html.split('\n')[5].indexOf('width') + 1],
  ]) {
    const start = html.indexOf(text)
    assert.deepEqual(declaration.source, { file, line, column, start, end: start + text.length })
  }
})

test('ambiguous HTML and decoded CSS never receive guessed declaration locations', () => {
  const html = '<body><body id=added><button id=a id=b>Go</button><i style="font: &quot;A&quot;">Hi</i>' +
    '<table><b><tr><td>In</td></tr>Out</table>'
  const { nodes, issues } = page(html)
  assert.match(issues.join(' '), /ambiguous/)
  assert.deepEqual(nodes.map(node => node.tag), ['i', 'table', 'tr', 'td'])
  assert.equal(nodes[0].inline.text, 'font: "A"')
  assert.deepEqual(nodes[0].inline.rules, [])
  assert.match(nodes[0].inline.issues[0], /decoding/)
})

test('the loader works with fragments and script-like source content stays inert', () => {
  const path = 'a</script><img src=x>/index.html'
  const html = 'Hello<script>const raw = "<p>Hi</p>"</script><style>p { --x: "</script><img src=x>"; }</style>'
  const { nodes, marker, output, elements } = page(html, path)
  assert.notEqual(page(html).marker, marker)
  assert.deepEqual(nodes.map(node => node.tag), ['script', 'style'])
  assert.equal(elements.some(node => node.tagName === 'img'), false)
  assert.equal(nodes[1].embedded.rules[0].declarations[0].value, '"</script><img src=x>"')
  assert.ok(output.includes('const raw = "<p>Hi</p>"'))
  assert.deepEqual(page('Just text').nodes, [])
})

test('the parser starts observing elements after the page policy and before body scripts', () => {
  const html = '<!doctype html><head><meta http-equiv="Content-Security-Policy" content="script-src \'self\'"></head>' +
    '<body><button>Go</button><script src="site.js"></script>'
  const { output } = page(html)
  assert.ok(output.indexOf('Content-Security-Policy') < output.indexOf(loader))
  assert.ok(output.indexOf(loader) < output.indexOf('<body'))
})

test('a late charset stays within the sniffing window and excessive markup falls back to the original page', () => {
  const prefix = '<!doctype html><html><head>' + ' '.repeat(970) + '<meta charset="utf-8">'
  const { output } = page(prefix + '</head><body>OK</body>')
  assert.ok(output.startsWith(prefix))
  const large = '<span></span>'.repeat(12_001)
  assert.equal(instrumentPage(large, file, loader), large)
  const unicode = '🎵'.repeat(262_145)
  assert.equal(instrumentPage(unicode, file, loader), unicode)
})
