import { selectorSpecificity } from '@csstools/selector-specificity'
import postcss from 'postcss'
import selectorParser from 'postcss-selector-parser'

export function lineOffsets(document) {
  const starts = [0]
  for (const match of document.matchAll(/\r\n?|\n/g)) starts.push(match.index + match[0].length)
  return starts
}

function location(file, starts, start, end) {
  let low = 0
  let high = starts.length
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2)
    if (starts[middle] <= start) low = middle
    else high = middle
  }
  return { file, line: low + 1, column: start - starts[low] + 1, start, end }
}

// A comma in :is() or an attribute value doesn't split the selector list.
// The browser also checks the original list before matching individual arms.
export function splitSelectors(selector) {
  const list = selectorParser().astSync(selector, { maxInputLength: 4096, maxNestingDepth: 16 })
  // A recovered selector (for example, [foo=] becoming [foo]) is unsafe.
  if (list.trailingComma || list.nodes.length > 128 || list.toString() !== selector) throw Error()
  list.walk(node => {
    if (node.type === 'nesting' || node.namespace ||
        ((node.type === 'class' || node.type === 'id') && !node.value) ||
        (node.type === 'pseudo' && node.value.toLowerCase() === ':scope')) throw Error()
  })
  const selectors = []
  for (const arm of list.nodes) {
    const parts = arm.nodes.filter(node => node.type !== 'comment')
    if (!parts.length || parts[0].type === 'combinator' || parts.at(-1).type === 'combinator') throw Error()
    // Pseudo-elements do not style the selected element.
    if (parts.some(selectorParser.isPseudoElement)) continue
    const { a, b, c } = selectorSpecificity(arm)
    selectors.push({ text: arm.toString().trim(), specificity: [a, b, c] })
  }
  return selectors
}

// Read only the supplied text. Do not follow imports or source map annotations.
// All ranges address the original file in UTF-16 code units, end exclusive.
export function parseStyles(text, { file, kind, document = text, offset = 0, lineStarts } = {}) {
  const fail = issue => ({ rules: [], issues: [issue] })
  if (!['inline', 'embedded', 'linked'].includes(kind) || !file || typeof file !== 'string' ||
      typeof document !== 'string' || typeof text !== 'string' || !Number.isSafeInteger(offset) ||
      offset < 0 || !document.startsWith(text, offset) || offset > document.length || text.includes('\0')) {
    return fail('CSS source does not match the saved file.')
  }
  const limit = 'CSS is too large or complex to inspect.'
  if (Buffer.byteLength(text) > 1024 * 1024) return fail(limit)
  // PostCSS strips a leading byte order mark. Only a separate CSS file
  // loses it during browser decoding, never a string inside the HTML.
  if (text.startsWith('\uFFFE') || (kind !== 'linked' && text.startsWith('\uFEFF'))) {
    return fail('An unexpected byte order mark changes how this CSS is parsed.')
  }
  // Bound the parser's own allocation before more precise rule counts exist.
  let tokens = 0
  for (const _ of text.matchAll(/[{};]|\/\*/g)) if (++tokens > 24_000) return fail(limit)

  let root
  try { root = postcss.parse(text, { map: false }) }
  catch { return fail('Could not parse CSS. Check the stylesheet syntax.') }
  const starts = lineStarts ?? lineOffsets(document)
  const base = offset + Number(root.source.input.hasBOM)
  const source = node => location(file, starts, base + node.source.start.offset, base + node.source.end.offset)
  const issues = new Set()
  const rules = []
  let ruleCount = 0
  let selectorCount = 0
  let declarationCount = 0
  let queryLength = 0

  function declarations(nodes) {
    const values = []
    for (const node of nodes) {
      if (node.type === 'comment') continue
      if (node.type !== 'decl') {
        issues.add('Nested CSS rules cannot be traced.')
        return []
      }
      if (++declarationCount > 10_000) throw Error(limit)
      const range = source(node)
      // PostCSS can strip legacy * and _ prefixes from property names.
      if (!document.startsWith(node.prop, range.start) || node.prop === '--' ||
          !/^(?:-?[a-z]|--)[\w\u0080-\uFFFF-]*$/i.test(node.prop) ||
          (!node.value && !node.prop.startsWith('--'))) {
        issues.add('Some CSS declarations are invalid or unsupported.')
        continue
      }
      const property = node.prop.startsWith('--') ? node.prop : node.prop.toLowerCase()
      // PostCSS includes comments and whitespace around the colon in
      // "between". Never find the value by searching inside a declaration.
      const valueStart = range.start + node.prop.length + node.raws.between.length
      values.push({ property, value: node.raws.value?.raw ?? node.value, important: !!node.important, source: range, valueStart })
    }
    return values
  }

  function visit(nodes, conditions, conditionLength = 0) {
    for (const node of nodes) {
      if (node.type === 'comment') continue
      if (++ruleCount > 3000) throw Error(limit)
      if (node.type === 'atrule') {
        const type = node.name.toLowerCase()
        if (['font-face', 'charset', 'page', 'keyframes', '-webkit-keyframes', 'counter-style', 'property'].includes(type)) continue
        if (type === 'namespace') throw Error('Namespaced CSS cannot be traced.')
        if ((type === 'media' || type === 'supports') && node.nodes && node.params) {
          const query = node.raws.params?.raw ?? node.params
          if (conditions.length >= 8 || query.length > 1024) throw Error(limit)
          visit(node.nodes, [...conditions, { type, query }], conditionLength + query.length)
        } else {
          const name = ['import', 'layer', 'container', 'scope', 'media', 'supports'].includes(type) ? '@' + type : 'Some at-rules'
          issues.add(name + ' cannot be traced.')
        }
        continue
      }
      if (node.type !== 'rule') throw Error('Expected a CSS rule outside the style declaration.')
      const selector = node.raws.selector?.raw ?? node.selector
      let selectors
      try { selectors = splitSelectors(selector) }
      catch {
        issues.add('Some CSS selectors are invalid or unsupported.')
        continue
      }
      selectorCount += selectors.length
      if (selectorCount > 6000) throw Error(limit)
      if (!selectors.length) continue
      const values = declarations(node.nodes)
      if (!values.length) continue
      // JSON repeats the entire query chain for every enclosed rule.
      queryLength += conditionLength
      if (queryLength > 1024 * 1024) throw Error(limit)
      rules.push({ selector, selectors, conditions, declarations: values, source: source(node) })
    }
  }

  try {
    if (kind === 'inline') {
      const values = declarations(root.nodes)
      const range = location(file, starts, offset, offset + text.length)
      if (values.length) rules.push({ selector: 'style', selectors: [], conditions: [], declarations: values, source: range })
    } else visit(root.nodes, [])
  } catch (error) {
    return fail(error.message)
  }
  return { rules, issues: [...issues] }
}
