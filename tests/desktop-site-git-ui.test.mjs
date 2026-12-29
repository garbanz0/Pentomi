import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { chromium, expect, webkit } from '@playwright/test'
import { attachInterface, connectManager } from '../apps/mac/probe.mjs'
import { buildUI } from '../scripts/mac-ui.mjs'
import { fixture, repo } from './support/git.mjs'

test('Mac imports a website design, reviews its Git origin, refreshes a linked save and removes the import',
  { timeout: 60000 }, async t => {
    const { root, setup: git, save } = repo(t)
    const html = '<!doctype html><link rel="stylesheet" href="site.css"><button id="book">Book</button>'
    const css = n => '#book { border-radius: ' + n + 'px }'
    const commit = (n, subject) => {
      save('site.css', css(n))
      git('add', 'index.html', 'site.css')
      git('commit', '-qm', subject)
      return git('rev-parse', 'HEAD')
    }
    save('index.html', html)
    const subject = 'First corners <img src=x>'
    const first = commit(4, subject)
    const second = commit(12, 'Softer corners')
    const { root: data } = fixture(t)
    const bundle = process.env.PENTOMI_TEST_BUNDLE
    const ui = bundle ? join(bundle, 'Contents/Resources/ui') : join(data, 'ui')
    if (!bundle) await buildUI(ui)
    const engine = process.env.PENTOMI_SITE_BROWSER === 'webkit' ? webkit : chromium
    const browser = await engine.launch()
    t.after(() => browser.close())
    const mac = await browser.newPage({ viewport: { width: 860, height: 560 }, reducedMotion: 'reduce' })
    const { send } = await connectManager(t, data, bundle)
    const opens = await attachInterface(mac, (command, id, value) =>
      command === 'choose' ? send('add', null, root) : send(command, id, value))
    const errors = []
    mac.on('pageerror', e => errors.push(e.message))
    mac.setDefaultTimeout(8000)
    const click = name => mac.getByRole('button', { name, exact: true }).click()
    const dialog = mac.getByRole('dialog')
    const history = mac.getByRole('region', { name: 'Style history' })
    const sync = () => mac.evaluate(() => window.dispatchEvent(new Event('pentomi:refresh')))
    const shot = async label => {
      if (process.env.PENTOMI_GIT_SHOTS) await mac.screenshot({ path: join(process.env.PENTOMI_GIT_SHOTS, label + '.png') })
    }
    await mac.goto(pathToFileURL(join(ui, 'index.html')).href)
    await expect(mac.getByRole('main')).toContainText('HTML')
    await shot('WebsiteWelcome')
    await click('How it works')
    await expect(dialog).toContainText('Confirm one CSS declaration in Pentomi')
    await expect(dialog).toContainText('React projects')
    await expect(dialog.getByRole('button', { name: 'Explore Sonora' })).toBeInViewport()
    await mac.keyboard.press('Escape')
    await click('Open project')
    const { id } = (await send('state')).projects.find(p => p.root === root)
    const setup = mac.getByRole('region', { name: 'Git history' })
    await expect(setup).toContainText('HTML and CSS')
    await click('Scan Git history')
    await expect(setup).toContainText('1 recoverable design across 1 element')
    await click('What was skipped')
    await expect(setup.getByText(/Consecutive repeats/)).toBeVisible()
    await click('Recent changes')
    await expect(setup.getByRole('listitem').first()).toContainText(second.slice(0, 8))
    await expect(setup).not.toContainText(/TSX|component|Softer corners|First corners/)
    await shot('WebsiteScan')
    await click('Review import')
    await expect(dialog.getByLabel('Matched elements')).toContainText('button#book')
    await expect(dialog).not.toContainText(/First corners|test@example|border-radius/)
    assert.equal(existsSync(join(data, id, 'site-history.sqlite3')), false)
    await shot('WebsiteReviewImport')
    await click('Import designs')
    await expect(dialog).toContainText('1 imported design')
    await click('View history')
    await expect(history).toContainText('2 versions')
    await click('Older version')
    await expect(history).toContainText('border-radius: 4px')
    await expect(history).toContainText(first.slice(0, 8))
    await expect(history).toContainText('Test · ' + subject)
    await expect(history.locator('img')).toHaveCount(0)
    await shot('WebsiteOrigin')

    // A Git review on a running site leaves the files intact until confirmed in Pentomi.
    await click('Start preview')
    await expect.poll(() => opens).toEqual([id])
    const page = await browser.newPage({ reducedMotion: 'reduce' })
    page.setDefaultTimeout(8000)
    await page.goto((await send('state')).url)
    const action = name => page.getByRole('button', { name, exact: true }).click()
    await action('Inspect')
    await action('Book')
    await action('Rewind')
    await action('Older version')
    await expect(page.locator('#book')).toHaveCSS('border-top-left-radius', '4px')
    await action('Review restore')
    await expect(page.getByText(/Review ready/)).toBeVisible()
    await sync()
    await expect(dialog.locator('time')).toContainText('Git')
    await expect(dialog).toContainText('border-radius: 4px')
    await click('Cancel')
    await page.close()
    assert.equal(readFileSync(join(root, 'site.css'), 'utf8'), css(12))

    // The current saved design now has an older matching Git commit.
    // Linking changes its provenance without increasing the version count.
    save('site.css', css(24))
    const rows = () => send('library', id)
    await expect.poll(async () => (await rows())[0].count).toBe(3)
    await sync()
    await expect(history).toContainText('3 versions')
    await click('Git history')
    await click('Scan Git history')
    await expect(dialog).toContainText('1 new design')
    await click('Stop and refresh')
    await expect(dialog).toContainText('1 linked save')
    await click('View history')
    await history.getByRole('combobox', { name: 'Saved version' }).selectOption('1')
    await expect(history).toContainText('Saved + Git')
    await expect(history).toContainText('Softer corners')
    await expect(history).toContainText('3 versions')
    await shot('WebsiteLinked')
    await click('Git history')
    await click('Remove import')
    await expect(dialog).not.toContainText(/pins|thumbnails/)
    await click('Remove designs')
    await expect(dialog).toContainText('Import removed')
    await click('View history')
    await expect(history).toContainText('2 versions')
    await expect(history).not.toContainText(/Softer corners|First corners/)
    await expect(history).toContainText('border-radius: 12px')
    assert.equal(await send('git-status', id), null)
    assert.equal(git('rev-parse', 'HEAD'), second)
    assert.equal(readFileSync(join(root, 'site.css'), 'utf8'), css(24))
    assert.deepEqual(errors, [])
  })
