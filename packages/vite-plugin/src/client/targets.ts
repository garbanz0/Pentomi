import { useLayoutEffect, useState } from 'react'

const selector = '[data-pentomi-component][data-pentomi-file]'

export interface Point { x: number; y: number }
export interface Target {
  element: HTMLElement
  name: string
  file: string
  key: string
  shared: boolean
  instances: readonly HTMLElement[]
  box: DOMRect
  radius: number
  inView: boolean
}

export function owner(node: EventTarget | null) {
  return node instanceof Element ? node.closest<HTMLElement>(selector) : null
}

function styleKey(element: HTMLElement) {
  return element.dataset.pentomiKey ?? element.dataset.pentomiComponent!
}

// The false branch of an equality can cover several different prop values.
export function variantLabel(key: string) {
  const [, test, branch] = key.split('#')
  if (!test) return ''
  const [prop, value] = test.split(/!?=/)
  if (!value) return `${prop} · ${branch === '1' ? 'true' : 'false'}`
  const equal = (branch === '1') !== test.includes('!=')
  return `${prop} ${equal ? '=' : '≠'} ${value}`
}

function sameInstances(a: readonly HTMLElement[], b: readonly HTMLElement[]) {
  return a.length === b.length && a.every((element, i) => element === b[i])
}

// Recheck the exact set at click time, even between React's commit and the
// next animation frame. A new element can take the place of an old one.
export function scopeMatches({ element, file, name, key, shared, instances }: Target) {
  const live = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(node =>
    node.dataset.pentomiFile === file && styleKey(node) === key)
  return live.includes(element) && (shared || live.length === 1) && sameInstances(instances, live) &&
    live.every(node => node.dataset.pentomiComponent === name && node.hasAttribute('data-pentomi-shared') === shared)
}

function measure(element: HTMLElement, instances: readonly HTMLElement[], clipped = false): Target {
  const box = element.getBoundingClientRect()
  const inView = !clipped && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth
  const corner = inView ? getComputedStyle(element).borderTopLeftRadius : ''
  const radius = parseFloat(corner) * (corner.endsWith('%') ? box.width / 100 : 1)
  return {
    element,
    name: element.dataset.pentomiComponent!,
    file: element.dataset.pentomiFile!,
    key: styleKey(element),
    shared: element.hasAttribute('data-pentomi-shared'),
    instances,
    box,
    inView,
    radius: Math.min(radius || 0, box.width / 2, box.height / 2),
  }
}

function unchanged(a: Target, b: Target) {
  return a.element === b.element && a.name === b.name && a.file === b.file &&
    a.key === b.key && a.shared === b.shared && a.instances === b.instances &&
    a.box.x === b.box.x && a.box.y === b.box.y && a.box.width === b.box.width &&
    a.box.height === b.box.height && a.radius === b.radius && a.inView === b.inView
}

const group = (element: HTMLElement) => `${element.dataset.pentomiFile}:${styleKey(element)}`

// Ignore text updates and subtree changes that contain no marked roots.
export function rootsChanged(records: MutationRecord[], marker: string) {
  return records.some(record => record.type === 'attributes' ||
    [...record.addedNodes, ...record.removedNodes].some(node =>
      node instanceof Element && (node.matches(marker) || node.querySelector(marker))))
}

export function useTargets(active: boolean, locked?: HTMLElement) {
  const [view, setView] = useState<{ locked?: HTMLElement; targets: Target[] }>()
  useLayoutEffect(() => {
    if (!active) {
      setView(undefined)
      return
    }
    let frame: number
    let reindex = true
    let groups = new Map<string, HTMLElement[]>()
    let viewportWidth = innerWidth
    let viewportHeight = innerHeight
    const measured = new Map<HTMLElement, Target>()
    const moving = new Set<HTMLElement>()
    const pending = new Set<HTMLElement>()
    const mounts = new MutationObserver(records => { reindex ||= rootsChanged(records, selector) })
    mounts.observe(document, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['data-pentomi-file', 'data-pentomi-component', 'data-pentomi-key', 'data-pentomi-shared'] })
    const viewport = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const node = entry.target as HTMLElement
        if (!measured.has(node)) continue
        if (entry.isIntersecting) moving.add(node)
        else moving.delete(node)
        pending.add(node)
      }
    })
    // Offscreen picker buttons stay keyboard-accessible. A display:none root
    // can appear or disappear without ever crossing the viewport boundary.
    const sizes = new ResizeObserver(entries => {
      for (const entry of entries) pending.add(entry.target as HTMLElement)
    })
    function index() {
      viewport.disconnect()
      sizes.disconnect()
      measured.clear()
      moving.clear()
      pending.clear()
      // A single JSX tag in a list can mount several roots, including hidden ones.
      const key = locked && group(locked)
      const all = Array.from(document.querySelectorAll<HTMLElement>(selector))
        .filter(element => !locked || group(element) === key)
      const byStyle = new Map<string, HTMLElement[]>()
      for (const element of all) {
        const id = group(element)
        const members = byStyle.get(id)
        if (members) members.push(element)
        else byStyle.set(id, [element])
      }
      // Keep a stable scope reference while members move or resize.
      for (const [id, members] of byStyle) {
        const previous = groups.get(id)
        if (previous && sameInstances(previous, members)) byStyle.set(id, previous)
      }
      groups = byStyle
      for (const element of all) {
        measured.set(element, measure(element, groups.get(group(element))!))
        if (locked) moving.add(element)
        else {
          viewport.observe(element)
          sizes.observe(element)
        }
      }
    }
    function update() {
      let changed = reindex || viewportWidth !== innerWidth || viewportHeight !== innerHeight
      if (reindex) {
        index()
        reindex = false
      }
      // CSS transforms can move visible roots without a resize or mutation.
      // In the dial only the selected scope can participate in a review.
      for (const element of moving) pending.add(element)
      for (const element of pending) {
        const prev = measured.get(element)
        if (!prev) continue
        const next = measure(element, prev.instances, !moving.has(element))
        if (!unchanged(prev, next)) {
          measured.set(element, next)
          changed = true
        }
      }
      pending.clear()
      if (changed) {
        viewportWidth = innerWidth
        viewportHeight = innerHeight
        setView({ locked, targets: [...measured.values()].filter(({ box }) => box.width && box.height) })
      }
      frame = requestAnimationFrame(update)
    }
    update()
    return () => {
      cancelAnimationFrame(frame)
      mounts.disconnect()
      viewport.disconnect()
      sizes.disconnect()
    }
  }, [active, locked])
  // On return from the dial, wait for the full picker before focusing its
  // first button. The previous scope might contain only the last selection.
  return view && view.locked === locked ? view.targets : []
}
