import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { harness } from './support/external.mjs'

test('holding Space compares a real save until release or blur and respects focused controls', async t => {
  const { page, connect, action, versions, create } = await harness(t)
  const app = create()
  const file = 'src/Button.tsx'
  const before = 'export function Button() { return <button className="bg-apricot p-4">Listen</button> }'
  const current = before.replace('bg-apricot', 'bg-black')
  app.save(file, before)
  app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
    import { Button } from './Button'
    import './index.css'
    window.addEventListener('keyup', event => {
      if (event.key === ' ') document.title = 'Playback started'
    })
    createRoot(document.querySelector('#app')).render(
      <main className="grid min-h-screen place-items-center"><Button /></main>
    )`)

  await connect(app, async () => {
    const listen = action('Listen')
    const compare = action('Compare')
    const older = () => expect(listen).toHaveCSS('background-color', 'rgb(255, 169, 96)')
    const latest = () => expect(listen).toHaveCSS('background-color', 'rgb(0, 0, 0)')
    await action('Inspect').click()
    await listen.click()
    await versions('1 version', 120_000)
    app.save(file, current)
    await versions('2 versions')
    await latest()
    await page.keyboard.press('ArrowLeft')
    await older()

    await page.keyboard.down('Space')
    await latest()
    await page.keyboard.down('Space') // OS key repeat must not toggle back.
    await expect(compare).toHaveAttribute('aria-pressed', 'true')
    await expect(action('Review restore')).toBeDisabled()
    await page.keyboard.up('Space')
    await older()
    await expect(compare).toHaveAttribute('aria-pressed', 'false')
    await expect(page).not.toHaveTitle('Playback started')

    await page.keyboard.down('Space')
    await latest()
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await older()
    await page.keyboard.up('Space')
    await older()

    // Space must still activate a focused button and type into the history filter.
    await compare.focus()
    await page.keyboard.press('Space')
    await latest()
    await compare.click()
    await older()
    await action('Browse history · 2 versions').click()
    const search = page.getByRole('textbox', { name: 'Search history' })
    await search.pressSequentially('bg p')
    await expect(search).toHaveValue('bg p')
    await older()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await latest()
    await expect(page).not.toHaveTitle('Playback started')
    assert.equal(app.read(file), current)

    // A real editor save while Space is down must supersede the comparison.
    await action('Inspect').click()
    await listen.click()
    await versions('2 versions')
    await page.keyboard.press('ArrowLeft')
    await older()
    await page.keyboard.down('Space')
    await latest()
    const updated = current.replace('bg-black', 'bg-white')
    app.save(file, updated)
    await versions('3 versions')
    await expect(listen).toHaveClass('bg-white p-4')
    await page.keyboard.up('Space')
    await expect(listen).toHaveClass('bg-white p-4')
    await expect(listen).not.toHaveAttribute('data-pentomi-preview')
    assert.equal(app.read(file), updated)
    await page.keyboard.press('Escape')
    await expect(action('Inspect')).toBeFocused()
    await listen.press('Space')
    await expect(page).toHaveTitle('Playback started')
  })
})
