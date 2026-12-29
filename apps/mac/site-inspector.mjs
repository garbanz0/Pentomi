import { createTracer } from './site-trace.mjs'
import { readTimeline, startRewind, verifyPreview } from './site-rewind.mjs'

// Only this fixed template uses HTML. File names, selectors, values and page
// content all go through textContent, including when displaying trace errors.
const mark = '<span class="mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span>'
const inspect = `<button class="inspect" type="button">
  <svg viewBox="0 0 18 18" aria-hidden="true">
    <path d="M2 5V3a1 1 0 0 1 1-1h2m3 0h2m3 0h1a1 1 0 0 1 1 1v2M2 8v2m0 3v1a1 1 0 0 0 1 1h2"/>
    <path d="m7 7 9 3-4 2-2 4z"/>
  </svg>Inspect
</button>`
const template = `
  <style>
    :host {
      all: initial !important; position: fixed !important; inset: 0 !important;
      z-index: 2147483647 !important; pointer-events: none !important; overflow: clip !important;
      direction: ltr !important; color-scheme: dark !important;
    }
    aside {
      --mint: #8cffc4; --muted: #b3c4bc; --line: #d6ffee1c;
      --mono: ui-monospace, 'SF Mono', Menlo, monospace;
      font: 500 13px/1.45 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      color: #f6fff9; text-align: left; letter-spacing: normal;
    }
    * { box-sizing: border-box }
    [hidden] { display: none !important }
    button, .row, .toolbar, .mark { display: flex; align-items: center; gap: 7px }
    button {
      flex: none; min-height: 32px; min-width: 32px; justify-content: center; padding: 0 9px;
      border-radius: 9px; border: none; color: #e0eee7; background: transparent;
      font: inherit; pointer-events: auto; cursor: pointer;
    }
    button:hover { background: #ffffff12; color: white }
    button:active { scale: .96 }
    button:focus-visible { outline: 2px solid var(--mint); outline-offset: 1px }
    svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5;
      stroke-linecap: round; stroke-linejoin: round }
    .inspect { background: #87ffc51c; color: var(--mint) }
    .inspect:hover { background: #87ffc52b; color: #bcffde }
    .mark { display: grid; grid-template-columns: repeat(2, 6px); gap: 1px; transform: skew(-9deg); margin-right: 3px }
    .mark i { background: var(--mint); border-radius: 1px; height: 6px }
    .mark i:nth-child(2) { opacity: .76 }
    .mark i:last-child { opacity: .51 }
    .toolbar, section {
      position: absolute; background: linear-gradient(150deg, #202724, #101413);
      box-shadow: inset 0 0 0 1px #bdffde2e, 0 6px 28px #0004, 0 2px 5px #0003;
      border-radius: 16px;
    }
    .toolbar {
      top: clamp(12px, 3vh, 36px); left: 50%; transform: translateX(-50%);
      padding: 6px 7px 6px 15px; white-space: nowrap;
    }
    .toolbar .inspect { margin-left: 7px }
    .idle { pointer-events: auto }
    .idle[data-bottom=true] { top: auto; bottom: max(12px, env(safe-area-inset-bottom)) }
    .idle[data-bottom=true] .notice { top: auto; bottom: calc(100% + 7px) }
    .idle[data-bottom=true] .dock svg { transform: rotate(180deg) }
    .dock { color: var(--muted); padding: 0 5px }
    .shortcut { color: var(--muted); padding: 0 6px; font-size: 15px }
    .shortcut[aria-checked=true] { color: var(--mint); background: #87ffc51c }
    .notice {
      position: absolute; left: 50%; top: calc(100% + 7px); transform: translateX(-50%);
      background: #15231f; box-shadow: 0 4px 18px #0003; border-radius: 12px; padding: 9px 12px;
      width: max-content; max-width: min(320px, 90vw); white-space: normal; pointer-events: none;
    }
    .notice:empty { display: none }
    .pick { top: auto; bottom: max(12px, env(safe-area-inset-bottom)) }
    .pick button { color: var(--mint) }
    .outline {
      position: absolute; border: 2px solid var(--mint);
      box-shadow: 0 0 0 1px #071b14bb, 0 0 18px #1ffa9e44;
    }
    .tag {
      position: absolute; width: max-content; max-width: calc(100% - 16px); overflow: hidden;
      white-space: nowrap; text-overflow: ellipsis; padding: 5px 9px; border-radius: 7px;
      font: 600 12px/16px var(--mono); color: var(--mint); background: #10281f;
    }
    section {
      top: 14px; right: 14px; display: flex; flex-direction: column; pointer-events: auto;
      max-height: min(680px, 100% - 28px); width: min(390px, 100% - 28px);
    }
    section[data-side=left] { right: auto; left: 14px }
    header { padding: 9px 8px 11px 16px; border-bottom: 1px solid var(--line) }
    h2 { font: inherit; font-weight: 600; margin: 0 auto 0 0; letter-spacing: -.02em }
    .close { padding: 0 }
    .target { margin-top: 9px; gap: 12px; justify-content: space-between }
    .target div { min-width: 0 }
    strong {
      display: block; font: 600 15px/1.4 var(--mono); color: var(--mint);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .parent { background: #ffffff0a; font-size: 12px }
    .history { margin-top: 10px; color: var(--muted); font-size: 12px; justify-content: space-between }
    .rewind { color: #0e3020; background: var(--mint); font-weight: 650; padding: 0 12px }
    .rewind:hover { color: #072718; background: #bcffde }
    .rewind:disabled { opacity: .64; cursor: progress }
    .sources { overflow: auto; overscroll-behavior: contain; overflow-wrap: anywhere; scrollbar-width: thin }
    article { padding: 13px 16px; border-bottom: 1px solid var(--line) }
    article:last-child { border: none }
    .selector { font: 600 13px/1.45 var(--mono); margin-right: auto }
    .matches { flex: none; color: var(--mint); font-size: 12px }
    button.matches { margin: -4px 0; background: #87ffc510; min-height: 28px }
    button.matches:hover, button.matches[aria-expanded=true] { background: #87ffc523 }
    button.matches::after {
      content: ''; border-right: 1.5px solid; border-bottom: 1.5px solid;
      width: 5px; height: 5px; transform: rotate(45deg) translate(-1px, -1px);
    }
    button.matches[aria-expanded=true]::after { transform: rotate(-135deg) translate(-1px, -1px) }
    .others { margin: 9px 0 12px; padding: 6px; border-radius: 10px; background: #07120f85 }
    .others p { margin: 1px 7px 3px; font-size: 11px; color: var(--muted) }
    .others button { width: 100%; font-size: 12px; padding: 0 7px; justify-content: space-between }
    .others button span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
    .others .location { margin: 0; max-width: 55% }
    .location, .computed, .offset, footer { font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums }
    .location { margin: 2px 0 0; overflow-wrap: anywhere }
    .target .location { overflow: hidden; white-space: nowrap; text-overflow: ellipsis }
    .declaration { margin-top: 9px; font: 12px/1.45 var(--mono) }
    .declaration .row { align-items: baseline }
    .offset { margin-left: auto; flex: none }
    .computed { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; margin: 1px 0 0 13px }
    .swatch { display: inline-block; width: 10px; height: 10px; vertical-align: -1px;
      border: 1px solid #ffffff54; border-radius: 3px; margin-right: 4px }
    .property { color: #a6d6ff }
    .status { width: 6px; height: 6px; border-radius: 50%; background: var(--mint); flex: none; display: inline-block }
    [data-active=false] .status, .overridden { background: #97a49e }
    [data-active=false] .value { text-decoration: line-through; color: var(--muted) }
    [data-active=null] .status, .uncertain { border-radius: 1px; background: #ffce88 }
    .issue, .empty { margin: 12px 16px; font-size: 12px }
    .issue { color: #ffdaab }
    footer { padding: 10px 16px; border-top: 1px solid var(--line); flex-wrap: wrap }
    footer .row { gap: 4px; margin-right: 3px }
    footer b { margin-left: auto; font-weight: 500 }
    @media (max-width: 760px) {
      section, section[data-side=left] { left: 50%; right: auto; transform: translateX(-50%); top: 8px;
        width: min(450px, 100% - 16px); max-height: clamp(max(210px, 46%), var(--space), 65%) }
      section[data-below=true] { top: auto; bottom: max(8px, env(safe-area-inset-bottom)) }
      button { min-height: 38px; min-width: 38px }
      button.matches { min-height: 32px }
      .target { margin-top: 5px }
    }
    @media (max-width: 360px) { .idle b { display: none } }
    @media print { aside { display: none } }
  </style>
  <aside aria-label="Pentomi">
    <div class="outline" hidden></div><div class="tag" aria-hidden="true" hidden></div>
    <div class="toolbar idle">${mark}<b>Pentomi</b>${inspect}
      <button class="shortcut" role="switch" type="button" aria-label="Use print shortcut" aria-checked="false"></button>
      <button class="dock" type="button"><svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4 5l4 4 4-4M3 13h10"/>
      </svg></button>
      <div class="notice" role="status"></div>
    </div>
    <div class="toolbar pick" hidden>${mark}<b role="status">Select an element</b><button type="button">Cancel</button></div>
    <section aria-label="Style sources" hidden>
      <header>
        <div class="row">${mark}<h2>Style sources</h2>${inspect}
          <button type="button" class="close" title="Close inspector (Esc)" aria-label="Close inspector">
            <svg viewBox="0 0 18 18" aria-hidden="true"><path d="m4 4 10 10M4 14 14 4"/></svg>
          </button>
        </div>
        <div class="row target">
          <div role="status"><strong></strong><p class="location"></p></div>
          <button class="parent" type="button" aria-label="Select parent">
            <svg viewBox="0 0 18 18" aria-hidden="true"><path d="M9 15V3m-5 5 5-5 5 5"/></svg>Parent
          </button>
        </div>
        <div class="row history" hidden>
          <span role="status"></span>
          <button type="button" class="rewind" hidden>
            <svg viewBox="0 0 18 18" aria-hidden="true">
              <path d="M2 3v5h5M2 8a7 7 0 1 1 1 5M9 5v4l3 2"/>
            </svg>Rewind
          </button>
        </div>
      </header>
      <div class="sources" tabindex="0"></div>
      <footer class="row">
        <span class="row"><i class="status"></i>Active</span>
        <span class="row"><i class="status overridden"></i>Overridden</span>
        <span class="row"><i class="status uncertain"></i>Uncertain</span>
        <b>Edits in Pentomi</b>
      </footer>
    </section>
  </aside>
`
const label = element => element.localName + (element.id ? '#' + element.id : [...element.classList].map(c => '.' + c).join(''))
const location = source => `${source.file}:${source.line}:${source.column}`

function part(type, className, text = '') {
  const node = document.createElement(type)
  node.className = className
  node.textContent = text
  return node
}

function declarationRow({ property, value, important, source, active, computed, overridden }) {
  const entry = part('div', 'declaration')
  entry.dataset.active = active
  const row = part('div', 'row')
  const status = part('i', 'status')
  status.title = overridden ? 'Partly active' : active === null ? 'Uncertain' : active ? 'Active' : 'Overridden'
  status.setAttribute('role', 'img')
  status.setAttribute('aria-label', status.title)
  const code = part('span', 'value')
  code.append(part('span', 'property', property), ': ' + value + (important ? ' !important' : ''))
  const offset = part('span', 'offset', source.line + ':' + source.column)
  offset.title = location(source)
  row.append(status, code, offset)
  entry.append(row)
  if (overridden) entry.append(part('div', 'computed', 'Overridden for ' + overridden.join(', ')))
  if (computed && computed !== value) {
    const line = part('div', 'computed', 'Computed ' + computed)
    if (/^rgba?\([\d,. ]+\)$/.test(computed)) {
      const swatch = part('i', 'swatch')
      swatch.style.backgroundColor = computed
      line.prepend(swatch)
    }
    entry.append(line)
  }
  return entry
}

export function mountInspector(page, nodes) {
  const trace = createTracer(page, nodes)
  const host = document.createElement('pentomi-inspector')
  const shadow = host.attachShadow({ mode: 'open' })
  shadow.innerHTML = template
  document.documentElement.append(host)
  const find = selector => shadow.querySelector(selector)
  const panel = find('section')
  const sources = find('.sources')
  const idle = find('.idle')
  const pick = find('.pick')
  const outline = find('.outline')
  const tag = find('.tag')
  const parent = find('.parent')
  const historyRow = find('.history')
  const historyText = find('.history span')
  const rewind = find('.rewind')
  const shortcut = find('.shortcut')
  const notice = find('.notice')
  const actions = new WeakMap()

  function otherMatches({ matches, others }, title, block) {
    if (matches === 1) return title.append(part('span', 'matches', '1 match'))
    const toggle = part('button', 'matches', matches + ' matches')
    const list = part('div', 'others')
    list.hidden = true
    toggle.setAttribute('aria-expanded', 'false')
    title.append(toggle)
    block.append(list)
    actions.set(toggle, () => {
      list.hidden = !list.hidden
      toggle.setAttribute('aria-expanded', String(!list.hidden))
      list.replaceChildren()
      if (list.hidden) return
      list.append(part('p', '', 'Others on this page'))
      for (const { element, source } of others) {
        const name = element.getAttribute('aria-label') || element.getAttribute('title') || label(element)
        const path = source ? location(source) : 'Source unavailable'
        const button = part('button', '')
        button.setAttribute('aria-label', 'Inspect ' + name)
        button.title = name + ' · ' + path
        button.append(part('span', '', name), part('span', 'location', path))
        actions.set(button, () => {
          if (!element.isConnected) return button.replaceChildren('Element removed')
          element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
          select(element)
        })
        list.append(button)
      }
      const rest = matches - 1 - others.length
      if (rest > 0) list.append(part('p', '', rest + ' more'))
    })
  }

  function showTrace({ source, issues, rules }) {
    const path = find('.target .location')
    path.textContent = path.title = source ? location(source) : 'Source unavailable'
    sources.replaceChildren()
    for (const issue of issues) sources.append(part('p', 'issue', issue))
    if (source && !rules.length) sources.append(part('p', 'empty', 'No matching local style declarations.'))
    for (const rule of rules) {
      const block = part('article', 'rule')
      const title = part('div', 'row')
      title.append(part('span', 'selector', rule.selector))
      const kind = { inline: 'Inline', embedded: 'Embedded', linked: 'Linked' }[rule.kind]
      block.append(title, part('p', 'location', location(rule.source) + ' · ' + kind))
      for (const { type, query } of rule.conditions) block.append(part('p', 'location', '@' + type + ' ' + query))
      otherMatches(rule, title, block)
      for (const declaration of rule.declarations) block.append(declarationRow(declaration))
      sources.append(block)
    }
  }

  let selected
  let frame
  let request = 0
  let disposeDial
  let previousFocus
  let pointer
  let noticeTimer

  function announce(message) {
    clearTimeout(noticeTimer)
    notice.textContent = message ?? ''
    if (message) noticeTimer = setTimeout(() => { notice.textContent = '' }, 4500)
  }

  const mac = /Mac|iPhone|iPad/.test(navigator.platform)
  const keys = mac ? '⌘ P' : 'Ctrl P'
  const preference = 'pentomi:print-shortcut'
  const dock = find('.dock')
  const placement = 'pentomi:toolbar-bottom'
  function move(bottom) {
    idle.dataset.bottom = String(bottom)
    dock.title = bottom ? 'Move toolbar up' : 'Move toolbar down'
    dock.setAttribute('aria-label', dock.title)
  }
  try { move(sessionStorage.getItem(placement) === 'true') } catch { move(false) }
  actions.set(dock, () => {
    move(idle.dataset.bottom !== 'true')
    try { sessionStorage.setItem(placement, idle.dataset.bottom) } catch { /* Current document only. */ }
  })
  let enabled = false
  try { enabled = localStorage.getItem(preference) === 'on' } catch { /* Session only. */ }
  function updateShortcut() {
    shortcut.textContent = enabled ? keys : mac ? '⌘' : 'Ctrl'
    shortcut.title = enabled ? 'Turn off ' + keys + ' for rewind' : 'Use ' + keys + ' for rewind in place of Print'
    shortcut.setAttribute('aria-checked', String(enabled))
  }
  updateShortcut()
  actions.set(shortcut, () => {
    enabled = !enabled
    updateShortcut()
    try { localStorage.setItem(preference, enabled ? 'on' : 'off') } catch { /* Session only. */ }
    announce(enabled ? 'Hover an element and press ' + keys + ' to rewind. This replaces Print here.' : keys + ' prints again.')
  })

  // Track one box while visible, including transforms that do not fire resize.
  function highlight(target) {
    cancelAnimationFrame(frame)
    outline.hidden = tag.hidden = !target
    if (!target) return
    tag.textContent = label(target)
    let last
    function draw() {
      if (!target.isConnected) return selected ? closeInspector() : highlight(null)
      const { x, y, width, height } = target.getBoundingClientRect()
      const box = [x, y, width, height, innerWidth, innerHeight].join()
      if (last !== box) {
        last = box
        const radius = parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0
        Object.assign(outline.style, {
          left: x - 4 + 'px', top: y - 4 + 'px', width: width + 8 + 'px', height: height + 8 + 'px',
          borderRadius: radius + 4 + 'px',
        })
        tag.style.left = Math.max(8, Math.min(innerWidth - tag.offsetWidth - 8, x - 4)) + 'px'
        const panelAbove = selected && innerWidth <= 760 && panel.dataset.below === 'false'
        const below = y <= 38 || (panelAbove && y + height + 39 < innerHeight)
        tag.style.top = (below ? Math.min(y + height + 9, innerHeight - 34) : y - 35) + 'px'
      }
      frame = requestAnimationFrame(draw)
    }
    draw()
  }

  function switchView(view) {
    request++
    disposeDial?.()
    disposeDial = undefined
    selected = null
    highlight(null)
    announce()
    actions.delete(rewind)
    historyRow.hidden = rewind.hidden = true
    for (const control of [idle, pick, panel]) control.hidden = control !== view
    sources.replaceChildren()
    if (view && view !== idle) view.querySelector('button').focus({ preventScroll: true })
  }

  function closeInspector(message) {
    switchView(idle)
    announce(message)
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
    previousFocus = undefined
  }

  async function select(target, direct = false) {
    const origin = pointer
    switchView(panel)
    const current = request
    selected = target
    const box = target.getBoundingClientRect()
    panel.dataset.side = box.left + box.width / 2 > innerWidth / 2 ? 'left' : 'right'
    const below = box.top + box.height / 2 < innerHeight / 2
    panel.dataset.below = below
    panel.style.setProperty('--space', (below ? innerHeight - box.bottom : box.top) - 18 + 'px')
    const title = find('strong')
    title.textContent = title.title = label(target)
    parent.hidden = !target.parentElement
    parent.title = target.parentElement ? 'Select ' + label(target.parentElement) : ''
    find('.target .location').textContent = 'Tracing styles…'
    highlight(target)
    try {
      const result = await trace(target)
      if (current !== request) return
      showTrace(result)
      if (!result.source || result.issues.length) return
      const history = await readTimeline(page, result.source)
      if (current !== request) return
      historyRow.hidden = false
      if (history.message) {
        historyText.textContent = history.message
        return
      }
      historyText.textContent = (history.truncated ? 'Latest ' : '') + history.versions.length + ' versions · Turn the dial'
      rewind.hidden = rewind.disabled = false
      async function openDial() {
        rewind.disabled = true
        const traceResult = await verifyPreview(page, trace, target, history.versions.at(-1).rules)
        if (current !== request) return
        if (!traceResult) {
          historyText.textContent = 'Styles changed or unavailable. Reload the preview.'
          rewind.hidden = true
          return
        }
        switchView(null)
        try {
          disposeDial = startRewind({
            shadow, page, target, origin, history, traceResult, label: label(target),
            close: closeInspector, inspect: () => select(target),
          })
        } catch { closeInspector('Could not open the dial. Reload the preview.') }
      }
      actions.set(rewind, openDial)
      if (direct) await openDial()
    } catch {
      if (current === request) showTrace({ source: null, issues: ['Could not trace styles. Reload the preview and try again.'], rules: [] })
    }
  }

  for (const button of shadow.querySelectorAll('.inspect')) actions.set(button, () => switchView(pick))
  actions.set(find('.close'), closeInspector)
  actions.set(find('.pick button'), closeInspector)
  actions.set(parent, () => { if (selected?.parentElement) select(selected.parentElement) })

  // Keep delegated page handlers out of the inspector. Consume the whole
  // picking gesture before focus, navigation, a form action or a site click.
  function intercept(event) {
    if (event.target === host) {
      if (disposeDial) return
      if (event.type === 'pointerdown' && !idle.hidden && document.activeElement !== host) {
        previousFocus = document.activeElement
      }
      event.stopImmediatePropagation()
      if (event.type !== 'click') return
      const button = event.composedPath().find(node => actions.has(node))
      actions.get(button)?.()
      return
    }
    if (!idle.hidden) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if ((event.type === 'click' || event.type === 'keydown') && event.target instanceof Element) select(event.target)
  }
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick']) {
    window.addEventListener(type, intercept, true)
    shadow.addEventListener(type, event => event.stopPropagation())
  }
  window.addEventListener('pointermove', event => { pointer = { x: event.clientX, y: event.clientY } }, true)
  document.addEventListener('pointerleave', () => { pointer = undefined })
  window.addEventListener('pagehide', () => { if (idle.hidden) closeInspector() })
  window.addEventListener('focusin', event => {
    if (!idle.hidden && event.target === host && event.relatedTarget) previousFocus = event.relatedTarget
  })
  window.addEventListener('pointerover', event => {
    if (!pick.hidden) highlight(event.target === host || !(event.target instanceof Element) ? null : event.target)
  }, true)
  shadow.addEventListener('keydown', event => event.stopPropagation())
  shadow.addEventListener('keyup', event => event.stopPropagation())
  window.addEventListener('keydown', event => {
    if (idle.hidden && event.key === 'Escape') {
      event.preventDefault()
      event.stopImmediatePropagation()
      closeInspector()
      return
    }
    const print = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
    if (enabled && print && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'p' &&
        !event.isComposing && !event.defaultPrevented) {
      if (event.target.closest?.('input, textarea, select, [contenteditable]')) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.repeat) return
      if (idle.hidden) return closeInspector()
      if (document.activeElement !== host) previousFocus = document.activeElement
      const target = pointer ? document.elementFromPoint(pointer.x, pointer.y) : document.activeElement
      if (!target || target === host) switchView(pick)
      else select(target, true)
    } else if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) intercept(event)
  }, true)
}
