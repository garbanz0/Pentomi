import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { Check, X } from 'lucide-react'
import type { Timeline } from './useTimeline'

interface Guide {
  enabled: boolean
  stage: 'intro' | 'restored' | 'undone'
  desktop: boolean
  target?: 'PlayButton' | 'AlbumArt'
}

// The disposable server owns confirmed writes and survives page reloads.
// Picking, scrubbing and comparing are local to this tab and never sent.
export function useWalkthrough() {
  const [guide, setGuide] = useState<Guide>()
  useEffect(() => {
    const hot = import.meta.hot
    if (!hot || document.documentElement.dataset.pentomiSonora !== '1') return
    const receive = (next: Guide) => setGuide(next)
    hot.on('pentomi:guide', receive)
    hot.send('pentomi:guide-request', {})
    return () => { hot.off('pentomi:guide', receive) }
  }, [])
  function toggle(enabled: boolean) {
    import.meta.hot?.send('pentomi:guide-request', { enabled })
  }
  return { guide, toggle }
}

// The review can occupy nearly the whole window. Put its instruction in
// the review itself, where it can never cover the diff or confirmation.
export const GuideContext = createContext<(() => void) | null>(null)

function Prompt({ step, children, finished = false }: { step: number; children: ReactNode; finished?: boolean }) {
  const dismiss = useContext(GuideContext)
  if (!dismiss) return null
  return <section className="tour" aria-label="Sonora walkthrough" data-step={step}>
    <span className="progress" style={{ backgroundImage: 'conic-gradient(var(--mint) ' + step * 20 + '%, #ffffff24 0)' }}
      aria-label={'Step ' + step + ' of 5'} role="img">
      <span>{finished ? <Check size={15}/> : step}</span>
    </span>
    <div aria-live="polite" aria-atomic="true">{children}</div>
    <button aria-label="Dismiss walkthrough" title="Dismiss walkthrough" onClick={dismiss}><X size={15}/></button>
  </section>
}

export function ReviewPrompt() {
  return <Prompt step={3}>Check the highlighted classes. <b>Confirm restore</b> edits the demo copy.</Prompt>
}

interface Props {
  guide: Guide
  picking: boolean
  component?: string
  timeline: Timeline
}

export function Walkthrough({ guide, picking, component, timeline }: Props) {
  const { stage, desktop, target } = guide
  const { index, versions, undoId, comparing, writing, notice, error } = timeline
  const latest = index === versions.length - 1
  const name = target === 'AlbumArt' ? 'album cover' : 'play button'
  if (component && (notice || error || writing || !versions.length)) return null
  if (component && !latest) {
    if (comparing) return <Prompt step={3}>You’re seeing the latest save. Release Space or toggle <b>Compare</b> to go back.</Prompt>
    return <Prompt step={3}>Previewing version {index + 1}. Choose <b>Review restore</b> to see the code change.</Prompt>
  }
  if (stage === 'undone' && !undoId) return <Prompt step={5} finished>
    <b>Restore undone.</b> {desktop ? <>Return to Pentomi and choose <b>Open project</b>.</> :
      <>Your demo is back as it was. Try the other component next.</>}
  </Prompt>
  if (stage === 'restored' || (component && undoId)) {
    if (!component) return <Prompt step={4}>{picking ? 'Select' : <>Click <b>Inspect</b>, then select</>} the {name} again to undo your restore.</Prompt>
    if (!undoId) return <Prompt step={4}>Pick the {name} again to find <b>Undo restore</b>.</Prompt>
    return <Prompt step={4}>Restored in the demo. Choose <b>Undo restore</b> to bring the last design back.</Prompt>
  }
  if (component) return <Prompt step={2}>Turn the ring anticlockwise or press <kbd>←</kbd> to preview an earlier design.</Prompt>
  if (picking) return <Prompt step={1}>Select the <b>play button</b> to open its time dial.</Prompt>
  return <Prompt step={1}>Click <b>Inspect</b> to try a rewind on a temporary copy of Sonora.</Prompt>
}
