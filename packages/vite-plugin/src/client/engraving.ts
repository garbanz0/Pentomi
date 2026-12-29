// Each band is painted once at display resolution. Only the three rotations and
// the travelling flare need compositing while the dial opens.
type Brush = CanvasRenderingContext2D
const turn = 2 * Math.PI
const mint = '#a2ffce'

function arc(c: Brush, radius: number, color: string, width = 1, start = 0, end = turn) {
  c.beginPath()
  c.arc(0, 0, radius, start, end)
  c.lineWidth = width
  c.strokeStyle = color
  c.stroke()
}

function stroke(c: Brush, color: string, width: number, ...points: number[]) {
  c.beginPath()
  c.moveTo(points[0], points[1])
  for (let i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1])
  c.strokeStyle = color
  c.lineWidth = width
  c.stroke()
}

export function flare(c: Brush, x: number, y: number, size: number) {
  c.save()
  c.translate(x, y)
  c.scale(size, size)
  const light = c.createRadialGradient(0, 0, 0, 0, 0, 24)
  light.addColorStop(0, '#edfff3')
  light.addColorStop(.12, '#61ffb5ce')
  light.addColorStop(.48, '#04e07851')
  light.addColorStop(1, '#00ff8700')
  c.fillStyle = light
  c.fillRect(-24, -24, 48, 48)
  stroke(c, mint, 1.25, -15, 0, 15, 0)
  stroke(c, mint, 1, 0, -7, 0, 7)
  c.restore()
}

// The same geometry and dust pattern should survive resizes and live edits.
function randomSequence() {
  let seed = 45
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
}

function outerRing(c: Brush, r: number) {
  const random = randomSequence()
  const divisions = 5 * Math.round(r / 12)
  arc(c, r, '#42fba5ad', .8)
  arc(c, r - 4, '#45ffa991', .8)
  arc(c, r - 17, '#78ffbee0', 1.25)
  arc(c, r - 20, '#38e485bf', .65)
  for (let i = 0; i < divisions; i++) {
    const major = i % (divisions / 5) === 0
    for (let t = 0; t < 4; t++) {
      const strong = t === 0
      const length = strong ? (major ? 11 : 6) : 2 + random() * 1.6
      stroke(c, strong ? mint : '#4effaf99', strong ? 1.2 : .7, 0, -r, 0, -r - length)
      c.rotate(turn / (divisions * 4))
    }
    // The four ticks above have already advanced one glyph's worth of rotation.
    c.save()
    c.translate(0, -r + 10.5)
    if (major) {
      stroke(c, mint, 1.1, -6, 0, 0, -5, 6, 0, 0, 5, -6, 0)
      stroke(c, mint, 1, -2, 0, 2, 0)
      flare(c, 0, -10, .74)
    } else {
      c.scale(random() < .5 ? -1 : 1, random() < .5 ? -1 : 1)
      stroke(c, '#86ffbcd4', 1.1, -3, 3.5, -3, -3.5, 3, 2.8, 3, -3)
      if (random() < .5) stroke(c, '#88ffcede', .9, -4, 3, 4, -2)
      else stroke(c, '#88ffcede', .9, 0, -3, 0, 3)
    }
    c.restore()
  }
}

function lattice(c: Brush, inner: number, outer: number) {
  const mid = (outer + inner) / 2
  const count = outer > 145 ? 20 : 10
  const step = turn / count
  const x = Math.sin(step / 2) * outer
  const y = Math.cos(step / 2) * outer
  arc(c, mid, '#5bfdac73', .65)
  for (let i = 0; i < count; i++) {
    stroke(c, '#74ffc9da', .95, -x, -y, 0, -inner, x, -y)
    stroke(c, '#3eef9199', .85, -x, -y + 5, 0, -inner - 6, x, -y + 5)
    stroke(c, '#89ffd379', .7, -x, -mid, 0, -outer, x, -mid)
    stroke(c, '#6bffb8d4', .95, 0, -outer, -7, -mid, 0, -inner, 7, -mid, 0, -outer)
    stroke(c, '#adffcb', .9, 0, -mid - 4, -2, -mid, 0, -mid + 4, 2, -mid, 0, -mid - 4)
    arc(c, outer - 3, mint, .95, -Math.PI / 2 + .025, -Math.PI / 2 + step * .4)
    if (i % (count / 5) === 0) flare(c, 0, -outer + 2, .8)
    c.rotate(step)
  }
}

function innerRing(c: Brush, r: number) {
  arc(c, r, '#39ed8791', 1)
  arc(c, r + 3, '#afffd9', 1.5)
  arc(c, r + 6, '#5bffadbf', .7)
  arc(c, r + 11, '#62ffbfde', 1)
  const ticks = 5 * Math.round(r / 4)
  for (let i = 0; i < ticks; i++) {
    stroke(c, '#63ffb7da', .85, 0, -r - 10, 0, -r - (i % 5 ? 8 : 4))
    c.rotate(turn / ticks)
  }
  for (let i = 0; i < 5; i++) {
    arc(c, r - 2, '#42ffb3bd', 1.3, .05, .64)
    arc(c, r + 13, '#73ffce', .75, .5, 1.16)
    flare(c, 0, -r - 3, .86)
    c.rotate(turn / 5)
  }
}

export function engrave(radius: number, bandWidth: number, size: number, pixels: number) {
  const inner = radius - bandWidth
  function plate(paint: (c: Brush) => void) {
    const layer = document.createElement('canvas')
    layer.width = layer.height = pixels
    const c = layer.getContext('2d')!
    c.setTransform(pixels / size, 0, 0, pixels / size, pixels / 2, pixels / 2)
    c.lineCap = 'round'
    c.lineJoin = 'round'
    paint(c)
    return layer
  }

  const aura = plate(c => {
    const light = c.createRadialGradient(0, 0, inner - 18, 0, 0, radius + 23)
    light.addColorStop(0, '#09db7400')
    light.addColorStop(.18, '#08ed885c')
    light.addColorStop(.36, '#079a6338')
    light.addColorStop(.71, '#0de88241')
    light.addColorStop(1, '#00db7c00')
    c.fillStyle = light
    c.fillRect(-size / 2, -size / 2, size, size)
    const random = randomSequence()
    for (let i = 0; i < radius * 2; i++) {
      const angle = random() * turn
      const length = inner - 12 + random() * (radius - inner + 36)
      const d = random() ** 3 * 1.6 + .3
      const x = Math.sin(angle) * length
      const y = Math.cos(angle) * length
      c.fillStyle = '#71ffbeaa'
      c.fillRect(x, y, d, d)
      if (random() > .96) flare(c, x, y, d / 5)
    }
  })
  return {
    aura,
    wheel: plate(c => outerRing(c, radius)),
    middle: plate(c => lattice(c, inner + 12, radius - 20)),
    bezel: plate(c => innerRing(c, inner)),
  }
}
