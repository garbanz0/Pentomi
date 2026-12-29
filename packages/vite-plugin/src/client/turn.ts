export const STEP = Math.PI / 9

// Keep the original centre for the entire drag, even if the preview resizes.
export function startTurn(cx: number, cy: number, radius: number, x: number, y: number, index: number, last: number) {
  let px = x - cx
  let py = y - cy
  let position = index

  return (x: number, y: number) => {
    const nx = x - cx
    const ny = y - cy
    const dx = nx - px
    const dy = ny - py
    if (!dx && !dy) return { index, position }

    // A straight pass through the hub has no reliable direction. Check the
    // nearest point on the whole segment in case a fast drag skipped the hub.
    const t = Math.max(0, Math.min(1, -(px * dx + py * dy) / (dx * dx + dy * dy)))
    if (Math.hypot(px + t * dx, py + t * dy) >= radius * .28) {
      // The signed angle between samples stays continuous across ±π. Clamp
      // every sample so reversing at either end moves the dial immediately.
      const angle = Math.atan2(px * ny - py * nx, px * nx + py * ny)
      position = Math.max(0, Math.min(last, position + angle / STEP))

      // A small margin on each side of halfway prevents preview flicker.
      const margin = .08
      const distance = position - index
      if (Math.abs(distance) > .5 + margin) {
        index = Math.round(position - Math.sign(distance) * margin)
      }
    }
    px = nx
    py = ny
    return { index, position }
  }
}
