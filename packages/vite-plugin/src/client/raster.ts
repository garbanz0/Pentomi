// Build an inert, self-contained drawing. Never clone app markup, scripts,
// attributes, links, CSS variables or form values into the image.
const svg = 'http://www.w3.org/2000/svg'
const shapes = new Set('svg g path rect circle ellipse polygon polyline line'.split(' '))
const geometry = 'viewBox preserveAspectRatio d points x y x1 y1 x2 y2 cx cy r rx ry width height'.split(' ')
const tags = new Set(('div span button a img article section main header footer aside nav ul ol li p ' +
  'h1 h2 h3 h4 h5 h6 b i em strong time small s u code pre br hr figure figcaption blockquote').split(' '))
const privateArea = 'form,input,textarea,select,[contenteditable],[data-private],[data-pentomi-private],[role=textbox]'
export function excluded(root: HTMLElement) {
  return !!(root.closest(privateArea) || root.querySelector(privateArea))
}
const paint = ('display position inset z-index box-sizing width height margin padding overflow ' +
  'border-top border-right border-bottom border-left border-radius background-color color opacity box-shadow ' +
  'object-fit object-position flex flex-flow order gap grid-template-columns grid-template-rows grid-column grid-row ' +
  'align-self align-items justify-self justify-items align-content justify-content vertical-align ' +
  'font-size font-weight font-style font-family line-height letter-spacing word-spacing white-space text-align ' +
  'text-transform text-decoration text-overflow word-break overflow-wrap direction ' +
  'fill fill-rule fill-opacity stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray ' +
  'transform transform-origin rotate scale translate').split(' ')

function surface(width: number, height: number, zoom: number) {
  const scale = Math.min(zoom, 512 / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  return canvas
}

// Reuse decoded, same-origin pixels. No fetch, source URL or image metadata
// leaves the original element, even if the component has a srcset.
function checkImage(image: HTMLImageElement) {
  const url = new URL(image.currentSrc)
  if (!image.complete || !image.naturalWidth || url.origin !== location.origin ||
      (url.protocol !== 'http:' && url.protocol !== 'https:')) throw Error()
}

function pixels(image: HTMLImageElement) {
  checkImage(image)
  const canvas = surface(image.naturalWidth, image.naturalHeight, 1)
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL()
}

// Plain photos can go straight to the output canvas, avoiding a PNG encode
// and decode. Let the browser lay out borders, padding and object-fit crops.
function photo(root: HTMLImageElement, style: CSSStyleDeclaration, canvas: HTMLCanvasElement) {
  const { width, height } = canvas
  const radius = style.borderRadius
  if (style.borderWidth !== '0px' || style.padding !== '0px' || style.opacity !== '1' ||
      style.backgroundColor !== 'rgba(0, 0, 0, 0)' || !/^\d+(\.\d+)?(%|px)$/.test(radius) ||
      root.naturalWidth * height !== root.naturalHeight * width ||
      !['fill', 'contain', 'cover'].includes(style.objectFit)) return false
  checkImage(root)
  const corners = radius.endsWith('%') ? parseFloat(radius) / 100 : parseFloat(radius) / parseFloat(style.width)
  const c = canvas.getContext('2d')!
  c.beginPath()
  c.roundRect(0, 0, width, height, { x: corners * width, y: corners * (radius.endsWith('%') ? height : width) })
  c.clip()
  c.drawImage(root, 0, 0, width, height)
  return true
}

async function webp(canvas: HTMLCanvasElement) {
  const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
  let alpha = 3
  while (alpha < data.length && !data[alpha]) alpha += 4
  if (alpha >= data.length) return null
  for (const quality of [.82, .64, .48]) {
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', quality))
    if (blob?.type !== 'image/webp') return null
    if (blob.size > 96 * 1024) continue
    return new Promise<string | null>(resolve => {
      const reader = new FileReader()
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null)
      reader.readAsDataURL(blob)
    })
  }
  return null
}

export async function rasterize(root: HTMLElement): Promise<string | null> {
  try {
    if (excluded(root)) return null
    const { width, height } = root.getBoundingClientRect()
    if (!width || !height || width > 8192 || height > 8192) return null
    const doc = document.implementation.createHTMLDocument()
    const picture = doc.createElementNS(svg, 'svg')
    const frame = doc.createElementNS(svg, 'foreignObject')
    const canvas = surface(width, height, 2)
    picture.setAttribute('width', String(canvas.width))
    picture.setAttribute('height', String(canvas.height))
    picture.setAttribute('viewBox', `0 0 ${width} ${height}`)
    frame.setAttribute('width', String(width))
    frame.setAttribute('height', String(height))
    picture.append(frame)

    let elements = 0, images = 0, text = ''
    function copy(source: Element, parent: Element) {
      if (++elements > 100 || source.shadowRoot) throw Error()
      const style = getComputedStyle(source)
      if (style.display === 'none' || style.visibility !== 'visible' || style.opacity === '0') return
      const security = style.getPropertyValue('-webkit-text-security')
      if (style.clip !== 'auto' || style.clipPath !== 'none' || style.maskImage !== 'none' ||
          style.filter !== 'none' || style.backgroundImage !== 'none' ||
          style.contentVisibility === 'hidden' || (security && security !== 'none')) throw Error()
      if (source === root && root instanceof HTMLImageElement && photo(root, style, canvas)) return true
      const name = source.localName
      const shape = source.namespaceURI === svg
      if (!(shape ? shapes : tags).has(name)) throw Error()
      const node = shape ? doc.createElementNS(svg, name) : doc.createElement(name)
      if (shape) {
        for (const key of geometry) {
          const value = source.getAttribute(key)
          if (value !== null) node.setAttribute(key, value)
        }
      }
      if (source instanceof HTMLImageElement) {
        if (++images > 2) throw Error()
        node.setAttribute('src', pixels(source))
      }
      for (const key of paint) {
        const value = style.getPropertyValue(key)
        if (/url\(/i.test(value)) throw Error()
        if (value) node.style.setProperty(key, value)
      }
      if (source === root) {
        Object.assign(node.style, {
          position: 'relative', inset: 'auto', margin: '0', boxSizing: 'border-box',
          width: width + 'px', height: height + 'px', transform: 'none', translate: 'none', scale: 'none',
        })
      }
      parent.append(node)
      for (const child of source.childNodes) {
        if (child instanceof Element) copy(child, node)
        else if (child instanceof Text) {
          if (text.length + child.length > 4096) throw Error()
          text += child.data
          node.append(child.data)
        }
      }
    }
    if (copy(root, frame)) return await webp(canvas)
    if (!frame.firstChild || /bearer\s+\S+|[\w-]{32,}/i.test(text)) return null
    const xml = new XMLSerializer().serializeToString(picture)
    if (xml.length > 2_000_000) return null
    const image = new Image()
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml)
    await image.decode()
    canvas.getContext('2d')!.drawImage(image, 0, 0)
    return await webp(canvas)
  } catch { /* Missing assets, CSP, unsupported markup and tainted canvas all skip the thumbnail. */ }
  return null
}
