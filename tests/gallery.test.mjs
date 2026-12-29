import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { harness } from './support/external.mjs'

test('visual history follows an opted-in component across ports and clearing leaves its names, pins and source', async t => {
  const { page, connect, action, versions, create } = await harness(t)
  const app = create()
  const file = 'src/Listen.tsx'
  const component = colour => 'export function Listen() { return <button className="p-4 bg-' + colour + '">Listen</button> }'
  app.save(file, component('apricot'))
  app.save('src/main.tsx', `import { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { Listen } from './Listen'
    import './index.css'
    function App() {
      const [visible, show] = useState(true)
      return <main className="h-[300vh] pt-32 text-center">
        {visible && <Listen />}
        <button onClick={() => show(!visible)}>Toggle</button>
      </main>
    }
    createRoot(document.querySelector('#app')).render(<App/>)`)
  const dialog = page.getByRole('dialog', { name: 'Version history' })
  const browse = page.getByRole('button', { name: /^Browse history/ })
  const row = n => dialog.getByRole('button', { name: new RegExp('^Preview version ' + n + ',') })
  const inspect = async () => {
    await action('Inspect').click()
    await action('Listen').click()
  }
  const escape = () => page.keyboard.press('Escape')
  const sent = []
  let recorded = 0
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    if (typeof payload !== 'string' || !payload.includes('pentomi:counts')) return
    const { event, data } = JSON.parse(payload)
    if (event === 'pentomi:counts' && data[file]?.Listen) recorded = data[file].Listen
  }))
  page.on('websocket', socket => socket.on('framesent', ({ payload }) => {
    if (typeof payload !== 'string' || !payload.includes('pentomi:gallery-request')) return
    const { op } = JSON.parse(payload).data
    if (op.type === 'capture') sent.push(op.id)
  }))
  let first
  await connect(app, async () => {
    first = new URL(page.url()).port
    await inspect()
    await versions('1 version', 120000)
    app.save(file, component('white'))
    await versions('2 versions')
    await browse.click()
    await expect(row(2)).toContainText('No image')
    await action('Rename version 2').click()
    await dialog.getByLabel('Version name').fill('Studio white')
    await action('Save name').click()
    await expect(row(2)).toContainText('Studio white')
    await action('Pin version 2').click()
    await expect(action('Pin version 2')).toHaveAttribute('aria-pressed', 'true')
    await action('Save thumbnails').click()
    await expect(dialog).toContainText('visible text')
    assert.deepEqual(sent, [])
    await action('Enable capture').click()
    await expect(row(2).getByRole('img', { name: 'Live capture' })).toBeVisible()
    await expect(row(1)).toContainText('No image')
    await escape()
    await escape()

    // No screenshot is attributed to a style saved while unmounted or out of view.
    await action('Toggle').click()
    await expect(action('Listen')).toBeHidden()
    app.save(file, component('red-500'))
    await expect.poll(() => recorded).toBe(3)
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await action('Toggle').evaluate(button => button.click())
    await expect(action('Listen')).toHaveClass('p-4 bg-red-500')
    await expect(action('Listen')).not.toBeInViewport()
    app.save(file, component('green-500'))
    await expect(action('Listen')).toHaveClass('p-4 bg-green-500')
    await expect.poll(() => recorded).toBe(4)
    assert.equal(sent.length, 1)
    app.save(file, component('black'))
    await expect(action('Listen')).toHaveClass('p-4 bg-black')
    await page.evaluate(() => window.scrollTo(0, 0))
    await inspect()
    await versions('5 versions')
    await browse.click()
    await expect(row(5).getByRole('img', { name: 'Live capture' })).toBeVisible()
    for (const id of [3, 4]) await expect(row(id)).toContainText('No image')
    await row(1).click()
    await expect(action('Listen')).toHaveClass('p-4 bg-apricot')
    await expect.poll(() => sent.length).toBe(3)
    await browse.click()
    await expect(row(1)).toContainText('Recreated')
    assert.equal(app.read(file), component('black'))
  })

  await connect(app, async () => {
    assert.notEqual(new URL(page.url()).port, first)
    await inspect()
    await versions('5 versions')
    await browse.click()
    await expect(action('Pin version 2')).toHaveAttribute('aria-pressed', 'true')
    await expect(row(2).locator('img')).toBeVisible()
    const search = dialog.getByLabel('Search history')
    await search.fill('studio')
    await expect(row(2)).toContainText('Studio white')
    await expect(row(5)).toHaveCount(0)
    await search.fill('')
    await action('Thumbnails on').click()
    await action('Stop and clear').click()
    await expect(action('Save thumbnails')).toBeVisible()
    await expect(dialog.locator('img')).toHaveCount(0)
    await action('Pinned only').click()
    await expect(row(2)).toContainText('Studio white')
    await expect(row(2)).toContainText('No image')
    await escape()
    await escape()
    assert.equal(app.read(file), component('black'))
  })
})

test('repeated components share one capture and scrubbing a single instance settles', async t => {
  const { page, connect, action, versions, create } = await harness(t)
  const app = create()
  const file = 'src/Choice.tsx'
  const first = 'export function Choice({label}) { return <button className="bg-black size-24 transition-colors duration-500">{label}</button> }'
  app.save(file, first)
  app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
    import { Choice } from './Choice'
    import './index.css'
    createRoot(document.querySelector('#app')).render(
      <main className="flex flex-wrap justify-center gap-3 pt-32">
      {Array.from({length:48}, (_,i) => <Choice key={i} label={'Item '+ i} />)}</main>
    )`)
  const requests = []
  page.on('websocket', socket => socket.on('framesent', ({payload}) => {
    if (typeof payload === 'string' && payload.includes('pentomi:request-versions')) requests.push(payload)
  }))
  await connect(app, async () => {
    await action('Inspect').click()
    await action('Item 0').click()
    await versions('1 version', 120000)
    app.save(file, first.replace('bg-black', 'bg-white'))
    await versions('2 versions')
    await action('Browse history · 2 versions').click()
    await action('Save thumbnails').click()
    await action('Enable capture').click()
    const history = page.getByRole('dialog')
    const image = history.getByRole('img', { name: 'Live capture' })
    await expect(image).toBeVisible()
    const value = await image.evaluate(async img => {
      await img.decode()
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(img,0,0,100,100)
      return ctx.getImageData(10,10,1,1).data[0]
    })
    assert.ok(value > 240, 'Should capture the final white background after the transition')
    await page.keyboard.press('Escape')
    await page.keyboard.press('ArrowLeft')
    await expect(action('Item 0')).toHaveClass(/bg-black/)
    await expect(action('Item 1')).toHaveClass(/bg-white/)
    await action('Browse history · 2 versions').click()
    await expect(history.getByRole('img',{name:'Recreated preview'})).toBeVisible()
    const done = requests.length
    await page.waitForTimeout(850)
    assert.equal(requests.length, done)
    assert.equal(app.read(file), first.replace('bg-black', 'bg-white'))
  })
})
