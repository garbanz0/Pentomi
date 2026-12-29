import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { jsxClass, previewCss } from '../../packages/vite-plugin/src/utilities.ts'

test('preview uses the JSX value and preserves Tailwind arbitrary variants', () => {
  assert.equal(jsxClass('[&>*]:block [&amp;:hover]:bg-red-300'), '[&>*]:block [&:hover]:bg-red-300')
  assert.equal(jsxClass('before:content-["&#65;"]'), 'before:content-["A"]')
  assert.equal(jsxClass("after:content-['&#66;']"), "after:content-['B']")
})

test('historical CSS uses the current theme without emitting the player or Preflight', async () => {
  const root = resolve('apps/playground')
  const css = await previewCss(root, ['font-sans sm:rounded-lg text-fuchsia-500', 'rounded-none'])
  assert.match(css, /@scope/)
  assert.match(css, /DM Sans Variable/)
  assert.match(css, /@media/)
  assert.match(css, /var\(--color-fuchsia-500, oklch/)
  assert.doesNotMatch(css, /\.room|box-sizing: border-box/)
  assert.equal(await previewCss(root, ['rounded-none']), '')
})

test('preview resolves an external app’s Tailwind entry and compiles retired classes against its current theme', async t => {
  const root = mkdtempSync(join(tmpdir(), 'pentomi theme-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'src'))
  mkdirSync(join(root, 'node_modules'))
  symlinkSync(resolve('node_modules/tailwindcss'), join(root, 'node_modules/tailwindcss'), 'junction')
  writeFileSync(join(root, 'src/index.css'), `
    @import url("https://fonts.example.invalid/unused.css");
    @import "tailwindcss";
    @import "./palette.css";
    body { color: red }
  `)
  const palette = join(root, 'src/palette.css')
  const classes = ['bg-hero-ink p-4', 'rounded-full']
  writeFileSync(palette, '@theme { --color-hero-ink: #803041; }')
  const css = await previewCss(root, classes)
  assert.match(css, /@scope/)
  assert.match(css, /\.bg-hero-ink\s*\{\s*background-color: var\(--color-hero-ink, #803041\)/)
  assert.match(css, /\.p-4\s*\{/)
  assert.doesNotMatch(css, /fonts\.example|body|box-sizing: border-box/)
  writeFileSync(palette, '@theme { --color-hero-ink: #653018; }')
  const updated = await previewCss(root, classes, './src/index.css')
  assert.match(updated, /#653018/)
  assert.doesNotMatch(updated, /#803041/)
})

test('the preview entry must be an existing CSS file inside the project', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'pentomi-entry-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'app')
  mkdirSync(root)
  const outside = join(temp, 'other.css')
  writeFileSync(outside, '@theme { --color-foreign: blue; }')
  symlinkSync(outside, join(root, 'file.css'))
  symlinkSync(temp, join(root, 'linked'), 'junction')
  const classes = ['bg-foreign', 'bg-red-100']
  for (const path of [outside, '../other.css', 'src/../../other.css', 'C:\\other.css', 'page.tsx',
    'index.css"; @import "../other.css', 'https://example.invalid/external.css']) {
    await assert.rejects(previewCss(root, classes, path), /project-relative/)
  }
  for (const path of ['file.css', 'linked/other.css']) {
    await assert.rejects(previewCss(root, classes, path), /symlinks/)
  }
  await assert.rejects(previewCss(root, classes, 'missing.css'), /missing\.css.*Tailwind entry/)
  assert.equal(await previewCss(root, ['bg-foreign'], 'missing.css'), '')
})
