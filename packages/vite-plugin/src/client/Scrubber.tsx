import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Columns2, FileDiff, Undo2 } from 'lucide-react'
import { commitTitle, origin } from './GitVersion'
import { MatchHighlights, RestoreReview } from './RestoreReview'
import type { Target } from './targets'
import type { Version } from '../timeline'
import type { Timeline } from './useTimeline'

interface Props {
  timeline: Timeline
  target: Target
  targets: Target[]
  cx: number
  cy: number
  radius: number
  floating: boolean
}

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

// Keep the hit areas distinct even on a long timeline. The selected save
// moves the visible window of ticks, while wheel and keys span the full list.
function Ticks({ timeline, target, cx, cy, radius, floating }: Props) {
  const { versions, index, select, comparing } = timeline
  const [capacity, setCapacity] = useState(7)
  const visible = Math.min(versions.length, capacity)
  const highlighted = comparing ? versions.length - 1 : index
  const first = Math.max(0, Math.min(highlighted - Math.floor(visible / 2), versions.length - visible))
  const spacing = Math.min(0.32, 56 / radius)
  const r = radius + 16
  const start = (visible - 1) * spacing / 2
  const x = Math.sin(start) * r
  const y = -Math.cos(start) * r
  const arc = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // Prefer the top of the ring. At a scroll limit the toolbar or viewport
    // can cut through it, so check each 32px hit area before painting.
    const ticks = arc.current!
    const panel = ticks.parentElement!
    // On short screens the scrubber can flip above the dial. Reserve space
    // for the actual wrapped instruction before laying out the tick buttons.
    const scrubber = panel.querySelector<HTMLElement>('.scrubber')!
    const tip = panel.querySelector('.toolbar > .tour, .toolbar > .write-notice')?.getBoundingClientRect()
    scrubber.style.translate = ''
    if (tip?.height) {
      const bar = scrubber.getBoundingClientRect()
      const shift = tip.top < innerHeight / 2 ? Math.max(0, tip.bottom + 8 - bar.top)
        : Math.min(0, tip.top - 8 - bar.bottom)
      if (shift) scrubber.style.translate = `0 ${shift}px`
    }
    // The optional Git caption must never displace Compare as the live
    // element resizes. On a collision the commit remains in history.
    const caption = panel.querySelector<HTMLElement>('.toolbar > .commit-info')
    if (caption) {
      const bar = scrubber.getBoundingClientRect()
      const box = caption.getBoundingClientRect()
      caption.style.visibility = bar.top < box.bottom + 6 && bar.bottom > box.top && bar.left < box.right &&
        bar.right > box.left ? 'hidden' : ''
    }
    const controls = panel.querySelectorAll('.toolbar, .tour, .scrubber, .restore, .beside, .write-notice, .toolbar > .commit-info')
    const blocked = Array.from(controls, el => el.getBoundingClientRect())
    if (!floating) blocked.push(target.box)
    function fits(degrees: number, count: number) {
      for (let i = 0; i < count; i++) {
        const angle = degrees * Math.PI / 180 + (i - (count - 1) / 2) * spacing
        const px = cx + r * Math.sin(angle)
        const py = cy - r * Math.cos(angle)
        if (px < 16 || px > innerWidth - 16 || py < 16 || py > innerHeight - 16) return false
        if (blocked.some(b => px + 16 > b.left && px - 16 < b.right && py + 16 > b.top && py - 16 < b.bottom)) return false
      }
      return true
    }
    // A stacked diff grows when the review arrives. Keep the arc opposite it.
    const stack = ticks.parentElement!.querySelector('.stacked')
    // A phone-sized review can leave room only along a diagonal.
    const angles = !stack ? [0, 90, -90, 180] : stack.matches('[data-above=true]')
      ? [180, 90, -90, 135, -135]
      : [0, 90, -90, 45, -45]
    // In landscape a long history may need a shorter window of saves.
    for (let count = Math.min(versions.length, 7); count >= 2; count--) {
      const turn = angles.find(degrees => fits(degrees, count))
      if (turn === undefined) continue
      ticks.style.setProperty('--turn', `${turn}deg`)
      if (count !== visible) setCapacity(count)
      break
    }
  })
  return (
    <div ref={arc} className="ticks" style={{ left: cx, top: cy }}>
      <svg aria-hidden width={2 * r} height={2 * r} viewBox={`${-r} ${-r} ${2 * r} ${2 * r}`}>
        <path d={`M ${-x} ${y} A ${r} ${r} 0 0 1 ${x} ${y}`} />
      </svg>
      {versions.slice(first, first + visible).map((version, i) => {
        const angle = i * spacing - start
        const name = [`Version ${first + i + 1}`, commitTitle(version) || new Date(version.savedAt).toLocaleString()].join(' · ')
        return (
          <button key={version.id} className="tick" tabIndex={-1} data-git={version.git ? (version.imported ? 'imported' : 'linked') : undefined}
            style={{ left: r * Math.sin(angle), top: -r * Math.cos(angle) }}
            title={name} aria-label={name} aria-current={first + i === highlighted}
            onClick={() => select(first + i)}><span /></button>
        )
      })}
    </div>
  )
}

export function Scrubber(props: Props) {
  // A change of size can move the dial. Keep Compare under the pointer for
  // the return click even if the component grows or shrinks in the meantime.
  const [pinned, pin] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const release = () => pin(null)
    window.addEventListener('resize', release)
    return () => window.removeEventListener('resize', release)
  }, [])
  const { timeline, target, cx, cy, radius, floating } = props
  const { versions, index, comparing, error, step, compare, targetId } = timeline
  const { undoId, write, writing, result } = timeline
  const last = versions.length - 1
  const current = index === last || comparing
  const version = versions[index]
  const [reviewed, review] = useState<{ version: Version; instances: Target['instances'] } | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const reviewing = !!reviewed && reviewed.version === version && !current && !writing
  const count = target.instances.length
  const blocked = !target.shared && count > 1
  const undoAll = target.shared && count > 1
  const matches = target.shared && reviewing ? props.targets.filter(item => item.instances === target.instances) : []
  const closeReview = useCallback(() => {
    review(null)
    trigger.current?.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    if (!reviewing) review(null)
    else if (reviewed.instances !== target.instances) {
      closeReview()
      timeline.invalidate('Matching instances changed. Review the selection again.')
    }
  }, [reviewing, reviewed, target.instances, closeReview, timeline.invalidate])
  if (last < 0 && !error) return null
  const clearance = Math.max(radius, window.innerWidth < 550 ? 137 : 165)
  const room = window.innerHeight - cy - clearance
  const desired = room < 70 && cy - clearance > 140 ? cy - clearance - 95 : cy + clearance + 22
  const toolbarBelow = window.innerWidth <= 710 && target.box.top < 120
  const top = Math.max(8, Math.min(desired, window.innerHeight - (toolbarBelow ? 118 : 62)))
  const edge = Math.min(window.innerWidth / 2, 228)
  const left = Math.max(edge, Math.min(window.innerWidth - edge, cx))
  // Stack above or below the target on narrow screens. In landscape put the
  // diff on the wider side, leaving the compact toolbar and its margins free.
  const narrow = reviewing && (floating || window.innerWidth <= 860)
  const aboveSpace = floating ? cy : target.box.top
  const belowSpace = innerHeight - (floating ? cy : target.box.bottom)
  const topInset = toolbarBelow ? 12 : 68
  const bottomInset = toolbarBelow ? 74 : 12
  const above = aboveSpace - topInset > belowSpace - bottomInset
  const inset = above ? topInset : bottomInset
  const space = above ? aboveSpace : belowSpace
  const sideRoom = floating ? Math.max(cx, innerWidth - cx) : Math.max(target.box.left, innerWidth - target.box.right)
  const sideWidth = Math.min(428, sideRoom - 20, window.innerWidth - 328)
  const beside = narrow && (floating || space - inset < 260) && sideWidth >= 200
  const layout = beside ? { width: sideWidth } : narrow ? {
    [above ? 'top' : 'bottom']: inset, maxHeight: Math.max(190, Math.min(space - inset - 16, innerHeight - topInset - bottomInset)),
  } : undefined
  return (
    <>
      {last > 0 && <Ticks {...props} />}
      {!!matches.length && <MatchHighlights matches={matches} target={target}/>}
      <div className={beside ? 'beside' : narrow ? 'stacked' : undefined} style={layout}
        data-above={above} data-left={cx > window.innerWidth / 2}>
        <div className="scrubber" style={narrow ? undefined : pinned ?? { left, top }} role="group" aria-label="Style history"
          data-linked={version?.git && !version.imported || undefined}
          onPointerEnter={() => pin({ left, top })} onPointerLeave={() => pin(null)}>
          {last <= 0
            ? <span className="hint">{error ? 'History unavailable · Check Vite' : 'Save a style change to rewind'}</span>
            : <>
              <button aria-label="Older version" title="Older version (←)" aria-disabled={index === 0} onClick={() => index > 0 && step(-1)}>
                <ChevronLeft size={18} />
              </button>
              <span className="readout" role="status" aria-atomic="true">
                <b>{writing ? 'Saving…' : current ? result || 'Current' : `Version ${index + 1} of ${last + 1}`}</b>
                <small>{comparing ? `vs. version ${index + 1}` : current && undoId && timeline.undoDepth
                  ? <span className="recovery">{timeline.undoDepth} undo {timeline.undoDepth === 1 ? 'step' : 'steps'}</span>
                  : current ? 'Drag ring · ← →' :
                  version.git ? <span className="git-id" title={commitTitle(version)}>
                    <span>{origin(version)}</span> {version.git.hash.slice(0, 8)}
                  </span> : <time dateTime={new Date(version.savedAt).toISOString()} title={new Date(version.savedAt).toLocaleString()}>
                    {clock.format(version.savedAt)}
                  </time>}
                </small>
              </span>
              <button aria-label="Newer version" title="Newer version (→)" aria-disabled={index === last} onClick={() => index < last && step(1)}>
                <ChevronRight size={18} />
              </button>
              <button className="compare" aria-label="Compare" aria-pressed={comparing} aria-disabled={index === last}
                title={comparing ? 'Return to preview' : 'Compare with current style (hold Space on the dial)'} onClick={() => index < last && compare()}>
                <Columns2 size={15} /><span>Compare<small>Hold Space</small></span>
              </button>
              {undoId && index === last
                ? <button className="review" aria-label={undoAll ? `Undo all ${count}` : 'Undo restore'} disabled={writing || blocked}
                    title={blocked ? 'Undo requires a single mounted instance' :
                      target.shared ? 'Undo this restore for all matching instances' : 'Undo restore'}
                    onClick={() => write({ undoId })}>
                    {undoAll ? `Undo all ${count}` : <><Undo2 size={15} />Undo<span>restore</span></>}
                  </button>
                : <button ref={trigger} className="review" aria-label="Review restore" aria-expanded={reviewing}
                    disabled={current || !targetId || writing} title="Review restore" onClick={() => {
                      timeline.dismiss()
                      review(reviewing ? null : { version, instances: target.instances })
                    }}>
                    <FileDiff size={15} />Review<span>restore</span>
                  </button>}
            </>}
        </div>
        {reviewing && targetId && <RestoreReview target={target} matches={matches} targetId={targetId}
          version={version} number={index + 1} onClose={closeReview} onInvalidate={timeline.invalidate}
          onConfirm={reviewId => {
            closeReview()
            write({ versionId: version.id, reviewId })
          }} />}
      </div>
    </>
  )
}
