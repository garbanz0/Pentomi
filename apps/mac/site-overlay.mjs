import { compare, conditionsMatch, physicalProperty, specificity } from './site-trace.mjs'

// Only these longhands may reach the element. Never apply stylesheet text,
// shorthands, custom properties, font families or any image-bearing property.
const supported = [
  /^(?:background-color|color|opacity|box-shadow|text-shadow)$/,
  /^(?:font-size|font-weight|line-height|letter-spacing|word-spacing|text-align|text-decoration-color)$/,
  /^(?:min-|max-)?(?:width|height)$/,
  /^(?:row|column)-gap$/,
  /^(?:padding|margin)-(?:top|right|bottom|left)$/,
  /^border-(?:top|right|bottom|left)-(?:color|style|width)$/,
  /^border-(?:top|bottom)-(?:left|right)-radius$/,
  /^outline-(?:color|style|width|offset)$/,
]
const functions = new Set([
  'rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix',
  'calc', 'min', 'max', 'clamp',
])
function safe(property, value) {
  return supported.some(pattern => pattern.test(property)) && value.length <= 4096 && /^[a-z0-9 #.,%()+*/-]+$/i.test(value) &&
    [...value.matchAll(/([a-z-]+)\(/ig)].every(([, name]) => functions.has(name.toLowerCase()))
}

// A background or border shorthand also resets its image longhands. When a
// shorthand is added or removed, ignore only default resets on a plain box.
const defaults = document.createElement('span').style
defaults.cssText = 'background: transparent; border: none'
function resets(property, before, after, computed) {
  const value = defaults.getPropertyValue(property)
  if (!value || (before ?? value) !== value || (after ?? value) !== value) return false
  return /^background-(?!color)/.test(property) && computed.backgroundImage === 'none' ||
    property.startsWith('border-image-') && computed.borderImageSource === 'none'
}

// Ask the browser to expand each declaration in isolation, then rank each
// physical longhand just as the source inspector does. A detached declaration
// does not load fonts, images or other stylesheet resources.
function winners(target, rules, computed, scratch) {
  const result = new Map()
  let count = 0
  let substitutions = 0
  // Resolve simple references against today's page without installing any
  // old custom properties. Cap repeated expansion of large live variables.
  function resolve(reference, name) {
    const token = computed.getPropertyValue(name).trim()
    substitutions += token.length + 1
    if (substitutions > 64 * 1024) throw Error()
    return token ? ' ' + token + ' ' : reference
  }
  for (const rule of rules) {
    if (!conditionsMatch(rule)) continue
    const inline = rule.kind === 'inline'
    const weight = inline ? [0, 0, 0] : specificity(target, rule)
    if (!weight) throw Error()
    for (const { property, value, important } of rule.declarations) {
      if (++count > 500 || property === 'all') throw Error()
      const rank = [Number(important), Number(inline), ...weight]
      scratch.cssText = ''
      scratch.setProperty(property, value.replace(/\bvar\(\s*(--[\w-]+)\s*\)/gi, resolve))
      if (!scratch.length) throw Error()
      for (const key of scratch) {
        const name = physicalProperty(key, computed)
        const previous = result.get(name)
        if (!previous || compare(rank, previous.rank) >= 0) {
          result.set(name, { rank, value: scratch.getPropertyValue(key), authored: value, important })
        }
      }
    }
  }
  return result
}

function frameFor(target, rules, liveRules, trace) {
  const computed = getComputedStyle(target)
  const scratch = document.createElement('span').style
  const then = winners(target, rules, computed, scratch)
  const now = winners(target, liveRules, computed, scratch)
  // Runtime matches such as [aria-pressed] and :hover can also be important.
  // An animation cannot supersede them. Never report a partial preview.
  const protectedKeys = new Set()
  for (const rule of trace?.rules ?? []) {
    for (const { property, value, important } of rule.declarations) {
      if (!important) continue
      scratch.cssText = ''
      scratch.setProperty(property, value)
      for (const key of scratch) protectedKeys.add(physicalProperty(key, computed))
    }
  }
  const frame = {}
  for (const key of new Set([...then.keys(), ...now.keys()])) {
    const old = then.get(key)
    const live = now.get(key)
    if (old?.value === live?.value && (old?.value || old?.authored === live?.authored)) continue
    if (resets(key, old?.value, live?.value, computed)) continue
    if (live?.important || protectedKeys.has(key)) {
      return { issue: 'A live !important rule for ' + key + ' blocks this preview.' }
    }
    // If the earlier design had no author declaration, show the underlying
    // browser or inherited value, including native form-control defaults.
    const value = old?.value ?? 'revert'
    if (!safe(key, value)) return { issue: 'This version changes ' + key + ', which cannot be previewed safely.' }
    frame[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value
  }
  return { frame }
}

// A paused Web Animation is bound to this node only. No attribute or sheet
// changes, no mutation listeners, and cloneNode never carries a preview away.
export function createOverlay(target, liveRules, trace) {
  let animation
  function clear() {
    animation?.cancel()
    animation = undefined
  }
  function preview(rules) {
    clear()
    try {
      if (!target.isConnected || target.getRootNode() !== document) throw Error()
      const { issue, frame } = frameFor(target, rules, liveRules, trace)
      if (issue) return issue
      if (!Object.keys(frame).length) return 'No active style changes for this element at this screen size.'
      const effect = new KeyframeEffect(target, [frame, frame], { duration: 1, fill: 'both' })
      animation = new Animation(effect)
      animation.currentTime = 0
      return ''
    } catch {
      clear()
      return 'This version could not be matched to the live element.'
    }
  }
  return { preview, clear }
}
