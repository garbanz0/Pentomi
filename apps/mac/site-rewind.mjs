import { createDial } from './site-dial.mjs'
import { createOverlay } from './site-overlay.mjs'
import { conditionsMatch, watchSheets } from './site-trace.mjs'

// Resolve against the inspector module. The site can have its own <base>.
// Only the current page and the position of a parser-bound tag are sent.
async function timeline(page, source) {
  const url = new URL('./timeline', import.meta.url)
  if (source) {
    url.searchParams.set('line', source.line)
    url.searchParams.set('column', source.column)
  }
  const response = await fetch(url, {
    method: source ? 'GET' : 'HEAD', headers: { 'X-Pentomi-Page': page.marker },
    mode: 'same-origin', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(3000),
  })
  if (!response.ok) throw Error()
  if (source) return response.json()
}

export async function readTimeline(page, source) {
  try {
    const history = await timeline(page, source)
    if (history.truncated && history.versions.length < 2) {
      return { message: 'These styles exceed the dial limit. Browse their history in the Mac app.' }
    }
    if (!history.versions.length) return { message: 'No recorded styles for this element.' }
    if (history.versions.length === 1) {
      return { message: 'One version. Save a style change and reload to rewind.' }
    }
    return history
  } catch {
    return { message: 'History unavailable. Reload the preview to check for changes.' }
  }
}

// A source panel may have been open for a long time. Check the files and
// the live styles again before giving the dial control of the element.
export async function verifyPreview(page, trace, target, liveRules) {
  try {
    const [result] = await Promise.all([trace(target), timeline(page)])
    if (!result.source || result.issues.length || !target.isConnected) return
    // The page can remove a stylesheet or disable it after loading. Each
    // active recorded rule must still be present in the same author order.
    // The browser may additionally match runtime rules such as :hover.
    let index = result.rules.length
    for (const rule of liveRules) {
      if (!conditionsMatch(rule)) continue
      while (--index >= 0) {
        const live = result.rules[index]
        if (live.kind === rule.kind && live.source.file === rule.file && live.selector === rule.selector) break
      }
      if (index < 0) return
    }
    return result
  } catch { /* A stopped preview is stale too. */ }
}

// Estimates describe this viewport only. The app independently counts
// saved markup and always requires acknowledgement for shared rules.
function browserScope(target, live, earlier) {
  const saved = new Map(earlier.rules.map(rule => [rule.key, rule]))
  const scope = []
  for (const [index, rule] of live.rules.entries()) {
    const old = saved.get(rule.key)
    if (!old || !conditionsMatch(rule) || JSON.stringify(old.declarations) === JSON.stringify(rule.declarations)) continue
    if (rule.kind !== 'inline' && !target.matches(rule.selector)) continue
    const elements = rule.kind === 'inline' ? [target] : document.querySelectorAll(rule.selector)
    let matches = 0
    let visible = 0
    for (const el of elements) {
      if (el.localName === 'pentomi-inspector') continue
      matches++
      const box = el.getBoundingClientRect()
      if (!box.width || !box.height || box.bottom <= 0 || box.top >= innerHeight ||
          box.right <= 0 || box.left >= innerWidth) continue
      const style = getComputedStyle(el)
      if (style.visibility === 'visible' && style.opacity !== '0') visible++
    }
    if (matches) scope.push({ index, matches, visible })
  }
  return scope
}

export function startRewind({ page, target, history, traceResult, close, ...controls }) {
  const { versions } = history
  const last = versions.length - 1
  const overlay = createOverlay(target, versions[last].rules, traceResult)
  const sheetsUnchanged = watchSheets()
  const originalURL = location.href
  const stop = new AbortController()
  const { signal } = stop
  const changed = () => close('Source changed or unavailable. Reload the preview.')
  const cancel = () => close()

  // The overlay belongs to this particular node, even if the page replaces
  // it with an identical button, moves it or copies all its attributes.
  const observer = new MutationObserver(records => {
    if (!target.isConnected || records.some(record => record.type === 'attributes' ||
        Array.from(record.removedNodes).some(node => node.contains(target)))) cancel()
  })
  observer.observe(document, { subtree: true, childList: true })
  for (let node = target; node; node = node.parentElement) observer.observe(node, { attributes: true })
  for (const type of ['pagehide', 'popstate', 'hashchange', 'beforeprint']) window.addEventListener(type, cancel, { signal })
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancel() }, { signal })
  const queries = new Set()
  for (const version of versions) for (const { conditions } of version.rules) {
    for (const { type, query } of conditions) if (type === 'media') queries.add(query)
  }
  for (const query of queries) matchMedia(query).addEventListener('change', cancel, { signal })

  let timer
  async function poll() {
    if (location.href !== originalURL || !target.isConnected) return cancel()
    try {
      if (!sheetsUnchanged()) return changed()
      await timeline(page)
    }
    catch { if (!signal.aborted) changed(); return }
    if (!signal.aborted) timer = setTimeout(poll, 300)
  }
  timer = setTimeout(poll, 300)

  let removeDial
  function dispose() {
    stop.abort()
    clearTimeout(timer)
    observer.disconnect()
    overlay.clear()
    removeDial?.()
  }
  try {
    removeDial = createDial({
      ...controls, target, ...history, close: cancel,
      async review(index) {
        try {
          if (signal.aborted || !target.isConnected || !sheetsUnchanged() || originalURL !== location.href) return changed()
          const { line, column } = traceResult.source
          const scope = browserScope(target, versions[last], versions[index])
          const response = await fetch(new URL('./review', import.meta.url), {
            // WebKit otherwise serialises Origin as "null" for POSTs
            // from our no-referrer site. Keep the strict origin check.
            method: 'POST', mode: 'same-origin', referrerPolicy: 'same-origin', redirect: 'error', cache: 'no-store',
            headers: { 'Content-Type': 'application/json', 'X-Pentomi-Page': page.marker },
            body: JSON.stringify({ line, column, version: versions[index].id, scope }),
            signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
          })
          if (signal.aborted) return
          if (response.status === 202) return close('Review ready. Switch to Pentomi to choose one declaration and confirm.')
          if (response.status === 423) return 'Finish or cancel the open review in Pentomi first.'
          if (response.status === 422) return 'Preview only. No single declaration can be restored safely.'
          if (response.status === 409) return changed()
        } catch { /* A stopped preview cannot accept a request. */ }
        return 'Could not prepare the review. Check Pentomi and reload the preview.'
      },
      preview(index) {
        if (signal.aborted || !target.isConnected) return 'Selection unavailable.'
        if (index === last) {
          overlay.clear()
          return ''
        }
        return overlay.preview(versions[index].rules)
      },
    })
    return dispose
  } catch (error) {
    dispose()
    throw error
  }
}
