import { excluded, rasterize } from './raster'
import { helperClass } from './useTimeline'
import { identity, readStyles, settings, visuals, watchGallery, type StyleKey } from './visuals'
import type { HistoryCounts } from '../recorder'

const marker = '[data-pentomi-file][data-pentomi-component]'
function target(node: HTMLElement): StyleKey {
  return { file: node.dataset.pentomiFile!, key: node.dataset.pentomiKey ?? node.dataset.pentomiComponent! }
}

function visible(node: HTMLElement) {
  if (document.hidden || !node.isConnected || !node.getClientRects().length) return false
  const rect = node.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 && rect.top < innerHeight && rect.bottom > 0 &&
    rect.left < innerWidth && rect.right > 0 &&
    (!node.checkVisibility || node.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
}

// Sonora's initial saves precede the first browser connection. Only the two
// bundled demo roots can be staged. Never insert a copy of a user's component.
async function example(node: HTMLElement, style: string, css: string) {
  if (!(node instanceof HTMLButtonElement || node instanceof HTMLImageElement)) return null
  const stage = document.createElement('div')
  stage.inert = true
  stage.setAttribute('aria-hidden', 'true')
  stage.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;contain:strict;overflow:hidden'
  // Tailwind's image preflight limits the sample to its parent's width.
  stage.style.width = innerWidth + 'px'
  stage.style.height = innerHeight + 'px'
  const sheet = document.createElement('style')
  sheet.textContent = css.replaceAll('data-pentomi-preview', 'data-pentomi-example')
  const sample = node.cloneNode(true) as HTMLElement
  for (const attr of sample.getAttributeNames()) if (attr.startsWith('data-pentomi-')) sample.removeAttribute(attr)
  sample.dataset.pentomiExample = ''
  sample.className = style
  if (sample instanceof HTMLImageElement) sample.style.width = node.offsetWidth + 'px'
  stage.append(sheet, sample)
  document.body.append(stage)
  try {
    if (sample instanceof HTMLImageElement) await sample.decode()
    return await rasterize(sample)
  } finally {
    stage.remove()
  }
}

async function capture(node: HTMLElement, demo: boolean, active: () => boolean) {
  const style = target(node)
  const id = node.dataset.pentomiSave
  const classes = node.getAttribute('class')
  const valid = () => active() && visible(node) && !excluded(node) && identity(target(node)) === identity(style) &&
    node.dataset.pentomiSave === id && node.getAttribute('class') === classes
  if (!valid()) return
  const [{ versions, css }, saved] = await Promise.all([readStyles(style), visuals(style, { type: 'list' })])
  const latest = versions.at(-1)
  const version = id ? versions.find(v => v.id === Number(id)) : latest
  if (!latest || !version || !valid()) return
  const expected = style.key.split('#')[3] ? helperClass(node, latest.className, version.className) : version.className
  if (expected === null || classes !== expected) return
  const existing = new Map(saved.map(row => [row.id, row.kind]))
  const kind = id ? 'recreated' : 'live'
  // A React save can start a colour or size transition. Never permanently
  // attribute an intermediate frame to the final design.
  const transitions = () => node.getAnimations({ subtree: true }).filter(animation =>
    animation instanceof CSSTransition && animation.playState === 'running')
  const running = transitions()
  if (running.length) {
    await Promise.race([Promise.allSettled(running.map(a => a.finished)), new Promise(r => setTimeout(r, 1500))])
    if (!valid() || transitions().length) return
  }
  if (!existing.get(version.id) || (kind === 'live' && existing.get(version.id) !== 'live')) {
    const image = await rasterize(node)
    if (image && valid()) await visuals(style, { type: 'capture', id: version.id, kind, image })
  }
  if (!demo || id || style.file !== 'src/Player.tsx') return
  const count = style.key === 'PlayButton' ? 3 : style.key === 'AlbumArt' ? 2 : 0
  for (const past of versions.slice(0, count)) {
    if (past === latest || existing.get(past.id) || !valid()) continue
    const image = await example(node, past.className, css)
    if (image && valid()) await visuals(style, { type: 'capture', id: past.id, kind: 'recreated', image })
  }
}

// A single visible instance represents a style branch. Dormant until opt-in.
// Wait for React and the recorder independently. Either can see the save first.
export function observeCaptures() {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return () => {}
  let demo = false
  let enabled = new Set<string>()
  let observing = false
  let disposed = false
  let ticket = 0
  let timer = 0
  // A single branch may have a live instance and a preview in view together.
  // Remember both so they cannot continuously invalidate each other.
  const attempted = new Map<string, Set<string>>()
  const observed = new Set<HTMLElement>()
  const inView = new Set<HTMLElement>()
  const pending = new Set<string>()
  const viewport = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const element = entry.target as HTMLElement
      if (entry.isIntersecting && observed.has(element)) inView.add(element)
      else if (inView.delete(element)) attempted.delete(identity(target(element)))
    }
    schedule()
  })
  function schedule() {
    if (observing && !timer) timer = window.setTimeout(scan, 130)
  }
  function scan() {
    timer = 0
    if (!observing || document.hidden) return
    for (const node of observed) {
      if (!node.isConnected || !node.matches(marker) || (!demo && !enabled.has(identity(target(node))))) {
        viewport.unobserve(node)
        observed.delete(node)
        if (inView.delete(node)) attempted.delete(identity(target(node)))
      }
    }
    for (const node of document.querySelectorAll<HTMLElement>(marker)) {
      if (observed.has(node) || (!demo && !enabled.has(identity(target(node))))) continue
      viewport.observe(node)
      observed.add(node)
    }
    for (const node of inView) {
      const key = identity(target(node))
      const token = JSON.stringify([node.dataset.pentomiLiteral ?? node.getAttribute('class'), node.dataset.pentomiSave])
      if (pending.has(key) || attempted.get(key)?.has(token) || !visible(node) || excluded(node)) continue
      if (pending.size >= 2) break
      pending.add(key)
      const attempts = attempted.get(key) ?? new Set<string>()
      attempts.add(token)
      attempted.set(key, attempts)
      const active = () => !disposed && inView.has(node) && attempted.get(key) === attempts
      // A missing image does not prevent code history or restore.
      void capture(node, demo, active).catch(() => {}).finally(() => {
        pending.delete(key)
        schedule()
      })
    }
  }
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes' && (record.target as Element).matches(marker)) schedule()
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (node instanceof Element && (node.matches(marker) || node.querySelector(marker))) schedule()
      }
    }
  })
  function loaded(event: Event) {
    if (!(event.target instanceof HTMLImageElement)) return
    const root = event.target.closest<HTMLElement>(marker)
    if (root) { attempted.delete(identity(target(root))); schedule() }
  }
  function visibility() {
    if (document.hidden) attempted.clear()
    else schedule()
  }
  function counts(changes: HistoryCounts) {
    for (const node of observed) {
      const style = target(node)
      if (Object.hasOwn(changes, style.file)) attempted.delete(identity(style))
    }
    schedule()
  }
  function stop() {
    observing = false
    observer.disconnect()
    viewport.disconnect()
    observed.clear()
    inView.clear()
    attempted.clear()
    document.removeEventListener('load', loaded, true)
    document.removeEventListener('visibilitychange', visibility)
    import.meta.hot?.off('pentomi:counts', counts)
  }
  async function refresh() {
    const current = ++ticket
    try {
      const options = await settings()
      if (disposed || current !== ticket) return
      stop()
      demo = options.demo
      enabled = new Set(options.enabled.map(identity))
      if (!demo && !enabled.size) return
      observing = true
      observer.observe(document.body, { subtree: true, childList: true, attributes: true,
        attributeFilter: ['class', 'data-pentomi-key', 'data-pentomi-file', 'data-pentomi-save'] })
      document.addEventListener('load', loaded, true)
      document.addEventListener('visibilitychange', visibility)
      import.meta.hot?.on('pentomi:counts', counts)
      schedule()
    } catch { if (current === ticket) stop() }
  }
  const unwatch = watchGallery(event => { if (event.settings) void refresh() })
  void refresh()
  return () => {
    disposed = true
    unwatch()
    stop()
    clearTimeout(timer)
  }
}
