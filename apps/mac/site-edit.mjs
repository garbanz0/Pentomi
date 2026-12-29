import { lexer } from 'css-tree'
import { isDeepStrictEqual } from 'node:util'
import { parseStyles } from './site-css.mjs'
import { pageStyles } from './site-designs.mjs'

// Restores insert literal values only. In particular no old custom property,
// resource, string, escape, font family, HTML delimiter or CSS rule is copied.
const properties = [
  /^(?:background|background-color|color|opacity|box-shadow|text-shadow)$/,
  /^(?:font-size|font-weight|line-height|letter-spacing|word-spacing|text-align|text-decoration-color)$/,
  /^(?:min-|max-)?(?:width|height)$/,
  /^(?:(?:row|column)-)?gap$/,
  /^(?:padding|margin)(?:-(?:top|right|bottom|left))?$/,
  /^border(?:-(?:top|right|bottom|left))?(?:-(?:color|style|width))?$/,
  /^border(?:-(?:top|bottom)-(?:left|right))?-radius$/,
  /^outline(?:-(?:color|style|width|offset))?$/,
]
const functions = new Set([
  'rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix',
  'calc', 'min', 'max', 'clamp',
])

function literal({ property, value }) {
  if (typeof value !== 'string' || value.length > 1024 || !properties.some(pattern => pattern.test(property))) return
  // PostCSS may include trailing comments and spaces in the value. Leave
  // today's trivia where it is, and skip comments inside a compound value.
  const comment = value.indexOf('/*')
  if (comment >= 0) {
    if (value.slice(comment).replace(/\/\*[\s\S]*?\*\//g, '').trim()) return
    value = value.slice(0, comment)
  }
  value = value.trimEnd()
  if (!/^[a-z0-9 #.,%()+*/-]+$/i.test(value) || /^(?:revert|revert-layer)$/i.test(value)) return
  for (const [, name] of value.matchAll(/([a-z-]+)\(/ig)) if (!functions.has(name.toLowerCase())) return
  const grammar = property === 'background' ? 'background-color' : property
  if (lexer.matchProperty(grammar, value).matched) return value
}

// A repeated source slot is too ambiguous to restore by occurrence. Equal
// selectors inside different conditions remain independent.
function unique(items, identify) {
  const map = new Map()
  for (const item of items) {
    const key = identify(item)
    map.set(key, map.has(key) ? null : item)
  }
  return map
}
const context = rule => JSON.stringify([rule.kind, rule.file, rule.selector, rule.conditions])
const position = rule => JSON.stringify([rule.file, rule.line, rule.column])
const property = declaration => declaration.property

function replacement(rule, raw, index, saved, before) {
  const current = raw.declarations[index]
  if (!saved || saved.important !== current.important || saved.value === current.value) return
  const previous = literal(saved)
  const value = literal(current)
  if (!previous || !value || previous === value) return
  const { valueStart, source: { start, end, line, column } } = current
  if (end - start > 4096 || valueStart < start || valueStart + current.value.length > end ||
      !before.startsWith(current.value, valueStart)) return
  if (rule.kind === 'inline') {
    // Whitespace in a replacement could create a new HTML attribute.
    const quote = before[raw.source.start - 1]
    if ((quote !== '"' && quote !== "'") || before[raw.source.end] !== quote) return
  }
  const next = valueStart + value.length
  const from = before.slice(start, end)
  const to = before.slice(start, valueStart) + previous + before.slice(next, end)
  const after = before.slice(0, valueStart) + previous + before.slice(next)
  const expected = previous + current.value.slice(value.length)
  return { from, to, after, line, column, expected }
}

// An inline change can match or unmatch attribute selectors on the element
// or its neighbours. Never describe that as a single inline style change.
function unchangedMatches(before, after) {
  return before.length === after.length && before.every((element, i) => {
    const next = after[i]
    return next.key === element.key && next.rules.length === element.rules.length &&
      next.rules.every((rule, j) => rule.key === element.rules[j].key)
  })
}

function verified(element, check, rule, index, value) {
  return check?.rules.length === element.rules.length && check.rules.every((candidate, i) => {
    const original = element.rules[i]
    if (candidate.key !== original.key) return false
    const expected = original.declarations.map((entry, j) =>
      original === rule && j === index ? { ...entry, value } : entry)
    return isDeepStrictEqual(candidate.declarations, expected)
  })
}

export function planEdits({ file, line, column, live, earlier, read }) {
  // Only the current HTML and its actual local stylesheet links can cause a
  // read. Ignore stored coordinates, which can drift without a new version.
  const documents = new Map([[file, read(file)]])
  const sheets = new Map()
  const sources = new WeakMap()
  const protectedPaths = new Set()
  const snapshot = (path, after) => pageStyles(path === file ? after : documents.get(file), file, name => {
    if (path === name) return parseStyles(after, { file: name, kind: 'linked' })
    if (!documents.has(name)) documents.set(name, read(name))
    if (!sheets.has(name)) sheets.set(name, parseStyles(documents.get(name), { file: name, kind: 'linked' }))
    return sheets.get(name)
  }, sources, protectedPaths).elements
  const elements = snapshot()
  const element = elements.find(el => el.line === line && el.column === column)
  if (!element || element.rules.length !== live.rules.length || element.rules.some((rule, i) => {
    const recorded = live.rules[i]
    return rule.key !== recorded.key || context(rule) !== context(recorded) ||
      !isDeepStrictEqual(rule.declarations, recorded.declarations)
  })) return []

  const historical = unique(earlier.rules, context)
  const active = unique(element.rules, context)
  const positions = unique(element.rules, position)
  const choices = []
  let attempts = 0
  for (const rule of element.rules) {
    if (protectedPaths.has(rule.file)) continue
    const old = historical.get(context(rule))
    if (old?.key !== rule.key || !active.get(context(rule)) || !positions.get(position(rule))) continue
    const before = documents.get(rule.file)
    const current = unique(rule.declarations, property)
    const saved = unique(old.declarations, property)
    for (const [index, decl] of rule.declarations.entries()) {
      if (!current.get(decl.property)) continue
      const edit = replacement(rule, sources.get(rule), index, saved.get(decl.property), before)
      if (!edit) continue
      // Bound the number of full reparses for one review.
      if (++attempts > 8) return choices
      const next = snapshot(rule.file, edit.after)
      if (rule.kind === 'inline' && !unchangedMatches(elements, next)) continue
      if (!verified(element, next.find(el => el.key === element.key), rule, index, edit.expected)) continue
      const { file, kind, selector, conditions, line, column, key } = rule
      const { from, to, after } = edit
      choices.push({
        file, kind, selector, conditions, property: decl.property, before, after, from, to,
        line: edit.line, column: edit.column, ruleKey: key, ruleLine: line, ruleColumn: column,
      })
    }
  }
  return choices
}
