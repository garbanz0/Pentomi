import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { harness } from './support/external.mjs'

const file = 'src/components/Badge.tsx'
const source = style => `export function Badge() {
  return <button className="m-48 p-8 ${style}">{__BUILD_LABEL__}</button>
}`

for (const mode of ['automatic', 'explicit']) {
  test(`${mode} recording survives a Vite config restart and the next real save`, { timeout: 90000 }, async t => {
    const targets = mode === 'explicit' ? ['--target', file + ':Badge'] : []
    const { page, connect, action, versions, create } = await harness(t, targets)
    const app = create()
    const config = app.read('vite.config.ts')
    const configure = label => app.save('vite.config.ts', config.replace('export default {',
      `export default { define: { __BUILD_LABEL__: JSON.stringify('${label}') },`))
    configure('First')
    app.save(file, source('bg-apricot'))
    app.save('src/main.tsx', `import {createRoot} from 'react-dom/client'
      import {Badge} from '@/components/Badge'
      import './index.css'
      createRoot(document.querySelector('#app')).render(<Badge/>)`)
    await connect(app, async () => {
      await action('Inspect').click()
      await action('First').click()
      await versions('1 version', 30000)
      await page.keyboard.press('Escape')
      // Vite reuses the inline plugin while replacing its server. Wait for
      // the new config to be visible instead of assuming a restart delay.
      configure('Second')
      const button = action('Second')
      await expect(button).toBeVisible({ timeout: 20000 })
      await action('Inspect').click()
      await button.click()
      await versions('1 version')
      app.save(file, source('bg-black'))
      await versions('2 versions')
      await expect(button).toHaveCSS('background-color', 'rgb(0, 0, 0)')
      await page.keyboard.press('ArrowLeft')
      await expect(button).toHaveCSS('background-color', 'rgb(255, 169, 96)')
      await action('Review restore').click()
      await action('Confirm restore').click()
      await versions('3 versions')
      assert.equal(app.read(file), source('bg-apricot'))
      await action('Undo restore').click()
      await versions('4 versions')
      assert.equal(app.read(file), source('bg-black'))
    })
  })
}
