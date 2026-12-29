import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { connectManager } from '../apps/mac/probe.mjs'
import { harness } from './support/external.mjs'

const file = 'src/components/Reserve.tsx'
const first = 'rounded-full bg-[#cec0fa] px-6 py-3'
const middle = 'rounded-xl bg-apricot px-6 py-3'
const latest = 'rounded-md bg-[#b7e9ce] px-6 py-3'
const alternate = 'rounded-md border border-stone-300 px-6 py-3'
const source = `export function Reserve({ available, label }) {
  const style = available ? '${first}' : '${alternate}'
  return <button className={style} onClick={() => document.title = 'open'}>{label}</button>
}`
const current = source.replace(first, latest)

// Two matching instances and a different conditional branch. Remount just
// the second button to change its identity without changing the count.
const schedule = `import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { Reserve } from '@/components/Reserve'
import './index.css'

function Location({ tone }) { return <span className={\`text-sm \${tone}\`}>East London</span> }
function Profile(props) { return <a className="text-sm underline" {...props}>My bookings</a> }
function Schedule() {
  const [revision, change] = useState(0)
  useEffect(() => {
    const replace = () => change(v => v + 1)
    window.addEventListener('replace-session', replace)
    return () => window.removeEventListener('replace-session', replace)
  }, [])
  return <main>
    <nav className="flex items-center gap-6 border-b border-stone-300 py-6">
      <b className="mr-auto text-xl tracking-tight">Clay Studio</b>
      <Location tone="text-stone-500"/><Profile href="#bookings"/>
    </nav>
    <h1 className="py-12 font-serif text-5xl tracking-tight">Weekend workshops</h1>
    {['Wheel throwing', 'Glazing basics', 'Hand building'].map((name, i) =>
      <article key={name} className="flex h-44 items-center justify-between border-t border-stone-300">
        <div>
          <small className="uppercase tracking-widest text-stone-500">{['Sat 10am','Sat 2pm','Sun 10am'][i]}</small>
          <h2 className="mt-2 font-serif text-3xl">{name}</h2>
        </div>
        <div className="flex items-center gap-14">
          <Reserve key={i === 2 ? revision : 0} available={i !== 1} label={['Book Saturday', 'Join waitlist', 'Book Sunday'][i]}/>
          {i === 1 && <small className="hidden text-stone-500 sm:block">Fully booked</small>}
        </div>
      </article>)}
  </main>
}
createRoot(document.querySelector('#app')).render(<Schedule/>)`

test('shared review tracks the exact mounts and successive undos preserve editor changes', { timeout: 120_000 }, async t => {
  const { page, connect, action, versions, create } = await harness(t)
  const app = create()
  app.save('package.json', JSON.stringify({ type: 'module', dependencies: { react: '19', vite: '8' } }))
  app.save(file, source)
  app.save('src/main.tsx', schedule)
  app.save('src/index.css', app.read('src/index.css') + `
    body { background:#faf7f2; color:#292619 }
    main { width:min(880px, 92%); margin:auto }
  `)
  const lead = action('Book Saturday')
  const follow = action('Book Sunday')
  const waitlist = action('Join waitlist')
  const inspector = page.locator('pentomi-inspector')
  const review = page.getByRole('region', { name: 'Restore preview' })
  const matches = inspector.locator('[data-pentomi-match]')
  const recovery = inspector.locator('.recovery')
  const undo = action('Undo all 2')
  const confirm = action('Restore all 2')
  const desktop = { width: 1280, height: 800 }
  const escape = () => page.keyboard.press('Escape')
  async function snap(name) {
    if (process.env.PENTOMI_SAFETY_SHOTS) {
      await page.screenshot({ path: join(process.env.PENTOMI_SAFETY_SHOTS, name + '.png') })
    }
  }
  async function pick(button, count) {
    await action('Inspect').click()
    await button.click()
    await versions(count)
  }
  async function rewind(number) {
    await page.getByRole('button', { name: /^Browse history/ }).click()
    await page.getByRole('button', { name: new RegExp('^Preview version ' + number + ',') }).click()
    await action('Review restore').click()
    await expect(confirm).toBeVisible()
  }
  async function checkSource(expected, style) {
    assert.equal(app.read(file), expected)
    await expect(lead).toHaveClass(style)
    await expect(follow).toHaveClass(style)
    await expect(waitlist).toHaveClass(alternate)
  }
  await page.setViewportSize(desktop)
  async function exercise() {
    await pick(lead, '1 version')
    app.save(file, source.replace(first, middle))
    await versions('2 versions')
    app.save(file, current)
    await versions('3 versions')
    await checkSource(current, latest)

    await rewind(2)
    await expect(lead).toHaveCSS('background-color', 'rgb(255, 169, 96)')
    await expect(follow).toHaveClass(latest)
    await expect(waitlist).toHaveClass(alternate)
    await expect(review).toContainText(file + ':2')
    await expect(review).toContainText('2 matching instances')
    await expect(review.getByRole('group', { name: 'Class changes' })).toContainText(/preview/i)
    await expect(review).toContainText('every page')
    assert.deepEqual(await review.locator('code').allTextContents(), [latest, middle])
    assert.equal(app.read(file), current)
    await expect(matches).toHaveCount(2)
    for (const [kind, button] of [['preview', lead], ['shared', follow]]) {
      const overlay = inspector.locator('[data-pentomi-match="' + kind + '"]')
      await expect(overlay).toBeInViewport()
      const box = await button.boundingBox()
      const ring = await overlay.boundingBox()
      assert.ok(Math.abs(ring.x + ring.width / 2 - box.x - box.width / 2) < 2)
      assert.ok(Math.abs(ring.y + ring.height / 2 - box.y - box.height / 2) < 2)
    }
    await snap('Review')
    await action('Show matches').click()
    const navigation = page.getByRole('dialog', { name: 'Matching instances' })
    await expect(navigation).toContainText('1 of 2')
    await snap('Matches')
    await page.keyboard.press('ArrowRight')
    await expect(navigation).toContainText('2 of 2')
    await page.keyboard.press('ArrowLeft')
    await expect(navigation).toContainText('1 of 2')
    await escape()
    await expect(action('Show matches')).toBeFocused()
    await expect(lead).toHaveClass(middle)

    // CSS can hide a matching mount without removing it from the edit.
    await follow.evaluate(button => { button.hidden = true })
    await expect(review).toContainText('1 hidden')
    await expect(matches).toHaveCount(1)
    await expect(confirm).toBeVisible()
    await page.locator('article button[hidden]').evaluate(button => { button.hidden = false })
    await expect(matches).toHaveCount(2)

    await page.setViewportSize({ width: 390, height: 844 })
    await expect(review).toBeVisible()
    await snap('Compact')
    await confirm.click({ trial: true })
    await page.setViewportSize({ width: 1280, height: 580 })
    await expect(follow).not.toBeInViewport()
    await expect(matches).toHaveCount(2)
    await expect(inspector.locator('[data-pentomi-match="shared"]')).not.toBeInViewport()
    const scrollY = () => page.evaluate(() => window.scrollY)
    const originalY = await scrollY()
    await action('Show matches').click()
    await action('Next match').click()
    await expect(follow).toBeInViewport({ ratio: 1 })
    assert.ok(await scrollY() > originalY)
    await expect(follow).toHaveClass(latest)
    await expect(navigation).toContainText('2 of 2')
    await action('Back to review').click()
    await expect.poll(scrollY).toBe(originalY)
    await expect(lead).toBeInViewport({ ratio: 1 })
    await expect(confirm).toBeVisible()
    assert.deepEqual(await review.locator('code').allTextContents(), [latest, middle])
    await page.setViewportSize(desktop)
    await page.evaluate(() => window.dispatchEvent(new Event('replace-session')))
    await expect(review).toBeHidden()
    await expect(confirm).toHaveCount(0)
    assert.equal(app.read(file), current)
    await escape()
    await expect(matches).toHaveCount(0)

    // A handler-only editor save must retire a review even if the branch
    // and the byte length of the file have not changed.
    await pick(lead, '3 versions')
    await rewind(2)
    const saved = current.replace("'open'", "'kept'")
    app.save(file, saved)
    await expect(review).toBeHidden()
    await escape()
    await checkSource(saved, latest)
    await pick(lead, '3 versions')
    await rewind(2)
    await confirm.click()
    await versions('4 versions')
    await checkSource(saved.replace(latest, middle), middle)
    await rewind(1)
    await confirm.click()
    await versions('5 versions')
    await checkSource(saved.replace(latest, first), first)
    await expect(recovery).toContainText('2 undo steps')
    await snap('Recovery')

    // Both steps survive reload and can be undone from the other mount.
    await page.reload()
    await pick(waitlist, '1 version')
    await expect(recovery).toContainText('Reserve')
    await expect(recovery).toContainText('available · true')
    await expect(undo).toHaveCount(0)
    await expect(action('Undo restore')).toHaveCount(0)
    await escape()
    await pick(follow, '5 versions')
    await expect(recovery).toContainText('2 undo steps')
    await undo.click()
    await versions('6 versions')
    await checkSource(saved.replace(latest, middle), middle)
    await expect(recovery).toContainText('1 undo step')
    await undo.click()
    await versions('7 versions')
    await checkSource(saved, latest)
    await expect(undo).toHaveCount(0)

    await rewind(2)
    await confirm.click()
    await versions('8 versions')
    await expect(undo).toBeVisible()
    const edited = saved.replace(latest, middle).replace("'kept'", "'edit'")
    app.save(file, edited)
    await expect(recovery).toContainText('Undo paused')
    await expect(undo).toHaveCount(0)
    await checkSource(edited, middle)
    await snap('Paused')
    await page.reload()
    await pick(lead, '8 versions')
    await expect(recovery).toContainText('Undo paused')
    await expect(undo).toHaveCount(0)
    // A fresh review against the new bytes starts a separate chain.
    await rewind(1)
    await confirm.click()
    await versions('9 versions')
    await expect(recovery).toContainText('1 undo step')
    await undo.click()
    await versions('10 versions')
    await expect(undo).toHaveCount(0)
    await checkSource(edited, middle)
    await escape()
    await lead.click()
    await expect(page).toHaveTitle('edit')
    await action('Inspect').click()
    await action('Unsupported components').click()
    const skipped = page.getByRole('dialog', { name: 'Unsupported components' })
    await expect(skipped).toContainText('Location')
    await expect(skipped).toContainText('Profile')
    await expect(skipped).toContainText(/spread/i)
    await expect(skipped).toContainText(/template/i)
    await expect(skipped).toContainText('src/main.tsx')
    await escape()
    await page.getByRole('link', { name: 'My bookings' }).click()
    await expect(skipped.getByRole('listitem').first()).toContainText('Profile')
    assert.equal(await page.evaluate(() => location.hash), '')
    await snap('Reasons')
    await action('Close explanations').click()
    assert.equal(app.read(file), edited)
    assert.equal(app.read('src/main.tsx'), schedule)
  }

  const bundle = process.env.PENTOMI_TEST_BUNDLE
  if (!bundle) return connect(app, exercise)

  // Run the same assertions through the packaged supervisor and recorder.
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-shared-')))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  const { send } = await connectManager(t, data, bundle)
  const project = await send('add', null, app.root)
  const { url } = await send('start', project.id)
  try {
    await page.goto(url)
    await exercise()
  } finally {
    await page.close()
    await send('stop', project.id)
  }
})
