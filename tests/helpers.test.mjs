import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { harness } from './support/external.mjs'

test('a live clsx preview keeps current base styles and restores just the selected branch', async t => {
  const { page, connect, action, versions, create } = await harness(t)
  const app = create('clsx')
  const file = 'src/components/Choice.tsx'
  const initial = `import { clsx as cn } from 'clsx'
    export function Choice({ label, variant = 'main' }) {
      const style = cn('inline-flex p-2', variant === 'main' ? 'bg-apricot rounded-full' : '', 'border-2')
      return <button className={style} onClick={() => document.title = label}><span>{label}</span></button>
    }`
  const current = initial.replace('p-2', 'p-4').replace('border-2', 'border-4')
    .replace(" 'bg-apricot rounded-full' : ''", " 'bg-black rounded-lg' : 'bg-white'")
  const latest = current.replace('p-4', 'p-6').replace('title = label', "title = label + ' saved'")
  const restored = latest.replace('bg-black rounded-lg', 'bg-apricot rounded-full')
  app.save(file, initial)
  const main = `import { createRoot } from 'react-dom/client'
    import { Choice } from '@/components/Choice'
    import './index.css'
    createRoot(document.querySelector('#app')).render(
      <main className="flex justify-center gap-20 pt-64">
        <Choice label="Lead" />
        <Choice label="Follow" />
        <Choice label="Learn" variant="alt" />
      </main>
    )`
  app.save('src/main.tsx', main)

  const lead = action('Lead')
  const follow = action('Follow')
  const learn = action('Learn')
  const review = page.getByRole('region', { name: 'Restore preview' })
  const escape = () => page.keyboard.press('Escape')
  const rewind = () => page.keyboard.press('ArrowLeft')
  async function inspect(button, count) {
    await action('Inspect').click()
    await button.click()
    await versions(count, 120_000)
  }
  await connect(app, async () => {
    await inspect(lead, '1 version')
    app.save(file, current)
    await versions('2 versions')
    await expect(lead).toHaveClass('inline-flex p-4 bg-black rounded-lg border-4')
  })

  // The old background is now absent from the app's sources and stylesheet.
  await connect(app, async () => {
    await inspect(lead, '2 versions')
    await rewind()
    await expect(lead).toHaveCSS('background-color', 'rgb(255, 169, 96)')
    await expect(lead).toHaveClass('inline-flex p-4 bg-apricot rounded-full border-4')
    await expect(follow).toHaveClass('inline-flex p-4 bg-black rounded-lg border-4')
    await action('Review restore').click()
    await expect(review).toContainText('clsx branch')
    await expect(review).toContainText('2 matching instances')
    await expect(review).not.toContainText('border-4')

    // Saving a base class and handler must retire this review without
    // appending a branch version or losing the next preview's new padding.
    app.save(file, latest)
    await expect(review).toBeHidden()
    await expect(lead).toHaveClass('inline-flex p-6 bg-black rounded-lg border-4')
    await versions('2 versions')
    await escape()
    await inspect(learn, '2 versions')
    await rewind()
    await expect(learn).toHaveClass('inline-flex p-6 border-4')
    await escape()
    await expect(learn).toHaveClass('inline-flex p-6 bg-white border-4')

    // A non-React change to another matching mount must also block writing.
    await inspect(lead, '2 versions')
    await rewind()
    await action('Review restore').click()
    await action('Restore all 2').waitFor()
    await follow.evaluate(node => node.classList.add('host-style'))
    await action('Restore all 2').click()
    await expect(page.getByRole('alert')).toContainText('helper output changed')
    assert.equal(app.read(file), latest)
    await page.reload()

    await inspect(lead, '2 versions')
    await rewind()
    await expect(lead).toHaveCSS('padding-left', '24px')
    await expect(lead).toHaveCSS('border-top-width', '4px')
    await expect(lead).toHaveCSS('background-color', 'rgb(255, 169, 96)')
    await expect(follow).toHaveCSS('background-color', 'rgb(0, 0, 0)')
    await action('Compare').click()
    await expect(lead).toHaveCSS('background-color', 'rgb(0, 0, 0)')
    await action('Compare').click()
    await action('Review restore').click()
    await action('Restore all 2').click()
    await versions('3 versions')
    assert.equal(app.read(file), restored)
    await page.reload()
    for (const button of [lead, follow]) {
      await expect(button).toHaveClass('inline-flex p-6 bg-apricot rounded-full border-4')
    }
    await expect(learn).toHaveClass('inline-flex p-6 bg-white border-4')
    await lead.click()
    assert.equal(await page.title(), 'Lead saved')
    await inspect(follow, '3 versions')
    await action('Undo all 2').click()
    await versions('4 versions')
    assert.equal(app.read(file), latest)
    assert.equal(app.read('src/main.tsx'), main)
  })
})
