import { engrave, flare } from './engraving.mjs'
import { startTurn, STEP } from './turn.mjs'

// Reuse the React dial's artwork and turn physics without loading React on the site.
const template = `
  <style>
    .dial { position: absolute; inset: 0; outline: none }
    .dial .spotlight {
      position: absolute; box-shadow: 0 0 0 200vmax #040d0caa, 0 0 32px #0be48452;
      outline: 1px solid #8cffc4b8; outline-offset: 3px;
    }
    .dial .ring { position: absolute; translate: -50% -50% }
    .dial canvas { display: block; width: 100%; height: 100% }
    .dial .dial-grip { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none }
    .dial .dial-grip circle { stroke: transparent; pointer-events: stroke; cursor: grab }
    .dial .dial-grip[data-turning=true] circle { cursor: grabbing }
    .dial .dial-grip path { opacity: 0; stroke: #edfff3; stroke-width: 2; filter: drop-shadow(0 0 5px #04e078) }
    .dial .dial-grip:hover path, .dial .dial-grip[data-turning=true] path { opacity: 1 }
    .dial .controls {
      position: absolute; width: min(330px, 100% - 16px); padding: 7px 8px 8px;
      background: linear-gradient(150deg, #202724, #101413); border-radius: 17px;
      box-shadow: inset 0 0 0 1px #bdffde38, 0 8px 30px #0005, 0 2px 6px #0004;
      pointer-events: auto; user-select: none; max-height: calc(100% - 16px); overflow: auto;
    }
    .dial .name { flex: 1; min-width: 0; padding-left: 7px }
    .dial .name b { display: block; font: 600 13px/1.4 var(--mono); color: var(--mint);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
    .dial small { display: block; color: var(--muted); font-size: 11px }
    .dial .back { font-size: 12px; background: #ffffff0a }
    .dial .ticks { display: flex; justify-content: center; align-items: center; height: 32px }
    .dial .ticks button { position: relative; padding: 0; width: 34px; min-width: 0; min-height: 32px }
    .dial .ticks button + button::before {
      content: ''; position: absolute; right: calc(50% + 6px); width: 22px; height: 1px; background: #89ffd351;
    }
    .dial .ticks button::after { content: ''; border-radius: 50%; width: 7px; height: 7px; background: #81aa99 }
    .dial .ticks button:hover::after { background: #fff }
    .dial .ticks [aria-current=true]::after {
      background: var(--mint); box-shadow: 0 0 0 2px #155338, 0 0 0 3px var(--mint), 0 0 12px 3px #37fa9a;
    }
    .dial .scrubber { gap: 2px; font-variant-numeric: tabular-nums }
    .dial .readout { text-align: center; flex: 1; font-size: 12px }
    .dial button { min-height: 38px }
    .dial button.icon { padding: 0; width: 36px }
    .dial .compare { gap: 5px; color: var(--mint); background: #87ffc517; margin-left: 4px }
    .dial .compare small { color: inherit; font-size: 10px; opacity: .85 }
    .dial .compare[aria-pressed=true] { color: #0b2118; background: var(--mint) }
    .dial button[aria-disabled=true] { opacity: .5; cursor: default; background: transparent }
    .dial [role=alert]:not(:empty) { padding: 8px; color: #ffdaab; font-size: 12px; overflow-wrap: anywhere }
    .dial .review {
      width: 100%; margin-top: 7px; border-radius: 10px; background: var(--mint); color: #0a291d;
      font-weight: 650; min-height: 34px;
    }
    .dial .review:hover { background: #bdffdc }
    .dial .review:disabled { background: #ffffff0a; color: var(--muted); cursor: default }
    @media (max-width: 340px) { .dial .compare svg { display: none } }
  </style>
  <div class="spotlight"></div>
  <div class="ring">
    <canvas role="img" aria-description="Drag the ring or use the arrow keys to preview saves."></canvas>
    <svg class="dial-grip" aria-hidden="true" data-turning="false"><circle/><path/></svg>
  </div>
  <div class="controls">
    <div class="row">
      <div class="name"><b></b><small>Live preview</small></div>
      <button class="back" type="button">Style sources</button>
      <button class="icon exit" type="button" title="Close inspector (Esc)" aria-label="Close inspector">
        <svg viewBox="0 0 18 18" aria-hidden="true"><path d="m4 4 10 10M4 14 14 4"/></svg>
      </button>
    </div>
    <div class="ticks"></div>
    <div class="row scrubber" role="group" aria-label="Style history">
      <button class="icon older" type="button" aria-label="Older version" title="Older version (←)">
        <svg viewBox="0 0 18 18" aria-hidden="true"><path d="m11 4-5 5 5 5"/></svg>
      </button>
      <span class="readout" role="status" aria-atomic="true"><b></b><small></small></span>
      <button class="icon newer" type="button" aria-label="Newer version" title="Newer version (→)">
        <svg viewBox="0 0 18 18" aria-hidden="true"><path d="m7 4 5 5-5 5"/></svg>
      </button>
      <button class="compare" type="button" aria-label="Compare">
        <svg viewBox="0 0 18 18" aria-hidden="true"><rect x="2" y="3" width="14" height="12" rx="2"/><path d="M9 3v12"/></svg>
        <span>Compare<small>Hold Space</small></span>
      </button>
    </div>
    <div role="alert"></div>
    <button class="review" type="button" title="Choose one declaration and confirm in the Pentomi app">Review restore</button>
  </div>`

const clamp = (value, min, max) => Math.max(min, Math.min(value, max))
const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

function geometry(box, origin) {
  const half = Math.max(box.width, box.height) / 2
  const floating = half > Math.min(250, innerHeight * .4, innerWidth * .45)
  const x = box.left + box.width / 2
  const y = box.top + box.height / 2
  const room = Math.min(x, innerWidth - x, y, innerHeight - y)
  const radius = Math.floor(floating ? clamp(innerWidth / 2 - 32, 94, 130)
    : clamp(room - 24, 94, half + (innerWidth < 550 ? 77 : 101)))
  const cx = floating ? clamp(origin?.x ?? x, radius + 20, innerWidth - radius - 20) : x
  const cy = floating ? clamp(origin?.y ?? y, radius + 20, innerHeight - radius - 20) : y
  return { cx, cy, radius, floating }
}

export function createDial({ shadow, target, label, origin, versions, truncated, preview, review, close, inspect }) {
  const dial = document.createElement('div')
  dial.className = 'dial'
  dial.tabIndex = -1
  dial.setAttribute('role', 'dialog')
  dial.setAttribute('aria-label', 'Rewind styles')
  dial.setAttribute('aria-modal', 'true')
  dial.innerHTML = template
  const find = selector => dial.querySelector(selector)
  const name = find('.name b')
  name.title = name.textContent = label
  if (truncated) find('.name small').textContent = 'Recent saves only'
  const controls = find('.controls')
  const older = find('.older')
  const newer = find('.newer')
  const compare = find('.compare')
  const restore = find('.review')
  let requesting = false
  const last = versions.length - 1
  let index = last
  let comparing = ''
  let drag
  let error = ''
  const focus = () => dial.focus({ preventScroll: true })
  const ticks = Array.from({ length: Math.min(7, versions.length) }, () => {
    const tick = document.createElement('button')
    tick.type = 'button'
    tick.tabIndex = -1
    tick.onclick = () => select(Number(tick.dataset.index))
    find('.ticks').append(tick)
    return tick
  })

  function show() {
    const active = comparing ? last : index
    error = preview(active)
    const live = active === last || error
    const date = new Date(versions[index].saved)
    const status = find('.readout b')
    status.textContent = live ? 'Current' : `Version ${index + 1} of ${versions.length}`
    status.title = date.toLocaleString()
    find('.readout small').textContent = error ? `Version ${index + 1} unavailable`
      : comparing ? `vs. version ${index + 1}` : live ? 'Drag ring · ← →'
      : versions[index].git ? 'Git · ' + date.toLocaleDateString() : clock.format(date)
    find('[role=alert]').textContent = error
    restore.disabled = !!live || requesting
    older.setAttribute('aria-disabled', index === 0)
    newer.setAttribute('aria-disabled', index === last)
    compare.setAttribute('aria-disabled', index === last || !!error)
    compare.setAttribute('aria-pressed', !!comparing)
    compare.title = comparing ? 'Return to preview' : 'Compare with current style'
    const first = clamp(active - Math.floor(ticks.length / 2), 0, versions.length - ticks.length)
    ticks.forEach((tick, i) => {
      const number = i + first
      tick.dataset.index = number
      tick.title = `Version ${number + 1} · ${new Date(versions[number].saved).toLocaleString()}`
      tick.setAttribute('aria-label', tick.title)
      tick.setAttribute('aria-current', number === active)
    })
  }

  function select(next, mode = '') {
    endDrag()
    if (next < 0 || next > last) return
    index = next
    comparing = mode
    show()
    if (!shadow.activeElement?.matches('button:focus-visible')) focus()
  }
  find('.back').onclick = () => inspect()
  find('.exit').onclick = () => close()
  older.onclick = () => select(index - 1)
  newer.onclick = () => select(index + 1)
  compare.onclick = () => { if (index < last && !error) select(index, comparing ? '' : 'toggle') }
  restore.onclick = async () => {
    if (restore.disabled || requesting) return
    requesting = restore.disabled = true
    restore.textContent = 'Preparing review…'
    const issue = await review(index)
    requesting = false
    restore.textContent = 'Review restore'
    restore.disabled = index === last || !!comparing || !!error
    if (issue) find('[role=alert]').textContent = issue
  }

  const listeners = new AbortController()
  const { signal } = listeners
  dial.onkeydown = event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return
    if (event.key === 'Tab') {
      event.preventDefault()
      const buttons = [find('.back'), find('.exit'), older, newer, compare]
      if (!restore.disabled) buttons.push(restore)
      const current = buttons.indexOf(event.target)
      const next = event.shiftKey ? (current <= 0 ? buttons.length - 1 : current - 1) : (current + 1) % buttons.length
      buttons[next].focus()
    } else if (event.key === ' ' && event.target === dial) {
      event.preventDefault()
      if (!event.repeat && !comparing && index < last && !error) select(index, 'held')
    } else {
      const steps = { ArrowLeft: index - 1, ArrowUp: index - 1, ArrowRight: index + 1, ArrowDown: index + 1, Home: 0, End: last }
      if (!Object.hasOwn(steps, event.key)) return
      event.preventDefault()
      select(steps[event.key])
    }
  }
  function release() {
    endDrag()
    if (comparing === 'held') {
      comparing = ''
      show()
    }
  }
  window.addEventListener('blur', release, { signal })
  window.addEventListener('keyup', event => {
    if (event.key !== ' ' || comparing !== 'held') return
    event.preventDefault()
    event.stopImmediatePropagation()
    release()
  }, { capture: true, signal })
  let distance = 0
  let time = 0
  window.addEventListener('wheel', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return
    event.preventDefault()
    event.stopImmediatePropagation()
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
    if (event.timeStamp - time > 160 || distance * delta < 0) distance = 0
    time = event.timeStamp
    distance += event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? delta : Math.sign(delta) * 48
    if (Math.abs(distance) >= 48) {
      select(index + Math.sign(distance))
      distance = 0
    }
  }, { capture: true, passive: false, signal })

  const ring = find('.ring')
  const grip = find('.dial-grip')
  const circle = find('circle')
  const glint = find('path')
  const spot = find('.spotlight')
  const canvas = find('canvas')
  canvas.setAttribute('aria-label', 'Time dial for ' + label)
  const c = canvas.getContext('2d')
  let center
  function endDrag() {
    if (!drag) return
    if (circle.hasPointerCapture(drag.id)) circle.releasePointerCapture(drag.id)
    grip.dataset.turning = 'false'
    drag = null
  }
  circle.onpointerdown = event => {
    if (drag || !event.isPrimary || event.button !== 0) return
    event.preventDefault()
    circle.setPointerCapture(event.pointerId)
    if (comparing) select(index)
    focus()
    started = -Infinity
    const { cx, cy, radius } = center
    const turn = startTurn(cx, cy, radius, event.clientX, event.clientY, index, last)
    drag = { id: event.pointerId, position: index, turn }
    grip.dataset.turning = 'true'
  }
  circle.onpointermove = event => {
    const angle = Math.atan2(event.clientY - center.cy, event.clientX - center.cx)
    glint.setAttribute('transform', 'rotate(' + angle * 180 / Math.PI + ')')
    if (drag?.id !== event.pointerId) return
    const next = drag.turn(event.clientX, event.clientY)
    drag.position = next.position
    if (next.index === index) return
    index = next.index
    show()
  }
  circle.onlostpointercapture = event => { if (drag?.id === event.pointerId) endDrag() }

  // Anchor the controls while scrubbing. Compare must stay under the pointer
  // even when earlier versions reflow the selected element.
  function place() {
    const { cx, cy, radius } = geometry(target.getBoundingClientRect(), origin)
    const { offsetWidth: width, offsetHeight: height } = controls
    const gap = radius + 30
    const side = Math.max(cy, innerHeight - cy) < gap + height + 8 &&
      Math.max(cx, innerWidth - cx) >= gap + width + 8
    const x = side ? (cx > innerWidth / 2 ? cx - gap - width : cx + gap) : cx - width / 2
    const y = side ? cy - height / 2 : (cy > innerHeight / 2 ? cy - gap - height : cy + gap)
    controls.style.left = clamp(x, 8, innerWidth - width - 8) + 'px'
    controls.style.top = clamp(y, 8, innerHeight - height - 8) + 'px'
  }
  const sizeObserver = new ResizeObserver(place)
  window.addEventListener('resize', () => { release(); place() }, { signal })
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  let started = performance.now()
  let frame
  let rotation = 0
  let layers
  let previous
  function draw(now) {
    frame = requestAnimationFrame(draw)
    const box = target.getBoundingClientRect()
    if (!drag) center = geometry(box, origin)
    const { cx, cy, radius, floating } = center
    const size = 2 * (radius + 28)
    const pixels = Math.round(size * Math.min(devicePixelRatio, 2))
    const corner = parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0
    const goal = ((drag?.position ?? (comparing || error ? last : index)) - last) * STEP
    const t = motion.matches || drag ? 1 : Math.min(1, (now - started) / 600)
    if (motion.matches || drag || Math.abs(rotation - goal) < .002) rotation = goal
    else rotation = goal + clamp(rotation - goal, -1.5, 1.5) * .76
    const state = [box.x, box.y, box.width, box.height, corner, cx, cy, pixels, size, rotation, t].join()
    if (state === previous) return
    previous = state
    Object.assign(spot.style, { left: box.x + 'px', top: box.y + 'px', width: box.width + 'px',
      height: box.height + 'px', borderRadius: corner + 'px' })
    if (canvas.width !== pixels || canvas.style.width !== size + 'px') {
      const width = Math.round(Math.min(76, radius * .49))
      layers = engrave(radius, width, size, pixels)
      canvas.width = canvas.height = pixels
      canvas.style.width = ring.style.width = ring.style.height = size + 'px'
      grip.setAttribute('viewBox', [-size / 2, -size / 2, size, size].join(' '))
      circle.setAttribute('r', radius - width / 2)
      circle.setAttribute('stroke-width', width + 12)
      glint.setAttribute('d', `M ${radius - 2} -22 q 5 22 0 44`)
    }
    ring.style.left = cx + 'px'
    ring.style.top = cy + 'px'
    c.setTransform(pixels / size, 0, 0, pixels / size, pixels / 2, pixels / 2)
    c.clearRect(-size / 2, -size / 2, size, size)
    c.save()
    const travel = (1 - t) ** 4
    if (origin) c.translate((origin.x - cx) * travel, (origin.y - cy) * travel)
    c.scale(1 - .95 * travel, 1 - .95 * travel)
    c.globalCompositeOperation = 'lighter'
    function band(layer, spin, angle) {
      c.save()
      c.rotate(spin * (1 - t) ** 3 + angle)
      c.drawImage(layer, -size / 2, -size / 2, size, size)
      c.restore()
    }
    band(layers.aura, 0, 0)
    band(layers.wheel, -2.9, rotation)
    band(layers.middle, 3.6, -rotation * .65)
    band(layers.bezel, -4.1, rotation * 1.4)
    if (t < 1) flare(c, Math.sin(t * 2 * Math.PI) * radius, -Math.cos(t * 2 * Math.PI) * radius, 2 * Math.sin(t * Math.PI))
    c.restore()
    if (floating) return
    c.save()
    c.globalCompositeOperation = 'destination-out'
    c.beginPath()
    c.roundRect(box.x - cx, box.y - cy, box.width, box.height, corner)
    c.fill()
    c.restore()
  }
  function dispose() {
    listeners.abort()
    sizeObserver.disconnect()
    endDrag()
    cancelAnimationFrame(frame)
    dial.remove()
  }
  try {
    show()
    shadow.querySelector('aside').append(dial)
    place()
    sizeObserver.observe(controls)
    draw(started)
    focus()
    return dispose
  } catch (error) {
    dispose()
    throw error
  }
}
