import { useLayoutEffect, useRef, useState } from 'react'
import { CircleHelp, X } from 'lucide-react'
import { rootsChanged } from './targets'

const selector = '[data-pentomi-skip][data-pentomi-name][data-pentomi-source]'

// A nested supported child is still selectable. Don't silently select its
// supported parent when the actual target has a known reason for being skipped.
export function skippedRoot(node: EventTarget | null, supported: HTMLElement | null) {
  const root = node instanceof Element ? node.closest<HTMLElement>(selector) : null
  return root && (!supported || supported.contains(root)) ? root : null
}

function reasons() {
  const components = new Map<string, { name: string; file: string; reason: string }>()
  for (const root of document.querySelectorAll<HTMLElement>(selector)) {
    const { pentomiName: name, pentomiSource: file, pentomiSkip: reason } = root.dataset
    if (name && file && reason) components.set(file + ':' + name, { name, file, reason })
  }
  return components
}

export function Unsupported({ selected, clear }: { selected: HTMLElement | null; clear: () => void }) {
  const [items, setItems] = useState(reasons)
  const [open, setOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const shown = open || !!selected
  const first = selected && selected.dataset.pentomiSource + ':' + selected.dataset.pentomiName
  useLayoutEffect(() => {
    const observer = new MutationObserver(records => {
      if (rootsChanged(records, selector)) setItems(reasons())
    })
    observer.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['data-pentomi-skip', 'data-pentomi-source', 'data-pentomi-name'] })
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!shown) return
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [shown])
  function close() {
    setOpen(false)
    clear()
  }
  if (!items.size && !shown) return null
  return <>
    <button className="skipped" aria-label="Unsupported components" title="Why some components are unavailable"
      onClick={() => setOpen(true)}><CircleHelp size={15}/>{items.size} skipped</button>
    {shown && <dialog ref={dialog} className="history unsupported" aria-label="Unsupported components" onCancel={close}>
      <header>
        <b>Unsupported components</b>
        <button aria-label="Close explanations" onClick={close}><X size={17}/></button>
      </header>
      <p>Here’s why Pentomi skipped these styles and how to record them.</p>
      <ul>{Array.from(items, ([id, item]) => ({ id, ...item }))
        .sort((a, b) => Number(b.id === first) - Number(a.id === first))
        .map(({ id, name, file, reason }) =>
          <li key={id} data-selected={id === first}>
            <b>{name}</b><small>{file}</small>
            <div>{reason}</div>
          </li>)}
        {!items.size && <li>No remaining issues on this page.</li>}
      </ul>
    </dialog>}
  </>
}
