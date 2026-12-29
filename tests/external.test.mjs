import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { harness } from './support/external.mjs'

const feature = 'src/components/Feature.tsx'
const badge = 'src/Badge.tsx'
const initial = `import { useState } from 'react'
export function Feature() {
  const [count, setCount] = useState(0)
  return <section className="w-[120vw] min-h-[200vh] bg-apricot p-24">
    <button onClick={() => setCount(count + 1)}>Count {count}</button>
  </section>
}
`
const latest = initial.replace('bg-apricot', 'bg-black').replace('count + 1', 'count + 2')
const label = 'export function Badge() { return <div className="m-24 w-fit rounded-full">Live</div> }'
const editedLabel = label.replace('rounded-full', 'rounded-md')

function featureProject(create) {
  const app = create()
  const { save } = app
  save('src/main.tsx', `import { createRoot } from 'react-dom/client'
    import { Feature } from '@/components/Feature'
    import { Badge } from '@/Badge'
    import './index.css'
    createRoot(document.querySelector('#app')!).render(<><Badge /><Feature /></>)`)
  save(feature, initial)
  save(badge, label)
  return app
}

test('connect keeps identical targets in separate React projects isolated across restarts', async t => {
  const { page, connect, action, versions, create } = await harness(t, [
    '--theme', 'src/index.css', '--target', feature + ':Feature', '--target', badge + ':Badge',
  ])
  const a = featureProject(create)
  const b = featureProject(create)
  const section = page.locator('#app section')
  const counter = section.getByRole('button')
  const first = page.getByRole('button', { name: /^Version 1 ·/ })
  async function select(control = counter) {
    await action('Inspect').click()
    await control.click()
  }

  await connect(a, async () => {
    await select()
    await versions('1 version', 120_000)
    await expect(section).toHaveCSS('background-color', 'rgb(255, 169, 96)')
    a.save(feature, latest)
    await versions('2 versions')
    await expect(section).toHaveCSS('background-color', 'rgb(0, 0, 0)')
    await page.keyboard.press('Escape')
    await select(action('Select Badge'))
    await versions('1 version')
    a.save(badge, editedLabel)
    await versions('2 versions')
  })

  // After the restart the old utility exists only in the selected project's history.
  await connect(a, async () => {
    await select()
    await versions('2 versions')
    assert.equal(await page.evaluate(() => window.scrollY), 0)
    await expect(page.getByRole('img', { name: 'Time dial for Feature' })).toBeInViewport({ ratio: 1 })
    await expect(first).toBeInViewport({ ratio: 1 })
    await first.click()
    await expect(section).toHaveCSS('background-color', 'rgb(255, 169, 96)')
    await action('Compare').click()
    await expect(section).toHaveCSS('background-color', 'rgb(0, 0, 0)')
    await action('Compare').click()
    await action('Review restore').click()
    await expect(page.getByText(feature + ':4', { exact: true })).toBeVisible()
    assert.equal(await page.evaluate(() => window.scrollY), 0)
    assert.equal(a.read(feature), latest)
    await action('Confirm restore').click()
    await versions('3 versions')
    assert.equal(a.read(feature), latest.replace('bg-black', 'bg-apricot'))
    assert.equal(a.read(badge), editedLabel)
    await page.reload()
    await counter.click()
    await expect(counter).toHaveText('Count 2')
    await expect(section).toHaveCSS('background-color', 'rgb(255, 169, 96)')

    // Restoring another file must leave the first undo point intact.
    await select(action('Select Badge'))
    await versions('2 versions')
    await first.click()
    await action('Review restore').click()
    await action('Confirm restore').click()
    await versions('3 versions')
    assert.equal(a.read(badge), label)
  })

  await connect(b, async () => {
    await select()
    await versions('1 version')
    await expect(action('Undo restore')).toHaveCount(0)
    assert.equal(b.read(feature), initial)
    assert.equal(b.read(badge), label)
  })

  await connect(a, async () => {
    await select()
    await versions('3 versions')
    await action('Undo restore').click()
    await versions('4 versions')
    assert.equal(a.read(feature), latest)
    assert.equal(a.read(badge), label)
    await page.keyboard.press('Escape')
    await select(action('Select Badge'))
    await versions('3 versions')
    await action('Undo restore').click()
    await versions('4 versions')
    assert.equal(a.read(badge), editedLabel)
    assert.equal(b.read(feature), initial)
    await expect(section).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  })
})

test('automatic discovery tracks both variants and restores a shared definition from either instance', async t => {
  const { page, connect, action, versions, create } = await harness(t)
  const app = create()
  const ui = 'src/components/Choice.tsx'
  const original = `export function Choice({ label, variant = 'primary' }) {
    const style = variant === 'primary' ? 'rounded-full bg-apricot p-5' : 'rounded-sm bg-[#5c5468] p-5'
    return <button className={style} onClick={() => document.title = label}><span>{label}</span></button>
  }`
  const mid = original.replace('bg-apricot', 'bg-[#8560a0]')
  const current = mid.replace('bg-[#8560a0]', 'bg-black').replace('rounded-full', 'rounded-lg')
  const updated = current.replace('#5c5468', '#213451').replace('title = label', "title = label + ' saved'")
  const restored = updated.replace('rounded-lg bg-black', 'rounded-full bg-apricot')
  const badgeCode = `const Tag = ({ label }) => <div className="rounded-full bg-white p-3">{label}</div>
    export default Tag`
  const newBadge = badgeCode.replace('rounded-full', 'rounded-lg')
  app.save(ui, original)
  app.save(badge, badgeCode)
  app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
    import { useState, useEffect } from 'react'
    import { Choice } from '@/components/Choice'
    import Tag from '@/Badge'
    import './index.css'
    function App() {
      const [other, toggle] = useState(false)
      useEffect(() => {
        const update = () => toggle(v => !v)
        window.addEventListener('change-variant', update)
        return () => window.removeEventListener('change-variant', update)
      }, [])
      return <main className="grid grid-cols-2 gap-12 p-24">
        <Choice label="Lead" />
        <Choice label="Follow" variant={other ? 'secondary' : 'primary'} />
        <Choice label="Learn" variant="secondary" />
        <Choice label="Later" variant="secondary" />
        {['First tag','Last tag'].map(label => <Tag key={label} label={label} />)}
      </main>
    }
    createRoot(document.querySelector('#app')).render(<App />)`)
  const title = name => page.getByText(name, { exact: true })
  const review = page.getByRole('region', { name: 'Restore preview' })
  const pick = async (name, count) => {
    await action('Inspect').click()
    await title(name).click()
    await versions(count, 120_000)
  }
  const cancel = () => page.keyboard.press('Escape')
  const changeVariant = () => page.evaluate(() => window.dispatchEvent(new Event('change-variant')))
  const oldest = () => page.getByRole('button', { name: /^Version 1 ·/ }).click()
  const paint = (name, color) => expect(action(name)).toHaveCSS('background-color', color)
  const black = 'rgb(0, 0, 0)'
  const apricot = 'rgb(255, 169, 96)'
  const navy = 'rgb(33, 52, 81)'
  await connect(app, async () => {
    await pick('Lead', '1 version')
    app.save(ui, mid)
    await versions('2 versions')
    app.save(ui, current)
    await versions('3 versions')
    await cancel()
    await pick('Learn', '1 version')
    app.save(ui, updated)
    await versions('2 versions')
    await paint('Learn', navy)
    await cancel()
    await pick('First tag', '1 version')
    app.save(badge, newBadge)
    await versions('2 versions')
  })

  await connect(app, async () => {
    await pick('Lead', '3 versions')
    const browse = page.getByRole('button', { name: /^Browse history/ })
    const history = page.getByRole('dialog', { name: 'Version history' })
    const search = history.getByRole('textbox', { name: 'Search history' })
    const results = history.getByRole('button', { name: /^Preview version/ })
    await browse.click()
    await expect(search).toBeFocused()
    await search.fill('bg-apricot')
    await expect(results).toHaveCount(1)
    await page.keyboard.press('ArrowLeft')
    await paint('Lead', black)
    await action('Pin version 1').click()
    await search.fill('#1')
    await search.press('Enter')
    await expect(history).toBeHidden()
    await expect(browse).toBeFocused()
    await paint('Lead', apricot)
    await paint('Follow', black)
    await paint('Learn', navy)
    await action('Compare').click()
    await paint('Lead', black)
    await action('Compare').click()
    await paint('Lead', apricot)
    await cancel()
    await paint('Lead', black)
    assert.equal(app.read(ui), updated)

    // The prop can change while a review is open, without any source edits.
    await pick('Lead', '3 versions')
    await oldest()
    await action('Review restore').click()
    await expect(review).toContainText('2 matching instances')
    await changeVariant()
    await paint('Follow', navy)
    await expect(review).toBeHidden()
    await expect(action('Restore all 2')).toHaveCount(0)
    assert.equal(app.read(ui), updated)
    await cancel()
    await pick('Follow', '2 versions')
    await oldest()
    await paint('Follow', 'rgb(92, 84, 104)')
    await changeVariant()
    await versions('3 versions')
    await paint('Follow', black)
    await expect(page.locator('[data-pentomi-preview]')).toHaveCount(0)
    await oldest()
    await action('Review restore').click()
    await expect(review).toContainText('variant = primary')
    await expect(review).toContainText('2 matching instances')
    await action('Restore all 2').click()
    await versions('4 versions')
    assert.equal(app.read(ui), restored)
    await page.reload()
    for (const name of ['Lead', 'Follow']) await paint(name, apricot)
    for (const name of ['Learn', 'Later']) await paint(name, navy)
    await action('Lead').click()
    assert.equal(await page.title(), 'Lead saved')
    await pick('Lead', '4 versions')
    // The new save has the same style as version 1. Only the original is pinned.
    await browse.click()
    await expect(action('Pin version 1')).toHaveAttribute('aria-pressed', 'true')
    await action('Pinned only').click()
    await expect(results).toHaveCount(1)
    await expect(results).toHaveAccessibleName(/^Preview version 1,/)
    await cancel()
    await action('Undo all 2').click()
    await versions('5 versions')
    assert.equal(app.read(ui), updated)
    await cancel()

    await pick('Learn', '2 versions')
    await browse.click()
    await expect(action('Pin version 1')).toHaveAttribute('aria-pressed', 'false')
    await history.getByRole('button', { name: /^Preview version 1,/ }).click()
    await action('Review restore').click()
    await expect(review).toContainText('variant ≠ primary')
    await action('Restore all 2').click()
    await versions('3 versions')
    await paint('Later', 'rgb(92, 84, 104)')
    await paint('Lead', black)
    assert.equal(app.read(ui), updated.replace('#213451', '#5c5468'))
    await action('Undo all 2').click()
    await versions('4 versions')
    assert.equal(app.read(ui), updated)
    await cancel()

    await pick('Last tag', '2 versions')
    await oldest()
    await expect(title('First tag')).toHaveClass(/rounded-lg/)
    await action('Review restore').click()
    await action('Restore all 2').click()
    await versions('3 versions')
    await expect(title('First tag')).toHaveClass(/rounded-full/)
    assert.equal(app.read(badge), badgeCode)
    await action('Undo all 2').click()
    await versions('4 versions')
    assert.equal(app.read(badge), newBadge)
  })
})
