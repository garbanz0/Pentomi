import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { attachInterface, connectManager } from '../apps/mac/probe.mjs'
import { project } from './support/external.mjs'
import { gitAt } from './support/git.mjs'

// Prepare this project before the download. Only the installed copy gets to
// discover the commits, including a style absent from the current Tailwind CSS.
export function prepareGitHandoff(temp) {
  const app = project(temp)
  const file = 'src/Reserve.tsx'
  const first = 'rounded-full bg-apricot px-6 py-3'
  const latest = 'rounded-md bg-black text-white px-6 py-3'
  const source = (style, label, handler) => `// Café sessions
export function Reserve() {
  return <button className="${style}" onClick={() => document.title = '${handler}'}>${label}</button>
}
`
  app.save('package.json', JSON.stringify({ type: 'module', dependencies: { react: '19', vite: '8' } }))
  app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
    import { Reserve } from './Reserve'
    import './index.css'
    createRoot(document.getElementById('app')).render(<Reserve/>)`)
  const git = gitAt(app.root)
  git('init', '-q', '-b', 'main')
  const subject = 'Start with an apricot button'
  app.save(file, source(first, 'Original', 'Retired'))
  git('add', 'src', 'package.json', 'vite.config.ts', 'index.html')
  git('commit', '-qm', subject)
  const hash = git('rev-parse', 'HEAD').slice(0, 8)
  app.save(file, source('p-4 bg-white', 'Reserve', 'Old'))
  git('add', file)
  git('commit', '-qm', 'Use a neutral style')
  const head = git('rev-parse', 'HEAD')
  app.save(file, source('p-6', 'Waiting', 'Staged'))
  git('add', file)
  const working = source(latest, 'Book today', 'Current handler')
  app.save(file, working)
  const bytes = path => readFileSync(join(app.root, path))
  const index = bytes('.git/index')
  const original = bytes(file)
  const config = bytes('vite.config.ts')
  function checkProject(expected) {
    assert.deepEqual(bytes(file), expected)
    assert.deepEqual(bytes('.git/index'), index)
    assert.equal(git('rev-parse', 'HEAD'), head)
    assert.deepEqual(bytes('vite.config.ts'), config)
  }
  console.log('Prepared two pre-install commits with separate staged and working edits.')

  return async bundle => {
    const library = join(temp, 'Git library')
    mkdirSync(library)
    const { send, close } = await connectManager(undefined, library, bundle)
    let browser
    try {
      browser = await chromium.launch()
      const mac = await browser.newPage({ reducedMotion: 'reduce' })
      const { id, name } = await send('add', null, app.root)
      const opens = await attachInterface(mac, send)
      await mac.goto(pathToFileURL(join(bundle, 'Contents/Resources/ui/index.html')).href)
      await mac.getByRole('main').getByRole('button', { name, exact: true }).click()
      const click = name => mac.getByRole('button', { name, exact: true }).click()
      await click('Scan Git history')
      await click('Review import')
      const dialog = mac.getByRole('dialog')
      await expect(dialog.getByLabel('Matched components')).toContainText('Reserve')
      await expect(dialog).toContainText(head.slice(0, 8))
      assert.deepEqual(await send('library', id), [])
      await click('Import designs')
      await click('View history')
      assert.deepEqual(await send('git-status', id), { head, branch: 'main', imported: 2, linked: 0 })
      await click('Start preview')
      await expect.poll(() => opens, { timeout: 20000 }).toEqual([id])
      const { url } = await send('state')
      const page = await browser.newPage({ reducedMotion: 'reduce' })
      const action = name => page.getByRole('button', { name, exact: true })
      const book = action('Book today')
      const inspect = async () => {
        await action('Inspect').click()
        await book.click()
      }
      await page.goto(url)
      await inspect()
      await action('Browse history · 3 versions').click()
      await page.getByLabel('Search history').fill(hash)
      await page.getByRole('button', { name: /^Preview version 1,/ }).click()
      await expect(book).toHaveCSS('background-color', 'rgb(255, 169, 96)')
      await action('Review restore').click()
      const review = page.getByRole('region', { name: 'Restore preview' })
      for (const text of [file + ':3', subject, hash]) await expect(review).toContainText(text)
      await expect(review.locator('.change code')).toHaveText([latest, first])
      checkProject(original)
      await action('Confirm restore').click()
      await expect(action('Undo restore')).toBeVisible()
      checkProject(Buffer.from(working.replace(latest, first)))
      await page.reload()
      await expect(book).toHaveClass(first)
      await book.click()
      await expect(page).toHaveTitle('Current handler')
      await inspect()
      await action('Undo restore').click()
      await expect(action('Browse history · 5 versions')).toBeVisible()
      await expect(book).toHaveClass(latest)
      await page.close()
      await send('stop', id)
      await assert.rejects(fetch(url), error => error.cause?.code === 'ECONNREFUSED')
      checkProject(original)
      console.log('Installed app imported pre-install Git history and passed preview, diff, restore, reload and exact undo.')
    } finally {
      await Promise.all([browser?.close(), close()])
    }
  }
}
