import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'

const renderer = '/@fs' + resolve('packages/vite-plugin/src/client/raster.ts')

test('Sonora renders isolated transparent thumbnails from the real icon and cover', async ({ page }) => {
  await page.goto('/')
  await page.locator('[data-pentomi-component="AlbumArt"]').waitFor()
  await page.evaluate(async path => {
    await import(path)
    await Promise.all([...document.images].map(image => image.decode()))
  }, renderer)
  const requests: string[] = []
  page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()) })
  const images = await page.evaluate(async path => {
    const { rasterize } = await import(path)
    return Promise.all(['PlayButton', 'AlbumArt'].map(async name => {
      const element = document.querySelector<HTMLElement>(`[data-pentomi-component="${name}"]`)!
      const before = element.outerHTML
      const url = await rasterize(element)
      if (!url) throw Error('Missing image of ' + name)
      const image = new Image()
      image.src = url
      await image.decode()
      const canvas = document.createElement('canvas')
      const w = canvas.width = image.width
      const h = canvas.height = image.height
      const context = canvas.getContext('2d', { willReadFrequently: true })!
      context.drawImage(image, 0, 0)
      const pixel = (x: number, y: number) => Array.from(context.getImageData(x, y, 1, 1).data)
      return {
        unchanged: before === element.outerHTML, w, h, type: url.split(',')[0], size: atob(url.split(',')[1]).length,
        corner: pixel(0, 0), middle: pixel(w / 2, h / 2), side: pixel(w / 6, h / 2),
      }
    }))
  }, renderer)
  for (const image of images) {
    expect(image.unchanged).toBe(true)
    expect(image.type).toBe('data:image/webp;base64')
    expect(image.size).toBeLessThanOrEqual(96 * 1024)
    expect(Math.max(image.w, image.h)).toBeLessThanOrEqual(512)
    expect(image.corner[3]).toBe(0)
    expect(image.middle[3]).toBe(255)
    expect(image.side[3]).toBe(255)
    expect(image.middle).not.toEqual(image.side)
  }
  // The dark SVG path should remain legible against every Sonora button colour.
  expect(images[0].middle[1]).toBeLessThan(55)
  expect(images[0].side[1]).toBeGreaterThan(140)
  expect(requests).toEqual([])
})

test('the renderer skips sensitive and unsupported content without editing the source DOM', async ({ page }) => {
  await page.goto('/')
  const result = await page.evaluate(async path => {
    const { rasterize } = await import(path)
    const sample = document.createElement('section')
    sample.style.cssText = 'position:fixed;left:-1000px;top:0;padding:8px;background:white;color:black'
    document.body.append(sample)
    const exported: string[] = []
    const changed: string[] = []
    const cases = {
      button: '<button>Continue</button>',
      form: '<form><button>Submit</button></form>',
      input: '<input type="password" value="sample">',
      private: '<span data-pentomi-private>Private</span>',
      editable: '<span contenteditable>Draft</span>',
      token: '<span>Bearer </span><b>sample</b>',
      media: '<video></video>',
      custom: '<custom-card>Hidden</custom-card>',
      masked: '<span style="clip-path:circle(0)">Hidden</span>',
      image: '<img alt="Unavailable">',
      use: '<svg><use href="#sample"></use></svg>',
    }
    for (const [name, html] of Object.entries(cases)) {
      sample.innerHTML = html
      const before = sample.outerHTML
      if (await rasterize(sample)) exported.push(name)
      if (before !== sample.outerHTML) changed.push(name)
    }
    sample.remove()
    return { exported, changed }
  }, renderer)
  expect(result).toEqual({ exported: ['button'], changed: [] })
})
