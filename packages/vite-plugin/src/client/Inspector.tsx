import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Keyboard, SquareDashedMousePointer, X } from 'lucide-react'
import { useTimeline } from './useTimeline'
import { Dial } from './Dial'
import { GuideContext, useWalkthrough, Walkthrough } from './Walkthrough'
import { VersionHistory } from './VersionHistory'
import { skippedRoot, Unsupported } from './Unsupported'
import { owner, useTargets, variantLabel, type Point, type Target } from './targets'

const preference = 'pentomi:print-shortcut'
const soundPreference = 'pentomi:dial-sound'
const mac = /Mac|iPhone|iPad/.test(navigator.platform)
const shortcut = mac ? '⌘ P' : 'Ctrl P'
function readSetting(key: string) {
  try { return localStorage.getItem(key) === 'on' } catch { return false }
}

function saveSetting(key: string, value: boolean) {
  try { localStorage.setItem(key, value ? 'on' : 'off') } catch { /* Session only. */ }
}

// Release the actual preview synchronously. Only a noninteractive copy of
// the painted rings travels back to the pointer while the page is live again.
function retract(panel: HTMLElement, pointer: Point | null) {
  const canvas = panel.querySelector('canvas[role=img]')
  if (!(canvas instanceof HTMLCanvasElement) || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const ghost = canvas.cloneNode(false) as HTMLCanvasElement
  ghost.removeAttribute('role')
  ghost.setAttribute('aria-hidden', 'true')
  ghost.getContext('2d')?.drawImage(canvas, 0, 0)
  const { x, y, width, height } = canvas.getBoundingClientRect()
  const dx = pointer ? pointer.x - x - width / 2 : 0
  const dy = pointer ? pointer.y - y - height / 2 : 0
  panel.append(ghost)
  const exit = ghost.animate([
    { transform: 'translate(-50%, -50%)', opacity: 1 },
    { transform: `translate(-50%, -50%) translate(${dx}px, ${dy}px) rotate(-85deg) scale(.025)`, opacity: 0 },
  ], { duration: 230, easing: 'cubic-bezier(.44, 0, .23, 1)' })
  exit.onfinish = exit.oncancel = () => ghost.remove()
}

interface Lock {
  element: HTMLElement
  origin: Point
}

// A tall section's geometric center may be several screens from the picker.
function keyboardOrigin(box: DOMRect) {
  const x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2
  const y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2
  return { x, y: box.top >= innerHeight || box.bottom <= 0 ? innerHeight / 2 : y }
}

// Nested roots often share a top edge. Try the available space along the
// edge before moving a label to a second row, keeping every button clickable.
function positionLabels(panel: HTMLElement, targets: Target[]) {
  const placed: DOMRect[] = []
  const buttons = panel.querySelectorAll<HTMLButtonElement>('.outline > .target')
  const visible = targets.filter(target => target.inView)
  const toolbar = panel.querySelector('.toolbar')!.getBoundingClientRect()
  const tip = panel.querySelector('.tour')
  if (tip) placed.push(tip.getBoundingClientRect())
  const positions = Array.from(buttons, (button, i) => {
    const { box } = visible[i]
    const w = button.offsetWidth
    const h = button.offsetHeight
    const center = box.left + (box.width - w) / 2
    const slots = box.width > w + 24 ? [box.left + 8, center, box.right - w - 8] : [center]
    const top = Math.max(toolbar.bottom + 6, box.top - h - 10)
    const rect = new DOMRect(center, top, w, h)
    for (const offset of [0, -1, 1, -2, 2, -3, 3, -4, 4]) {
      const y = top + offset * (h + 6)
      if (y < toolbar.bottom + 6 || y + h > innerHeight) continue
      rect.y = y
      for (const slot of slots) {
        rect.x = Math.max(6, Math.min(slot, innerWidth - w - 6))
        if (!placed.some(b => b.left < rect.right + 4 && b.right > rect.left - 4 &&
            b.top < rect.bottom + 4 && b.bottom > rect.top - 4)) {
          placed.push(rect)
          return rect
        }
      }
    }
    return rect
  })
  positions.forEach(({ x, y }, i) => {
    buttons[i].style.left = `${x}px`
    buttons[i].style.top = `${y}px`
  })
}

const TargetLabel = memo(function TargetLabel({ target, select }: { target: Target; select: (lock: Lock) => void }) {
  const { box, element, name, radius, instances, inView } = target
  const variant = variantLabel(target.key)
  const index = instances.length > 1 ? `${instances.indexOf(element) + 1} of ${instances.length}` : ''
  const label = [name, variant, index].filter(Boolean).join(' · ')
  return (
    <div className={inView ? 'outline' : undefined} style={inView ? {
      left: box.left - 5, top: box.top - 5, width: box.width + 10, height: box.height + 10,
      borderRadius: radius + 5,
    } : undefined}>
      <button className="target" style={inView ? undefined : { left: 0, top: -100 }}
        aria-label={`Select ${label}`} title={label} onClick={event => select({
          element, origin: event.detail ? { x: event.clientX, y: event.clientY } : keyboardOrigin(element.getBoundingClientRect()),
        })}>
        {name}
      </button>
    </div>
  )
})

export function Inspector({ host }: { host: HTMLElement }) {
  const [mode, setMode] = useState<'idle' | 'settings' | 'pick' | Lock>('idle')
  const [explain, showReason] = useState<HTMLElement | null>(null)
  const [enabled, setEnabled] = useState(() => readSetting(preference))
  const [sound, setSound] = useState(() => readSetting(soundPreference))
  const { guide, toggle } = useWalkthrough()
  const pointer = useRef<Point | null>(null)
  const inspect = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const picking = mode === 'pick'
  const lock = typeof mode === 'object' ? mode : null
  const active = picking || !!lock
  const targets = useTargets(active, lock?.element)
  const selected = lock && targets.find(target => target.element === lock.element)
  const variant = selected && variantLabel(selected.key)
  const matches = selected?.shared && selected.instances.length > 1 ? `${selected.instances.length} matching` : ''
  const scope = [variant, matches].filter(Boolean).join(' · ')

  const timeline = useTimeline(selected)
  const { undoTarget, undoDepth, undoStale, undoId } = timeline
  const latest = timeline.index === timeline.versions.length - 1
  const previewingOne = selected?.shared && selected.instances.length > 1 && timeline.versions.length &&
    !latest && !timeline.comparing && !timeline.writing
  const recovery = selected && latest && !timeline.writing && !timeline.notice && !undoId &&
    undoDepth > 0 && undoTarget && (undoStale || undoTarget !== selected.key)

  function dismiss() {
    if (panel.current) retract(panel.current, pointer.current)
    showReason(null)
    setMode('idle')
  }

  useLayoutEffect(() => {
    if (picking && panel.current) positionLabels(panel.current, targets)
  }, [picking, targets, guide])

  useLayoutEffect(() => {
    if (active) {
      if (document.activeElement instanceof HTMLElement && document.activeElement !== host) {
        previousFocus.current = document.activeElement
      }
      return () => {
        const previous = previousFocus.current
        if (previous?.isConnected && previous !== document.body) previous.focus({ preventScroll: true })
        else requestAnimationFrame(() => inspect.current?.focus({ preventScroll: true }))
        previousFocus.current = null
      }
    }
  }, [active, host])

  // Replacing the picker with the dial removes the focused button. Keep keyboard
  // input inside the inspector until the developer closes it.
  const hasChoices = picking && targets.length > 0
  useLayoutEffect(() => {
    if (active) panel.current?.querySelector<HTMLButtonElement>('button:not(.versions)')?.focus({ preventScroll: true })
  }, [active, mode, hasChoices])

  // Once a save is selected, Space can compare it. Keep keyboard activation
  // of focused buttons and return focus from the history dialog intact.
  useLayoutEffect(() => {
    const surface = panel.current
    if (!surface || !selected || timeline.index >= timeline.versions.length - 1) return
    if (surface.querySelector('dialog[open], .versions:focus, .restore :focus, .scrubber button:focus-visible')) return
    surface.focus({ preventScroll: true })
  }, [selected?.element, timeline.index, timeline.versions.length])

  // Confirmation and undo remove the focused action as the source reloads.
  useLayoutEffect(() => {
    if (timeline.writing) panel.current?.querySelector<HTMLButtonElement>('button:not(.versions)')?.focus({ preventScroll: true })
  }, [timeline.writing])

  useEffect(() => {
    function remember(event: PointerEvent) {
      pointer.current = { x: event.clientX, y: event.clientY }
    }
    function forget() { pointer.current = null }
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || panel.current?.querySelector('dialog[open]')) return
      if (event.key === 'Escape' && mode !== 'idle') {
        event.preventDefault()
        event.stopPropagation()
        dismiss()
        if (mode === 'settings') inspect.current?.focus({ preventScroll: true })
        return
      }
      const print = (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
      if (!enabled || !print || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'p') return
      const first = event.composedPath()[0]
      if (first instanceof Element && first.closest('input:not([type="range"]), textarea, select, [contenteditable]')) return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      const point = pointer.current
      const node = point ? document.elementFromPoint(point.x, point.y) : document.activeElement
      const hit = owner(node)
      const skipped = skippedRoot(node, hit)
      if (!hit || skipped) {
        showReason(skipped)
        setMode('pick')
        return
      }
      setMode({ element: hit, origin: point ?? keyboardOrigin(hit.getBoundingClientRect()) })
    }
    function intercept(event: MouseEvent) {
      if (event.composedPath().includes(host)) return
      if (mode === 'settings') {
        setMode('idle')
        return
      }
      if (!active) return
      // Consume the picking gesture before React or the native button can act on it.
      event.preventDefault()
      event.stopPropagation()
      if (event.type !== 'click') return
      const element = owner(event.target)
      const skipped = skippedRoot(event.target, element)
      if (skipped) { showReason(skipped); setMode('pick') }
      else if (element) setMode({ element, origin: { x: event.clientX, y: event.clientY } })
      else dismiss()
    }
    window.addEventListener('keydown', keydown, true)
    window.addEventListener('pointermove', remember, true)
    document.addEventListener('pointerleave', forget)
    window.addEventListener('pointerdown', intercept, true)
    window.addEventListener('click', intercept, true)
    return () => {
      window.removeEventListener('keydown', keydown, true)
      window.removeEventListener('pointermove', remember, true)
      document.removeEventListener('pointerleave', forget)
      window.removeEventListener('pointerdown', intercept, true)
      window.removeEventListener('click', intercept, true)
    }
  }, [active, enabled, host, mode])

  return (
    <GuideContext.Provider value={guide?.enabled ? () => {
      toggle(false)
      if (active) panel.current?.focus({ preventScroll:true })
      else inspect.current?.focus({ preventScroll:true })
    } : null}>
    <aside ref={panel} tabIndex={-1} aria-label="Pentomi" onKeyUp={event => event.stopPropagation()} onKeyDown={event => {
      event.stopPropagation()
      if (!active || event.key !== 'Tab') return
      const scope = event.currentTarget.querySelector('dialog[open]') ?? event.currentTarget
      // The restore review replaces the toolbar prompt with its own. Skip
      // hidden controls so Tab never stops on an invisible dismiss button.
      const controls = Array.from(scope.querySelectorAll<HTMLElement>('button:not(:disabled, [tabindex="-1"]), input, [tabindex="0"]'))
        .filter(control => control.getClientRects().length)
      const index = controls.indexOf(event.target as HTMLElement)
      event.preventDefault()
      const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0) : index + (event.shiftKey ? -1 : 1)
      controls[(next + controls.length) % controls.length]?.focus()
    }}>
      {picking && targets.map((t, i) => <TargetLabel key={t.file + t.name + i} target={t} select={setMode} />)}
      <div className="toolbar" data-below={selected && selected.box.top < 120}>
        <span className="mark" aria-hidden><i /><i /><i /><i /><i /></span>
        {active ? <>
          <div role="status" className="details" title={selected ? [selected.name, scope, selected.file].filter(Boolean).join(' · ') : undefined}>
            {selected ? <><b>{selected.name}</b><small>{previewingOne
              ? `Preview · 1 of ${selected.instances.length} matching` : scope || selected.file}</small></>
              : picking ? (targets.length ? 'Select a component' : 'No supported components') : 'Target unavailable'}
          </div>
          {selected && <VersionHistory key={timeline.targetId} target={selected} timeline={timeline} />}
          {picking && <Unsupported selected={explain} clear={() => showReason(null)}/>}
          {lock && <button aria-label="Pick another component" title="Pick another component" onClick={() => setMode('pick')}>
            <SquareDashedMousePointer size={17} />
          </button>}
          <button aria-label="Close inspector" title="Close inspector (Esc)" onClick={dismiss}>
            <X size={17} />
          </button>
          {selected && timeline.notice && <div className="write-notice" role="alert">
            <span>{timeline.notice}</span>
            <button aria-label="Dismiss message" onClick={timeline.dismiss}><X size={15} /></button>
          </div>}
          {recovery && <div className="write-notice recovery" role="status">
            {undoStale
              ? <span><b>Undo paused.</b> The file changed after the last restore. Rewind and review a fresh edit to keep your changes.</span>
              : <span><b>{undoDepth} undo {undoDepth === 1 ? 'step' : 'steps'} in this file.</b> Inspect {[
                undoTarget.split('#')[0], variantLabel(undoTarget),
              ].filter(Boolean).join(' · ')} to undo the latest restore first.</span>}
          </div>}
        </> : <>
          <b>Pentomi</b>
          <button ref={inspect} className="inspect" onClick={() => setMode('pick')}>
            <SquareDashedMousePointer size={16} />Inspect
          </button>
          <button aria-label="Keyboard shortcut" title="Keyboard shortcut and dial sound" aria-expanded={mode === 'settings'}
            onClick={() => setMode(mode === 'settings' ? 'idle' : 'settings')}>
            {enabled ? <kbd>{shortcut}</kbd> : <Keyboard size={17} />}
          </button>
          {mode === 'settings' && <div className="settings">
            <button role="switch" aria-checked={enabled} aria-label="Use print shortcut" onClick={() => {
              setEnabled(!enabled)
              saveSetting(preference, !enabled)
            }}>
              <b>Inspect with {shortcut}</b><span />
            </button>
            <p>Replaces Print in this preview. Hover over a component and press {shortcut} to select it.</p>
            <button role="switch" aria-checked={sound} onClick={() => {
              setSound(!sound)
              saveSetting(soundPreference, !sound)
            }}>
              <b>Dial sound</b><span />
            </button>
            <p>Play a soft tick as you turn through saves.</p>
            {guide && <button className="tour-toggle" onClick={() => {
              toggle(!guide.enabled)
              setMode('idle')
              inspect.current?.focus({ preventScroll:true })
            }}>{guide.enabled ? 'Dismiss walkthrough' : 'Show walkthrough'}</button>}
          </div>}
        </>}
        {guide?.enabled && !recovery && mode !== 'settings' && <Walkthrough guide={guide} picking={picking}
          component={selected?.name} timeline={timeline}/>}
      </div>
      {lock && selected && <Dial key={`${selected.file}:${selected.key}`} target={selected} targets={targets}
        origin={lock.origin} timeline={timeline} sound={sound} />}
    </aside>
    </GuideContext.Provider>
  )
}
