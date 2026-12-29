import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { harness } from './support/external.mjs'

test('touch rotation stays on the ring, ends on cancel and yields to an editor save', async t => {
  const { page, connect, action, versions, create } = await harness(t)
  const app = create()
  const file = 'src/Chip.tsx'
  const first = 'export function Chip() { return <button className="size-16 bg-apricot">Track</button> }'
  const second = first.replace('bg-apricot', 'bg-white')
  const third = first.replace('bg-apricot', 'bg-black')
  const fourth = first.replace('bg-apricot', 'bg-blue-500')
  app.save(file, first)
  app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
    import { Chip } from './Chip'
    import './index.css'
    createRoot(document.querySelector('#app')).render(
      <main className="h-[200vh]"><div className="grid h-screen place-items-center"><Chip /></div></main>
    )`)

  await page.setViewportSize({ width: 375, height: 755 })
  const client = await page.context().newCDPSession(page)
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  await connect(app, async () => {
    const grip = page.locator('pentomi-inspector .dial-grip')
    const target = action('Track')
    await action('Inspect').click()
    await target.click()
    await versions('1 version', 120_000)
    await expect(grip).toHaveCount(0)
    app.save(file, second)
    await versions('2 versions')
    app.save(file, third)
    await versions('3 versions')
    const box = await grip.boundingBox()
    const r = box.width / 2 - 50
    const touch = (type, angle) => client.send('Input.dispatchTouchEvent', {
      type, touchPoints: angle === undefined ? [] : [{
        x: box.x + box.width / 2 + r * Math.cos(angle),
        y: box.y + box.height / 2 + r * Math.sin(angle),
      }],
    })
    const start = () => touch('touchStart', 0)
    const move = angle => touch('touchMove', angle)
    await start()
    await move(-.36)
    await expect(target).toHaveClass('size-16 bg-white')
    await move(-.72)
    await expect(target).toHaveClass('size-16 bg-apricot')
    await touch('touchEnd')
    await expect(grip).toHaveAttribute('data-turning', 'false')
    assert.equal(await page.evaluate(() => window.scrollY), 0)
    assert.equal(app.read(file), third)

    await start()
    await move(.36)
    await expect(target).toHaveClass('size-16 bg-white')
    await touch('touchCancel')
    await expect(grip).toHaveAttribute('data-turning', 'false')
    assert.equal(app.read(file), third)

    // The same ring stays interactive during Compare. Switching to keys
    // must retire the pointer's old angle before any more movement arrives.
    await action('Compare').click()
    await expect(target).toHaveClass('size-16 bg-black')
    await start()
    await move(-.36)
    await expect(target).toHaveClass('size-16 bg-apricot')
    await page.keyboard.press('ArrowRight')
    await expect(grip).toHaveAttribute('data-turning', 'false')
    await move(-.39)
    await touch('touchEnd')
    await expect(target).toHaveClass('size-16 bg-white')

    await start()
    await move(-.36)
    await expect(target).toHaveClass('size-16 bg-apricot')
    app.save(file, fourth)
    await versions('4 versions')
    await expect(grip).toHaveAttribute('data-turning', 'false')
    await move(-.72)
    await touch('touchEnd')
    await expect(target).toHaveClass('size-16 bg-blue-500')
    await expect(target).not.toHaveAttribute('data-pentomi-preview')
    assert.equal(app.read(file), fourth)
  })
})
