import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { expect } from '@playwright/test'
import { attachInterface, connectManager } from '../apps/mac/probe.mjs'
import { buildUI } from '../scripts/mac-ui.mjs'
import { harness } from './support/external.mjs'
import { fixture, repo } from './support/git.mjs'

test('Mac cancels from setup and review, then allows a fresh decision without importing anything',
  { timeout: 30000 }, async t => {
    const { page, action } = await harness(t)
    const app = repo(t)
    const file = 'src/Button.tsx'
    app.save('package.json', JSON.stringify({ dependencies: { react: '19', vite: '8' } }))
    app.save(file, 'export const Button = () => <button className="p-2"/>')
    app.commit()
    app.save(file, 'export const Button = () => <button className="p-4"/>')

    const { root } = fixture(t)
    const bundle = process.env.PENTOMI_TEST_BUNDLE
    const ui = bundle ? join(bundle, 'Contents/Resources/ui') : join(root, 'ui')
    if (!bundle) await buildUI(ui)
    const { send } = await connectManager(t, root, bundle)
    const { id, name } = await send('add', null, app.root)

    // Deliver each command and its cancel to the real pipe together, so
    // the test doesn't rely on a tiny Git checkout being slow enough.
    let waitForCancel = 'git-scan'
    let queued
    await attachInterface(page, (command, project, value) => {
      if (command === waitForCancel) {
        waitForCancel = null
        const pending = Promise.withResolvers()
        queued = () => pending.resolve(send(command, project, value))
        return pending.promise
      }
      if (command === 'git-cancel') {
        queued()
        queued = null
      }
      return send(command, project, value)
    })
    await page.setViewportSize({ width: 860, height: 560 })
    await page.goto(pathToFileURL(join(ui, 'index.html')).href)
    await page.getByRole('main').getByRole('button', { name, exact: true }).click()
    const dialog = page.getByRole('dialog')
    await action('Scan Git history').click()
    await action('Cancel scan').click()
    await expect(page.getByText('Git scan cancelled.')).toBeVisible()
    await expect(action('Review import')).toHaveCount(0)

    await action('Scan Git history').click()
    await action('Review import').click()
    waitForCancel = 'git-import'
    await action('Import designs').click()
    await expect(dialog.getByRole('status')).toContainText('Checking')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    await action('Cancel import').click()
    await expect(dialog).toContainText('Git import cancelled.')
    await expect(action('Import designs')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Scan Git history' }).click()
    await expect(action('Import designs')).toBeEnabled()
    await action('Cancel').click()
    await expect(dialog).toBeHidden()
    assert.equal(await send('git-status', id), null)
    assert.equal(existsSync(join(root, id, 'history.sqlite3')), false)
  })
