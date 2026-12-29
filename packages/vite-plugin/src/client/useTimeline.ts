import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { HistoryCounts } from '../recorder'
import type { Recovery, TimelineReply, Version, WriteReply } from '../timeline'
import { scopeMatches, type Target } from './targets'

interface History extends Partial<Recovery> {
  versions: Version[]
  css: string
  projectId?: string
  error?: string
  owner?: HTMLElement
  key?: string
  targetId?: string
}

const empty: History = { versions: [], css: '' }

// For a class helper, history contains only the chosen argument. Borrow the
// surrounding arguments from React, checking the real output before preview.
export function helperClass(element: HTMLElement, current: string, value: string) {
  const { pentomiBefore, pentomiLiteral, pentomiAfter } = element.dataset
  if (pentomiBefore === undefined || pentomiAfter === undefined || pentomiLiteral !== current) return null
  return [pentomiBefore, value, pentomiAfter].filter(Boolean).join(' ')
}

const mismatched = 'The class helper output changed. Check the live style and try again.'

// Only the live root is borrowed for preview. React still owns the node, its
// children and its listeners. A newer class from Fast Refresh takes precedence.
function preview(element: HTMLElement, value: string, css: string, id: number, reset: () => void) {
  // SVG roots expose className as a read-only SVGAnimatedString.
  const original = element.getAttribute('class')
  const sheet = document.createElement('style')
  sheet.textContent = css
  document.head.append(sheet)
  element.dataset.pentomiPreview = ''
  element.dataset.pentomiSave = String(id)
  element.setAttribute('class', value)
  let changed = false
  const observer = new MutationObserver(records => {
    changed ||= records.some(record => record.attributeName === 'class')
    reset()
  })
  observer.observe(element, {
    attributes: true,
    attributeFilter: ['class', 'data-pentomi-before', 'data-pentomi-after', 'data-pentomi-literal'],
  })
  return () => {
    const pending = observer.takeRecords().some(record => record.attributeName === 'class')
    observer.disconnect()
    if (!changed && !pending && element.getAttribute('class') === value) {
      if (original === null) element.removeAttribute('class')
      else element.setAttribute('class', original)
    }
    delete element.dataset.pentomiPreview
    delete element.dataset.pentomiSave
    sheet.remove()
  }
}

export function useTimeline(target: Target | null | undefined) {
  const element = target?.element
  const file = target?.file
  const key = target?.key
  const [history, setHistory] = useState<History>(empty)
  const pending = useRef<string | null>(null)
  const afterRefresh = useRef<(() => void) | null>(null)
  const [writing, setWriting] = useState(false)
  const [notice, setNotice] = useState('')
  const [result, setResult] = useState('')
  useLayoutEffect(() => {
    if (!result) return
    const timeout = window.setTimeout(() => setResult(''), 2600)
    return () => clearTimeout(timeout)
  }, [result])

  const invalidate = useCallback((message = 'The file changed. Review the latest source before restoring.') => {
    if (!pending.current) setNotice(message)
  }, [])
  // Distance from the latest save also handles input during the initial request.
  const [back, setBack] = useState(0)
  const [comparison, setComparison] = useState<'off' | 'button' | 'held'>('off')
  const comparing = comparison !== 'off'
  const reset = useCallback(() => {
    setBack(0)
    setComparison('off')
  }, [])
  const refreshed = useCallback(() => {
    if (afterRefresh.current) afterRefresh.current()
    else reset()
  }, [reset])

  useLayoutEffect(() => {
    reset()
    setHistory(empty)
    pending.current = null
    setWriting(false)
    setNotice('')
    setResult('')
    if (!element || !file || !key) return
    const hot = import.meta.hot
    if (!hot) {
      setHistory({ ...empty, error: 'Offline' })
      return
    }
    let requestId: string
    let count: number | undefined
    const request = () => {
      requestId = crypto.randomUUID()
      hot.send('pentomi:request-versions', { requestId, file, name: key, includeGit: true })
    }
    const receive = (reply: TimelineReply) => {
      if (reply.requestId !== requestId) return
      if ('error' in reply) {
        setHistory({ ...empty, error: reply.error })
        return
      }
      count = reply.versions.length
      setBack(offset => Math.min(offset, Math.max(0, reply.versions.length - 1)))
      if (!count) return setHistory({ ...empty, error: 'No recorded styles' })
      setHistory(previous => {
        // An edit elsewhere in this file changes undo eligibility even if
        // this branch has no new saves. Keep the preview in place in that case.
        const same = previous.targetId === reply.targetId && previous.versions.at(-1)?.id === reply.versions.at(-1)?.id
        return { ...reply, owner: element, key, versions: same ? previous.versions : reply.versions }
      })
    }
    const update = (counts: HistoryCounts) => {
      if (!Object.hasOwn(counts, file)) return
      const next = counts[file]?.[key]
      // A successful write requests a fresh timeline once React takes over the preview.
      if (pending.current && next !== undefined) return
      if (next === count && next !== undefined) return request()
      if (count !== undefined) reset()
      count = next
      if (next === undefined) {
        requestId = ''
        setHistory({ ...empty, error: 'Offline' })
      } else {
        setHistory(empty)
        request()
      }
    }
    let refreshTimeout: number | undefined
    // The review can unmount on a save. Keep its reply listener with the selected root.
    const written = (reply: WriteReply) => {
      if (reply.requestId !== pending.current) return
      function finish() {
        clearTimeout(refreshTimeout)
        afterRefresh.current = null
        pending.current = null
        setWriting(false)
        if ('error' in reply) {
          setNotice(reply.error)
        } else {
          reset()
          setResult(reply.undoId ? 'Restored' : 'Restore undone')
          setHistory(previous => ({ ...previous, undoId: reply.undoId }))
        }
        request()
      }
      // File watches can lag the engine. Removing preview now would briefly
      // put the old style back. Wait for the existing class observer instead.
      if ('ok' in reply && reply.undoId && element.hasAttribute('data-pentomi-preview')) {
        afterRefresh.current = finish
        refreshTimeout = window.setTimeout(finish, 2000)
      } else finish()
    }
    hot.on('pentomi:write', written)
    hot.on('pentomi:versions', receive)
    hot.on('pentomi:counts', update)
    request()
    return () => {
      clearTimeout(refreshTimeout)
      afterRefresh.current = null
      hot.off('pentomi:versions', receive)
      hot.off('pentomi:counts', update)
      hot.off('pentomi:write', written)
    }
  }, [element, file, key, reset])

  const { versions, css, error } = history
  const selected = history.owner === element && history.key === key
  const targetId = selected ? history.targetId : undefined
  const last = versions.length - 1
  const index = Math.max(0, last - back)
  const previous = selected && index < last && !comparing ? versions[index] : null
  const helper = key?.split('#')[3]
  const current = versions[last]?.className
  function write(action: { versionId: number; reviewId: string } | { undoId: string }) {
    const hot = import.meta.hot
    if (!hot || pending.current || !targetId || !target) return
    if (!scopeMatches(target)) {
      invalidate('Matching instances changed. Review the selection again.')
      return
    }
    if (helper && target.instances.some(node => {
      const style = helperClass(node, current, node === element && previous ? previous.className : current)
      return style === null || node.getAttribute('class') !== style
    })) {
      reset()
      invalidate(mismatched)
      return
    }
    pending.current = crypto.randomUUID()
    setWriting(true)
    setNotice('')
    setResult('')
    const event = 'undoId' in action ? 'pentomi:request-undo' : 'pentomi:request-restore'
    hot.send(event, { requestId: pending.current, targetId, ...action })
  }
  useLayoutEffect(() => {
    if (!element || !previous) return
    const value = helper ? helperClass(element, current, previous.className) : previous.className
    if (value === null || (helper && helperClass(element, current, current) !== element.getAttribute('class'))) {
      reset()
      invalidate(mismatched)
      return
    }
    return preview(element, value, css, previous.id, refreshed)
  }, [element, previous, css, refreshed, helper, current, reset, invalidate])

  const step = useCallback((direction: number) => {
    if (pending.current) return
    setNotice('')
    setResult('')
    setComparison('off')
    setBack(value => Math.max(0, Math.min(last < 0 ? Infinity : last, value - direction)))
  }, [last])

  // A window switch can swallow keyup. Leave a comparison toggled with
  // the button alone, even if focus changes.
  useLayoutEffect(() => {
    if (comparison !== 'held') return
    function release() {
      setComparison(mode => mode === 'held' ? 'off' : mode)
    }
    function keyup(event: KeyboardEvent) {
      if (event.key !== ' ') return
      event.preventDefault()
      event.stopPropagation()
      release()
    }
    window.addEventListener('keyup', keyup, true)
    window.addEventListener('blur', release, true)
    return () => {
      window.removeEventListener('keyup', keyup, true)
      window.removeEventListener('blur', release, true)
    }
  }, [comparison])

  const canCompare = selected && index < last && !writing
  useLayoutEffect(() => {
    if (!element || error || last === 0) return
    function inChanges(event: Event) {
      return event.composedPath().some(node => node instanceof Element && node.hasAttribute('data-pentomi-changes'))
    }
    function inHistory(event: Event) {
      return event.composedPath().some(node => node instanceof Element && node.hasAttribute('data-pentomi-history'))
    }
    function key(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.defaultPrevented || inHistory(event)) return
      if (event.key === ' ' && !event.shiftKey && canCompare) {
        // Inside the shadow root, buttons and text fields keep their native Space action.
        const focus = event.composedPath()[0]
        if (!(event.target instanceof Element && event.target.localName === 'pentomi-inspector' &&
              focus instanceof HTMLElement && focus.localName === 'aside')) return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) setComparison(mode => mode === 'off' ? 'held' : mode)
        return
      }
      if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && inChanges(event)) return
      const older = event.key === 'ArrowLeft' || event.key === 'ArrowUp'
      if (!older && event.key !== 'ArrowRight' && event.key !== 'ArrowDown') return
      event.preventDefault()
      event.stopPropagation()
      step(older ? -1 : 1)
    }
    let distance = 0
    let time = 0
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return
      if (inChanges(event) || inHistory(event)) return
      event.preventDefault()
      event.stopPropagation()
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
      if (!delta) return
      if (event.timeStamp - time > 160 || distance * delta < 0) distance = 0
      time = event.timeStamp
      distance += event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? delta : Math.sign(delta) * 48
      if (Math.abs(distance) >= 48) {
        step(Math.sign(distance))
        distance = 0
      }
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('wheel', wheel, { capture: true, passive: false })
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('wheel', wheel, true)
    }
  }, [element, error, last, step, canCompare])

  return {
    versions, index, comparing, error, step, projectId: history.projectId,
    targetId, write, writing, notice, result, invalidate, undoId: history.undoId,
    undoDepth: history.undoDepth ?? 0, undoTarget: history.undoTarget, undoStale: history.undoStale,
    dismiss: () => setNotice(''),
    compare: () => { if (!pending.current) setComparison(mode => mode === 'off' ? 'button' : 'off') },
    select: (i: number) => {
      if (pending.current) return
      setNotice('')
      setResult('')
      setBack(last - i)
      setComparison('off')
    },
  }
}

export type Timeline = ReturnType<typeof useTimeline>
