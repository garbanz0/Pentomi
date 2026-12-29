import { randomBytes } from 'node:crypto'
import { parse } from 'parse5'
import { adapter } from 'parse5-htmlparser2-tree-adapter'
import { lineOffsets, parseStyles } from './site-css.mjs'

// Keep the HTML the browser sees intact except for temporary source markers
// and the inspector scripts. In particular, serialising parse5's tree would
// also serialise implied elements and change the original text and quoting.
function openingTags(document) {
  const tags = []
  const stack = [document]
  while (stack.length) {
    const node = stack.pop()
    const tag = node.sourceCodeLocation?.startTag
    if (tag) tags.push({ node, tag })
    // Template contents live in a separate fragment. Instances created by
    // scripts from that fragment have no unique document source.
    if (node.tagName !== 'template') for (const child of node.childNodes ?? []) stack.push(child)
  }
  return tags.sort((a, b) => a.tag.startOffset - b.tag.startOffset)
}

function styleSource(text, start, end, kind, options) {
  const raw = options.document.slice(start, end)
  // CRLF is normalised before tokenisation. Other transformations, such as
  // HTML character references, need their own offset map to be traceable.
  if (raw.replace(/\r\n?/g, '\n') !== text) {
    return { text, rules: [], issues: ['HTML decoding changed this style. Its declaration positions are uncertain.'] }
  }
  return { text, ...parseStyles(raw, { ...options, kind, offset: start }) }
}

function describe(node, tag, options) {
  const { file, document } = options
  const { startLine: line, startCol: column, startOffset: start, endOffset: end } = tag
  const attr = name => node.attributes.find(a => !a.prefix && a.name === name)?.value
  const entry = { tag: node.tagName.toLowerCase(), id: attr('id') ?? null, source: { file, line, column, start, end } }
  if (tag.attrs?.style) {
    const range = tag.attrs.style
    const token = document.slice(range.startOffset, range.endOffset)
    const prefix = /^style[\t\n\f\r ]*=[\t\n\f\r ]*(["']?)/i.exec(token)
    const from = prefix ? range.startOffset + prefix[0].length : range.endOffset
    const to = prefix?.[1] ? range.endOffset - 1 : range.endOffset
    entry.inline = styleSource(attr('style'), from, to, 'inline', options)
  }
  if (entry.tag === 'style') {
    const text = node.childNodes.map(child => child.data ?? '').join('')
    const to = node.sourceCodeLocation.endTag?.startOffset ?? node.sourceCodeLocation.endOffset
    entry.embedded = styleSource(text, end, to, 'embedded', options)
  }
  if (entry.tag === 'link' && attr('rel')?.toLowerCase().split(/[\t\n\f\r ]+/).includes('stylesheet')) {
    entry.href = attr('href')
  }
  return entry
}

// The inspector and file recorder need the same explicit tags and CSS ranges.
// The tree adapter lets css-select match this very tree without reparsing it.
export function parsePage(html, file) {
  if (!html || Buffer.byteLength(html) > 1024 * 1024) return
  let openings = 0
  for (const _ of html.matchAll(/<[a-z]/gi)) if (++openings > 12_000) return
  const duplicates = []
  let incomplete = false
  // Browsers consume the BOM before parsing. A space preserves file offsets.
  const document = parse(html.replace(/^\uFEFF/, ' '), {
    treeAdapter: adapter,
    sourceCodeLocationInfo: true,
    onParseError(error) {
      if (error.code === 'duplicate-attribute') duplicates.push(error.startOffset)
      if (error.code.startsWith('eof-')) incomplete = true
    },
  })
  const root = document.childNodes.find(node => node.tagName === 'html')
  const head = root?.childNodes.find(node => node.tagName === 'head')
  if (!head) return

  const options = { file, document: html, lineStarts: lineOffsets(html) }
  const entries = []
  const issues = new Set()
  const tags = openingTags(document)
  let duplicate = 0
  for (const [index, { node, tag }] of tags.entries()) {
    const start = tag.startOffset
    while (duplicates[duplicate] < start) duplicate++
    // The parser can reconstruct several nodes from one start tag or
    // merge attributes from a second <body> into the first.
    if (tags[index - 1]?.tag.startOffset === start || tags[index + 1]?.tag.startOffset === start ||
        duplicates[duplicate] < tag.endOffset || Object.keys(tag.attrs ?? {}).length !== node.attributes.length) {
      issues.add('Some HTML tags have duplicate attributes or ambiguous source positions.')
      continue
    }
    entries.push({ node, record: describe(node, tag, options) })
  }
  return { document, root, head, entries, issues: [...issues], incomplete }
}

export function instrumentPage(html, file, inspectorURL, onDocument) {
  const parsed = parsePage(html, file)
  // Oversized inputs still preview as ordinary HTML.
  if (!parsed) return html
  const { document, root, head, entries, issues } = parsed

  // Insert in the head, after any charset and policy declarations. This
  // also works for omitted head/body tags and unclosed raw text elements.
  const metas = head.childNodes.filter(node => node.tagName === 'meta')
  const charset = metas.find(node => node.attributes.some(a =>
    a.name === 'charset' || (a.name === 'http-equiv' && a.value.toLowerCase() === 'content-type')))
  const charsetEnd = charset?.sourceCodeLocation?.startTag?.endOffset ?? 0
  let prefixBudget = 1024 - Buffer.byteLength(html.slice(0, charsetEnd))
  const doctype = document.childNodes.find(adapter.isDocumentTypeNode)
  const position = metas.at(-1)?.sourceCodeLocation?.startTag?.endOffset ?? head.sourceCodeLocation?.startTag?.endOffset ??
    root.sourceCodeLocation?.startTag?.endOffset ?? doctype?.sourceCodeLocation?.endOffset ?? Number(html.startsWith('\uFEFF'))
  const marker = 'data-pentomi-' + randomBytes(12).toString('hex')
  const nodes = []
  const edits = []
  for (const { record } of entries) {
    const { start, end } = record.source
    // Place the marker after the name. In <img src=x/> the slash belongs
    // to the unquoted value, whereas in <img src="x"/> it closes the tag.
    const name = /^<[a-z][^\t\n\f\r />]*/i.exec(html.slice(start, end))
    if (!name) continue
    const value = ` ${marker}="${nodes.length}"`
    // Keep the original encoding declaration within the first 1024 bytes.
    if (start < charsetEnd) {
      prefixBudget -= value.length
      if (prefixBudget < 0) continue
    }
    edits.push({ at: start + name[0].length, value })
    nodes.push(record)
  }
  const data = JSON.stringify({ marker, file, nodes, issues }).replaceAll('<', '\\u003c')
  if (Buffer.byteLength(data) > 6 * 1024 * 1024) return html
  onDocument?.(marker, entries)
  const src = inspectorURL.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
  edits.push({
    at: position,
    value: `<script type="application/json" id="${marker}">${data}</script><script src="${src}#${marker}"></script>`,
  })
  const parts = []
  let cursor = 0
  for (const { at, value } of edits.sort((a, b) => a.at - b.at)) {
    parts.push(html.slice(cursor, at), value)
    cursor = at
  }
  return parts.join('') + html.slice(cursor)
}
