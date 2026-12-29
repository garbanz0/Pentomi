import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { parseStyles } from '../apps/mac/site-css.mjs'
import { harness } from './support/external.mjs'

function rules(css, inline = '') {
  const result = []
  for (const [text, kind] of [[css, 'linked'], [inline, 'inline']]) {
    const { rules, issues } = parseStyles(text, { file: 'styles.css', kind })
    assert.deepEqual(issues, [])
    result.push(...rules.map(rule => ({ ...rule, kind })))
  }
  return result
}

async function setup(t, css, inline = '', extra = '', trace) {
  const { page } = await harness(t)
  const requests = []
  await page.route('**/*', route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/') {
      const input = '<input class="card" style="' + inline + '" value="Original">'
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><style>' + extra + css + '</style>' + input + input,
      })
    }
    if (['/site-trace.mjs', '/site-overlay.mjs'].includes(pathname)) {
      return route.fulfill({ contentType: 'text/javascript', body: readFileSync('apps/mac' + pathname) })
    }
    requests.push(route.request().url())
    return route.abort()
  })
  await page.goto('http://site.test/')
  await page.evaluate(async ({ live, trace }) => {
    const { createOverlay } = await import('./site-overlay.mjs')
    window.overlay = createOverlay(document.querySelector('input'), live, trace)
  }, { live: rules(css, inline), trace })
  const preview = (css, inline) => page.evaluate(previous => overlay.preview(previous), rules(css, inline))
  const clear = () => page.evaluate(() => overlay.clear())
  const cards = page.locator('input')
  return { page, preview, clear, requests, first: cards.first(), second: cards.last() }
}

test('the overlay ranks active longhands and leaves focus, text selection, attributes, clones and siblings intact', async t => {
  const inline = 'border-radius: 30px ; padding-right: 2px'
  const { page, first, second, preview, clear } = await setup(t,
    '.card { padding: 12px; background: white; border: 1px solid var(--brand) }',
    inline, ':root { --brand: #ff00ff } input { transition: padding 2s, background 2s, border-radius 2s }')
  await first.fill('Unsaved')
  await first.evaluate(el => {
    el.setSelectionRange(1, 4)
    window.changes = []
    new MutationObserver(records => changes.push(...records)).observe(el, { attributes: true })
  })
  const css = [
    '.card { padding: 3px; padding: 4px 5px; border: 3px solid var(--brand) }',
    '#unrelated, input { padding: 20px }',
    '@media print { .card { padding: 40px !important } }',
    '@supports (display: grid) { .card { padding-inline-start: 8px; background: var(--brand) } }',
    'input { padding-right: 18px !important }',
  ].join('\n')
  assert.equal(await preview(css, 'border-radius: 4px 7px; padding-right: 10px'), '')
  await expect(first).toHaveCSS('border-top-left-radius', '4px')
  await expect(first).toHaveCSS('border-top-right-radius', '7px')
  await expect(first).toHaveCSS('border-top-width', '3px')
  await expect(first).toHaveCSS('background-color', 'rgb(255, 0, 255)')
  await expect(first).toHaveCSS('padding', '4px 18px 4px 8px')
  await expect(first).toHaveAttribute('style', inline)
  await expect(second).toHaveCSS('padding', '12px 2px 12px 12px')
  await expect(second).toHaveCSS('border-top-left-radius', '30px')
  assert.deepEqual(await first.evaluate(el => {
    const copy = el.cloneNode(true)
    el.after(copy)
    const result = [getComputedStyle(copy).borderTopLeftRadius, copy.getAnimations().length]
    copy.remove()
    return result
  }), ['30px', 0])
  await clear()
  await clear()
  await expect(first).toHaveCSS('border-top-left-radius', '30px')
  await expect(first).toHaveCSS('padding', '12px 2px 12px 12px')
  await expect(first).toBeFocused()
  await expect(first).toHaveValue('Unsaved')
  assert.deepEqual(await page.evaluate(() => {
    const el = document.activeElement
    return [el.selectionStart, el.selectionEnd, el.getAnimations().length, changes.length]
  }), [1, 4, 0, 0])
})

test('missing earlier properties reveal native defaults and a blocked stop always clears an earlier preview', async t => {
  const { first, preview } = await setup(t, '.card { padding: 13px; color: red !important }')
  const native = await first.evaluate(el => {
    const input = document.createElement('input')
    // WebKit adjusts native padding when a control gets a custom background.
    input.style.cssText = 'color: red; background: #123456'
    el.after(input)
    const top = getComputedStyle(input).paddingTop
    input.remove()
    return top
  })
  assert.equal(await preview('input { color: red; background: #123456 }'), '')
  await expect(first).toHaveCSS('padding-top', native)
  await expect(first).toHaveCSS('background-color', 'rgb(18, 52, 86)')
  assert.match(await preview('input { padding: 3px; color: blue }'), /!important/)
  await expect(first).toHaveCSS('padding-top', '13px')
  assert.match(await preview('input { color: red; padding: 13px } @media print { input { color: purple } }'), /No active/)
  assert.match(await preview('.renamed { padding: 3px }'), /could not be matched/)
  await first.evaluate(el => el.replaceWith(el.cloneNode()))
  assert.match(await preview('input { color: red; padding: 8px }'), /could not be matched/)
  await expect(first).toHaveCSS('padding-top', '13px')
})

test('a runtime important shorthand cannot leave a misleading partial preview', async t => {
  const { preview, first } = await setup(t, '.card { color: red; padding: 20px }', '',
    '.card[value] { padding: 6px !important }', { rules: rules('.card[value] { padding: 6px !important }') })
  assert.match(await preview('input { color: blue; padding: 1px }'), /!important/)
  await expect(first).toHaveCSS('padding-top', '6px')
  await expect(first).toHaveCSS('color', 'rgb(255, 0, 0)')
})

test('historical CSS cannot load resources, start site animations or install custom properties', async t => {
  const { first, page, preview, requests } = await setup(t, '.card { color: red }', '',
    '@font-face { font-family: Old; src: url(/old.woff2) } :root { --photo: url(/inherited) }')
  for (const declaration of [
    'background: url(/image)', 'background-image: image-set("/set" 1x)',
    'background: var(--photo)', 'background-image: var(--absent, url(/fallback))',
    'border-image: url(/frame) 10', 'cursor: url(/cursor), auto', 'content: url(/content)',
    'font-family: Old', 'animation: old 1s', 'filter: url(/effect)', '--photo: url(/old)',
    'color: var(--absent, url(/ink))', String.raw`background: u\72l(/escaped)`,
  ]) {
    assert.match(await preview('input { color: blue; ' + declaration + ' }'), /cannot be previewed|could not be matched/, declaration)
    await expect(first).toHaveCSS('color', 'rgb(255, 0, 0)')
  }
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await first.evaluate(el => el.getAnimations().length), 0)
  assert.deepEqual(requests, [])
})
