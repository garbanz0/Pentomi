import { memo, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { Scrubber } from './Scrubber'
import type { Timeline } from './useTimeline'
import { engrave, flare } from './engraving'
import type { Point, Target } from './targets'
import { startTurn, STEP } from './turn'

// A fractional movement between two saves only changes the canvas. Avoid
// measuring all the visible ticks again until the highlighted save changes.
const Controls = memo(Scrubber)

interface DialProps {
  target: Target
  targets: Target[]
  origin: Point
  timeline: Timeline
  sound: boolean
}

function useTick(enabled: boolean, index: number, last: number) {
  const audio = useRef<AudioContext | null>(null)
  const previous = useRef({ index, last })
  useLayoutEffect(() => () => {
    void audio.current?.close()
    audio.current = null
  }, [])
  useLayoutEffect(() => {
    const before = previous.current
    previous.current = { index, last }
    if (!enabled || before.last !== last || before.index === index || !window.AudioContext) return
    // A short, quiet percussive envelope. Never queue ticks behind autoplay restrictions.
    try {
      const context = audio.current ??= new AudioContext()
      if (context.state !== 'running') return
      const tone = context.createOscillator()
      const gain = context.createGain()
      const now = context.currentTime
      tone.frequency.value = index < before.index ? 760 : 940
      tone.frequency.exponentialRampToValueAtTime(380, now + .038)
      gain.gain.setValueAtTime(0, now)
      gain.gain.linearRampToValueAtTime(.037, now + .002)
      gain.gain.exponentialRampToValueAtTime(.0001, now + .044)
      tone.connect(gain).connect(context.destination)
      tone.start(now)
      tone.stop(now + .045)
    } catch { /* An unavailable audio device must never interrupt preview. */ }
  }, [enabled, index, last])
}

function geometry(target: Target, origin: Point) {
  const { width, height, left, top } = target.box
  const half = Math.max(width, height) / 2
  // A section can span several screens. Keep its actual outline and draw a
  // bounded dial at the invocation point instead of allocating a page-size canvas.
  const floating = half > Math.min(250, innerHeight * .4) || height / 2 > innerWidth * .45
  const centerX = left + width / 2
  const room = Math.min(centerX, innerWidth - centerX, innerHeight / 2)
  const sideRoom = room - half
  const gap = Math.max(56, Math.min(sideRoom - 18, window.innerWidth < 550 ? 77 : 101))
  // A wide button can extend past both sides of the ring. Draw behind its
  // ends to keep the circle on screen without hiding the preview or text.
  const fit = Math.max(room - 28, height / 2 + 56)
  const radius = floating
    ? Math.max(96, Math.min(132, innerWidth / 2 - 36, innerHeight / 2 - 86))
    : Math.floor(Math.min(half + gap, fit))
  // Keep the entire tick arc inside the viewport and clear of the toolbar.
  const margin = radius + 34
  const toolbarBelow = innerWidth <= 710 && top < 120
  const inset = Math.min(88, innerHeight - 2 * margin)
  const cx = floating ? Math.max(margin, Math.min(innerWidth - margin, origin.x)) : centerX
  const minY = margin + (toolbarBelow ? 0 : inset)
  const maxY = innerHeight - margin - (toolbarBelow ? inset : 0)
  const cy = floating ? Math.max(minY, Math.min(maxY, origin.y)) : top + height / 2
  const bandWidth = Math.round(Math.min(gap - 8, 76, radius * .49))
  return { cx, cy, radius, bandWidth, floating }
}

interface Drag {
  pointer: number
  ring: ReturnType<typeof geometry>
  turn: ReturnType<typeof startTurn>
  index: number
  position: number
}

export function Dial({ target, targets, origin, timeline, sound }: DialProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const grip = useRef<SVGCircleElement>(null)
  const glint = useRef<SVGGElement>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const { width, height, left, top } = target.box
  const corner = target.radius
  const ring = drag?.ring ?? geometry(target, origin)
  const { cx, cy, radius, bandWidth, floating } = ring
  const last = timeline.versions.length - 1
  const canTurn = last > 0 && !!timeline.targetId && !timeline.writing
  useTick(sound, timeline.index, last)

  // Keep the pitch and centre fixed while the actual React component reflows.
  // Only the illuminated band catches pointers. The hub stays transparent.
  function point(event: PointerEvent<SVGCircleElement>) {
    const angle = Math.atan2(event.clientY - cy, event.clientX - cx)
    glint.current?.setAttribute('transform', 'rotate(' + angle * 180 / Math.PI + ')')
  }
  function begin(event: PointerEvent<SVGCircleElement>) {
    event.stopPropagation()
    if (drag || !event.isPrimary || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    event.currentTarget.closest('aside')?.focus({ preventScroll: true })
    point(event)
    const { index } = timeline
    if (timeline.comparing) timeline.select(index)
    const turn = startTurn(cx, cy, radius, event.clientX, event.clientY, index, last)
    setDrag({ ring, turn, pointer: event.pointerId, position: index, index })
  }
  function move(event: PointerEvent<SVGCircleElement>) {
    if (!drag) return point(event)
    if (event.pointerId !== drag.pointer) return
    point(event)
    const { position, index } = drag.turn(event.clientX, event.clientY)
    if (position !== drag.position) setDrag({ ...drag, position, index })
    if (index !== timeline.index) timeline.select(index)
  }
  const pointer = drag?.pointer
  useLayoutEffect(() => {
    if (pointer === undefined) return
    const handle = grip.current
    function stop() { setDrag(null) }
    window.addEventListener('blur', stop)
    window.addEventListener('resize', stop)
    return () => {
      if (handle?.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer)
      window.removeEventListener('blur', stop)
      window.removeEventListener('resize', stop)
    }
  }, [pointer])
  // An editor save, a new selection or a different input supersedes the drag.
  useLayoutEffect(() => { setDrag(null) }, [origin, timeline.versions, canTurn])
  useLayoutEffect(() => {
    if (drag && (timeline.comparing || drag.index !== timeline.index)) setDrag(null)
  }, [drag, timeline.comparing, timeline.index])

  const size = 2 * (radius + 28)
  const pixels = Math.round(size * Math.min(2, devicePixelRatio))
  const started = useRef(0)
  const rotation = useRef(0)
  const offset = timeline.comparing ? 0 : Math.min(0, timeline.index - last)
  const turn = drag ? drag.position - last : offset
  const pulse = useRef(-Infinity)
  const previous = useRef(0)
  const layers = useMemo(() => engrave(radius, bandWidth, size, pixels), [radius, bandWidth, size, pixels])

  useLayoutEffect(() => {
    started.current = performance.now()
    // Re-read after the previous dial has released its scroll adjustment.
    const box = target.element.getBoundingClientRect()
    if (floating && box.bottom > 0 && box.top < innerHeight) return
    const center = box.top + box.height / 2
    // Center the target on short screens where the entire ring cannot fit.
    const halfHeight = Math.min(size, window.innerHeight) / 2
    const above = center - halfHeight
    const below = center + halfHeight - window.innerHeight
    const offset = floating ? box.top - 90 : Math.min(0, above) || Math.max(0, below)
    if (offset) {
      const initial = window.scrollY
      window.scrollBy({ top: offset, behavior: 'instant' })
      const adjusted = window.scrollY
      return () => {
        if (initial !== adjusted && adjusted === window.scrollY) {
          window.scrollTo({ top: initial, behavior: 'instant' })
        }
      }
    }
  }, [origin])

  useLayoutEffect(() => {
    const c = canvas.current!.getContext('2d')!
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    const to = turn * STEP
    // A jump from the history list can span thousands of saves. Limit the
    // winding animation while preserving the selected stop exactly.
    const from = to + Math.max(-1.5, Math.min(1.5, rotation.current - to))
    const stepped = performance.now()
    if (drag) started.current = -Infinity
    if (offset !== previous.current) pulse.current = stepped
    previous.current = offset
    let frame = 0
    function draw() {
      const now = performance.now()
      const t = motion.matches ? 1 : Math.min(1, (now - started.current) / 620)
      const progress = motion.matches || drag || from === to ? 1 : Math.min(1, (now - stepped) / 265)
      const beat = motion.matches ? 1 : Math.min(1, (now - pulse.current) / 310)
      // Eased overshoot is visual only. The timeline never coasts to another save.
      const angle = to + (from - to) * (1 - progress) ** 3 * Math.cos(progress * 4.4)
      rotation.current = angle
      const travel = (1 - t) ** 4
      const scale = 1 - .95 * travel + .12 * Math.sin(2 * Math.PI * t) * (1 - t)
      c.setTransform(pixels / size, 0, 0, pixels / size, pixels / 2, pixels / 2)
      c.clearRect(-size / 2, -size / 2, size, size)
      c.save()
      c.translate((origin.x - cx) * travel, (origin.y - cy) * travel)
      c.scale(scale, scale)
      c.globalCompositeOperation = 'lighter'
      function band(layer: HTMLCanvasElement, spin: number, turn: number, delay = 0) {
        c.save()
        const phase = Math.max(0, (t - delay) / (1 - delay))
        c.globalAlpha = Math.min(1, phase * 5)
        c.rotate(spin * (1 - phase) ** 3 + turn)
        c.drawImage(layer, -size / 2, -size / 2, size, size)
        c.restore()
      }
      band(layers.aura, 0, 0)
      band(layers.wheel, -2.9, angle, .13)
      band(layers.middle, 3.6, -angle * .65, .06)
      band(layers.bezel, -4.1, angle * 1.4)
      if (beat < 1) {
        c.save()
        c.globalAlpha = (1 - beat) ** 2
        c.strokeStyle = '#a2ffce'
        c.lineWidth = 2
        c.beginPath()
        c.arc(0, 0, radius + 15 - 18 * (1 - beat) ** 2, 0, 2 * Math.PI)
        c.stroke()
        c.restore()
      }
      if (t < 1) {
        const angle = t * Math.PI * 2
        flare(c, Math.sin(angle) * radius, -Math.cos(angle) * radius, 2 * Math.sin(Math.PI * t))
      }
      if (t < 1 || progress < 1 || beat < 1) frame = requestAnimationFrame(draw)
      c.restore()
      if (floating && height > radius) return

      // Large square covers occlude the ring at the corners. Preserve the actual
      // component at its original size, even when the ring has to pass behind it.
      c.save()
      c.globalCompositeOperation = 'destination-out'
      c.globalAlpha = Math.min(1, Math.max(0, (t - .18) * 4))
      c.beginPath()
      c.roundRect(left - cx, top - cy, width, height, corner)
      c.fill()
      c.restore()
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [origin, pixels, size, radius, layers, width, height, corner, offset, floating, left, top, cx, cy, turn, drag])

  return (
    <>
      <div className="spotlight" style={{ left, top, width, height, borderRadius: corner }} />
      <canvas ref={canvas} width={pixels} height={pixels} role="img"
        aria-label={`Time dial for ${target.name}`}
        aria-description={canTurn ? 'Drag the ring or use the arrow keys to preview saves.' : undefined}
        style={{ width: size, height: size, left: cx, top: cy }} />
      {canTurn && <svg className="dial-grip" aria-hidden="true" data-turning={!!drag}
        width={size} height={size} style={{ left: cx, top: cy }}
        viewBox={[-size / 2, -size / 2, size, size].join(' ')}>
        <circle ref={grip} r={radius - bandWidth / 2} strokeWidth={bandWidth + 12}
          onPointerDown={begin} onPointerEnter={point} onPointerMove={move}
          onPointerUp={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
          onLostPointerCapture={event => { if (event.pointerId === pointer) setDrag(null) }} />
        <g ref={glint}>
          <path d={`M ${radius - 2} -22 Q ${radius + 3} 0 ${radius - 2} 22`} />
          <path d={`M ${radius - 3} -5 l 5 5 -5 5 -5 -5 Z`} />
        </g>
      </svg>}
      <Controls timeline={timeline} target={target} targets={targets} cx={cx} cy={cy} radius={radius} floating={floating} />
    </>
  )
}
