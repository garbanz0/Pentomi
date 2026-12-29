import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Minus, Plus, RotateCcw, Scan, X } from 'lucide-react'
import { ReviewPrompt } from './Walkthrough'
import { GitVersion } from './GitVersion'
import type { DiffReply, Version } from '../timeline'
import { variantLabel, type Target } from './targets'

interface Props {
  target: Target
  matches: Target[]
  targetId: string
  version: Version
  number: number
  onClose: () => void
  onInvalidate: () => void
  onConfirm: (reviewId: string) => void
}

// Draw in the inspector's coordinate space, outside the transformed review
// panel. Nothing is attached to, or restyled on, the other React instances.
export function MatchHighlights({ target, matches }: Pick<Props, 'target' | 'matches'>) {
  return <div className="match-layer" aria-hidden>
    {matches.map(({ box, radius, element }, index) => {
      const selected = element === target.element
      return <div key={index} data-pentomi-match={selected ? 'preview' : 'shared'}
        style={{ left: box.left - 5, top: box.top - 5, width: box.width + 10, height: box.height + 10,
          borderRadius: radius + 5 }}>
        <span data-ordinal={index + 1} data-below={box.top < 36}>{selected ? 'Preview' : 'Also changes'}</span>
      </div>
    })}
  </div>
}

function MatchNavigator({ target, matches, close }: Pick<Props, 'target' | 'matches'> & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const positions = useRef(new Map<HTMLElement, ScrollToOptions>())
  const [current, select] = useState(target.element)
  const index = Math.max(0, matches.findIndex(match => match.element === current))
  useLayoutEffect(() => {
    const panel = dialog.current!
    const scrollers = positions.current
    panel.showModal()
    return () => {
      panel.close()
      for (const [node, position] of scrollers) {
        if (node.isConnected) node.scrollTo(position)
      }
      scrollers.clear()
    }
  }, [target.element])
  function move(step: number) {
    const next = matches[(index + step + matches.length) % matches.length]
    // A matching mount can live in a different scrollable panel. Remember
    // each scroll offset once so Back returns to the original dial position.
    for (let node = next.element.parentElement; node; node = node.parentElement) {
      if (!positions.current.has(node) && (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth)) {
        positions.current.set(node, { top: node.scrollTop, left: node.scrollLeft, behavior: 'instant' })
      }
    }
    next.element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    select(next.element)
  }
  return <dialog ref={dialog} className="match-nav" data-pentomi-history="" aria-label="Matching instances"
    data-below={matches[index].box.top < 100} onCancel={close}
    onKeyDown={event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      move(event.key === 'ArrowRight' ? 1 : -1)
    }}>
    <button onClick={() => move(-1)} aria-label="Previous match"><ChevronLeft size={17}/></button>
    <span role="status" aria-atomic="true">{index + 1} of {matches.length}
      <small>{matches[index].element === target.element ? 'Preview' : 'Also changes'}</small>
    </span>
    <button onClick={() => move(1)} aria-label="Next match"><ChevronRight size={17}/></button>
    <button onClick={close}>Back to review</button>
  </dialog>
}

// Keep the literal intact for copy and comparison, including whitespace and JSX entities.
function Literal({ value, other }: { value: string; other: string }) {
  const shared = new Set(other.split(/\s+/))
  return <code>{value.split(/(\s+)/).map((token, index) =>
    !token.trim() ? token : shared.has(token)
      ? <span key={index}>{token}</span> : <mark key={index}>{token}</mark>,
  )}</code>
}

export function RestoreReview({ target, matches, targetId, version, number, onClose, onInvalidate, onConfirm }: Props) {
  const versionId = version.id
  const [reply, setReply] = useState<DiffReply>()
  const [exploring, explore] = useState(false)
  const showMatches = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (exploring) return () => showMatches.current?.focus({ preventScroll: true })
  }, [exploring])
  const { name, box, shared, instances } = target
  const count = instances.length
  const blocked = !shared && count > 1
  const variant = variantLabel(target.key)
  const helper = target.key.split('#')[3]?.split('.')[0]
  useLayoutEffect(() => {
    const hot = import.meta.hot
    setReply(undefined)
    if (!hot || blocked) return
    const requestId = crypto.randomUUID()
    const receive = (response: DiffReply) => {
      if (response.requestId === requestId) setReply(response)
    }
    const invalidate = (change: { targetId: string }) => {
      if (change.targetId === targetId) {
        onClose()
        onInvalidate()
      }
    }
    hot.on('pentomi:diff', receive)
    hot.on('pentomi:invalidate', invalidate)
    hot.send('pentomi:request-diff', { requestId, targetId, versionId })
    return () => {
      hot.off('pentomi:diff', receive)
      hot.off('pentomi:invalidate', invalidate)
    }
  }, [targetId, versionId, blocked, onClose, onInvalidate])

  const error = blocked ? `More than one ${name} is mounted. Review requires a single instance.`
    : reply && 'error' in reply ? reply.error : null
  const patch = !error && reply && 'patch' in reply ? reply.patch : null
  const filename = patch?.file.split('/').at(-1) ?? ''
  const left = box.left + box.width / 2 > window.innerWidth / 2
  return (
    <>
    {exploring && patch && matches.length > 0 && <MatchNavigator target={target} matches={matches} close={() => explore(false)}/>}
    <section className="restore" aria-label="Restore preview" data-left={left}>
      <header>
        <div>
          <b>Restore preview</b>
          <small>{name} · className{helper && ` · ${helper} branch`}</small>
        </div>
        <button onClick={onClose} aria-label="Close restore preview"><X size={17} /></button>
      </header>
      <div data-pentomi-changes="" tabIndex={0} role="group" aria-label="Class changes" aria-live="polite">
        {patch ? <>
          <ReviewPrompt/>
          <GitVersion version={version} review/>
          <div className="location">{patch.file.slice(0, -filename.length)}<wbr />{filename}:{patch.line}</div>
          {(shared || variant) && <div className="scope">
            <div className="scope-count">
              <div>
                {variant && <b>{variant}</b>}
                {shared && <strong>{count} matching {count === 1 ? 'instance' : 'instances'} on this page</strong>}
              </div>
              {matches.length > 1 && <button ref={showMatches} onClick={() => explore(true)}><Scan size={14}/>Show matches</button>}
            </div>
            {shared && <>
              <span>Preview changes just this instance. Restoring changes {variant ? 'this branch' : name} on every page, including future uses.</span>
              {matches.length < count && <small>{count - matches.length} hidden. The restore applies to hidden matches too.</small>}
            </>}
          </div>}
          <div className="change removal">
            <b><Minus size={15} aria-hidden />Current</b>
            <Literal value={patch.before} other={patch.after} />
          </div>
          <div className="change addition">
            <b><Plus size={15} aria-hidden />Version {number}</b>
            <Literal value={patch.after} other={patch.before} />
          </div>
        </> : <p>{error ?? 'Checking the latest source…'}</p>}
        {patch && reply && 'reviewId' in reply && <footer>
          <span>Updates {filename}</span>
          <button className="confirm" onClick={() => onConfirm(reply.reviewId)}>
            <RotateCcw size={15} aria-hidden />{count > 1 ? `Restore all ${count}` : 'Confirm restore'}
          </button>
        </footer>}
      </div>
    </section>
    </>
  )
}
