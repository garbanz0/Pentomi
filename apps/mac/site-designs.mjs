// Static source history is independent of the loaded tab. Never run page
// scripts, fetch remote links or use runtime state to identify an element.
import { createHash } from 'node:crypto'
import { compile } from 'css-select'
import { lexer } from 'css-tree'
import selectorParser from 'postcss-selector-parser'
import { parsePage } from './site-html.mjs'

function identities(entries) {
  const ids = new Set()
  const duplicates = new Set()
  const segments = new Map()
  for (const { record: { id } } of entries) {
    if (!id) continue
    if (ids.has(id)) duplicates.add(id)
    ids.add(id)
  }
  // An ID anchors the path across moves. For anonymous siblings, include
  // the group size so insertion/deletion won't reassign existing histories.
  function segment(node) {
    if (!segments.has(node)) {
      const siblings = node.parent.children.filter(child => child.tagName && !child.attribs.id)
      const counts = new Map()
      const seen = new Map()
      for (const { name } of siblings) counts.set(name, (counts.get(name) ?? 0) + 1)
      for (const sibling of siblings) {
        const tag = sibling.name
        const index = (seen.get(tag) ?? 0) + 1
        seen.set(tag, index)
        const count = counts.get(tag)
        segments.set(sibling, encodeURIComponent(tag) + (count > 1 ? '[' + index + '/' + count + ']' : ''))
      }
    }
    return segments.get(node)
  }
  return function keyFor(node) {
    const path = []
    while (node?.tagName) {
      if (path.length >= 128) throw Error()
      const id = node.attribs.id
      if (id) {
        if (duplicates.has(id)) return
        path.push(encodeURIComponent(node.name) + '#' + encodeURIComponent(id))
        break
      }
      path.push(segment(node))
      node = node.parent
    }
    const key = path.reverse().join('/')
    if (key.length > 2048) throw Error()
    return key
  }
}

function stylesheetPath(href, base) {
  // The synthetic origin only resolves relative paths. An explicit network
  // URL, even one naming that origin, is never a local source.
  if (/^\s*(?:[a-z][\w+.-]*:|[/\\]{2})/i.test(href)) return
  const url = new URL(href, base)
  if (url.origin !== 'https://site.invalid') return
  const parts = url.pathname.slice(1).split('/').map(decodeURIComponent)
  if (!/\.css$/i.test(parts.at(-1)) || parts.some(p => !p || p.startsWith('.') || /[\\/\x00-\x1f\x7f]/.test(p))) throw Error()
  return parts.join('/')
}

// Keep structural selectors. A query engine that treats :hover as false
// would otherwise decide that :not(:hover) always matches.
const structural = /^:(?:root|is|where|not|(?:first|last|only|nth|nth-last)-(?:child|of-type))$/i
export function staticSelector({ text }) {
  if (!text.includes(':')) return true
  const ast = selectorParser().astSync(text, { maxInputLength: 4096, maxNestingDepth: 16 })
  let supported = true
  ast.walkPseudos(pseudo => {
    if (!structural.test(pseudo.value)) supported = false
  })
  return supported
}

// PostCSS preserves authored text but also accepts incomplete values such
// as "color: #". Check known property grammars without resolving variables
// or fetching resources. Leave custom properties and substitutions intact.
function declaration({ property, value, important }) {
  if (!property.startsWith('-') && !/\b(?:var|env|attr)\(/i.test(value) &&
      lexer.getProperty(property) && !lexer.matchProperty(property, value).matched) {
    throw Error('Invalid declaration')
  }
  return { property, value, important }
}

function sourceRules(parsed, kind, file, scope, media, sources) {
  if (!parsed || parsed.issues.length) throw Error()
  const seen = new Map()
  return parsed.rules.map(rule => {
    const { selector, source: { line, column } } = rule
    const conditions = media ? [{ type: 'media', query: media }, ...rule.conditions] : rule.conditions
    // Equal selectors in separate contexts or repeated at the same level
    // need independent source slots, regardless of line shifts or values.
    const identity = JSON.stringify([kind, file, scope, selector, conditions])
    const occurrence = seen.get(identity) ?? 0
    seen.set(identity, occurrence + 1)
    const key = createHash('sha256').update(identity + occurrence).digest('hex')
    const declarations = rule.declarations.map(declaration)
    const design = { key, kind, file, selector, conditions, declarations, line, column }
    // Review uses the fresh parser ranges. They never become part of the
    // design signature or the stored history.
    sources?.set(design, rule)
    return design
  })
}

function extract(page, file, loadCss, sources, protectedPaths) {
  const { document, entries } = page
  const keyFor = identities(entries)
  const baseTag = entries.find(({ node }) => node.name === 'base' && node.attribs.href != null)
  const path = file.split('/').map(encodeURIComponent).join('/')
  const base = new URL(baseTag?.node.attribs.href ?? '', 'https://site.invalid/' + path)
  // Editing a local sheet can break another page's integrity check. Include
  // inactive and alternate sheets even when they have no current matches.
  if (protectedPaths) for (const { node, record } of entries) {
    if (record.href == null || !node.attribs.integrity?.trim()) continue
    const css = stylesheetPath(record.href, base)
    if (css) protectedPaths.add(css)
  }
  const targets = []
  const sheets = []
  for (const { node, record } of entries) {
    const { tag, id, source: { line, column } } = record
    if (record.embedded || record.href != null) {
      const { type, media, rel, disabled } = node.attribs
      if ((type && type.toLowerCase() !== 'text/css') || disabled != null || /(?:^|\s)alternate(?:\s|$)/i.test(rel)) continue
      if (sheets.length >= 32 || media?.length > 1024) throw Error()
      if (record.embedded) {
        const scope = keyFor(node)
        if (!scope) throw Error()
        sheets.push({ parsed: record.embedded, kind: 'embedded', file, scope, media })
      } else {
        const css = stylesheetPath(record.href, base)
        if (css) sheets.push({ parsed: loadCss(css), kind: 'linked', file: css, scope: '', media })
      }
    }
    if (['head', 'base', 'link', 'meta', 'title', 'script', 'style', 'template', 'noscript'].includes(tag)) continue
    const key = keyFor(node)
    if (!key) continue
    const names = (node.attribs.class || '').trim().split(/\s+/).filter(Boolean)
    const label = (tag + (id ? '#' + id : names.map(name => '.' + name).join(''))).slice(0, 128)
    const element = { key, label, line, column, rules: [] }
    targets.push({ node, element, inline: record.inline })
  }

  const options = { relativeSelector: false, quirksMode: document['x-mode'] === 'quirks' }
  let checks = 0
  let matches = 0
  for (const { parsed, kind, file: sheetFile, scope, media } of sheets) {
    const rules = sourceRules(parsed, kind, sheetFile, scope, media, sources)
    for (const [index, rule] of rules.entries()) {
      const selectors = parsed.rules[index].selectors.filter(staticSelector)
      if (!selectors.length) continue
      checks += selectors.length * targets.length
      if (checks > 4_000_000) throw Error()
      let test
      try { test = compile(selectors.map(s => s.text).join(', '), options) }
      catch { continue } // Unsupported selector syntax is outside static matching.
      for (const { node, element } of targets) {
        if (!test(node)) continue
        if (++matches > 50_000) throw Error()
        element.rules.push(rule)
      }
    }
  }
  const elements = []
  for (const { element, inline } of targets) {
    if (inline) element.rules.push(...sourceRules(inline, 'inline', file, element.key, undefined, sources))
    if (element.rules.length) elements.push(element)
  }
  return elements
}

export function pageStyles(html, file, loadCss, sources, protectedPaths) {
  try {
    const page = parsePage(html, file)
    if (!page || page.incomplete || page.issues.length) throw Error()
    return { elements: extract(page, file, loadCss, sources, protectedPaths), issues: [] }
  } catch {
    // Never replace a complete snapshot with a partially saved page or
    // sheet. The recorder will retry when the sources change again.
    return { elements: [], issues: ['Could not record this page and all its local styles.'] }
  }
}
