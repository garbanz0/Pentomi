import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { constants, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'
import { chromium, expect } from '@playwright/test'

// Separate React installs catch duplicate hook runtimes. Link the remaining
// dependencies individually so Vite's cache stays local to each project.
export function project(temp, dependencies = []) {
  const root = mkdtempSync(join(temp, 'React app '))
  for (const name of ['react', 'react-dom']) {
    cpSync(resolve('node_modules', name), join(root, 'node_modules', name), {
      recursive: true, mode: constants.COPYFILE_FICLONE,
    })
  }
  for (const name of ['scheduler', 'vite', 'tailwindcss', '@vitejs/plugin-react', '@tailwindcss/vite', ...dependencies]) {
    const link = join(root, 'node_modules', name)
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(resolve('node_modules', name), link, 'junction')
  }
  mkdirSync(join(root, 'src/components'), { recursive: true })
  const save = (file, text) => writeFileSync(join(root, file), text)
  save('package.json', '{"type":"module","private":true}')
  save('vite.config.ts', `import { resolve } from 'node:path'
    import react from '@vitejs/plugin-react'
    import tailwind from '@tailwindcss/vite'
    export default {
      resolve: { alias: { '@': resolve('src') } },
      plugins: [react(), tailwind()],
    }`)
  save('index.html', '<div id="app"></div><script type="module" src="/src/main.tsx"></script>')
  save('src/index.css', '@import "tailwindcss"; @theme { --color-apricot: #ffa960; }')
  return { root, save, read: file => readFileSync(join(root, file), 'utf8') }
}

export async function harness(t, options = []) {
  const temp = mkdtempSync(join(tmpdir(), 'pentomi-connect-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  page.setDefaultTimeout(7000)

  async function connect(app, run) {
    const server = spawn(process.execPath, [
      '--import', 'tsx', 'scripts/connect.ts', app.root, ...options, '--port', '0',
    ], {
      env: { ...process.env, PENTOMI_DATA_DIR: join(temp, 'history') },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const closed = once(server, 'close')
    try {
      const lines = createInterface({ input: server.stdout, signal: AbortSignal.timeout(30_000) })
      for await (const line of lines) {
        const url = stripVTControlCharacters(line).match(/http:\/\/127\.0\.0\.1:\d+/)
        if (!url) continue
        await page.goto(url[0])
        await run()
        await page.goto('about:blank')
        return
      }
      assert.fail('The connect command did not start a local preview')
    } finally {
      server.kill()
      const force = setTimeout(() => server.kill('SIGKILL'), 7000)
      await closed
      clearTimeout(force)
    }
  }

  const action = name => page.getByRole('button', { name, exact: true })
  const versions = (text, timeout = 7000) =>
    expect(page.locator('pentomi-inspector').getByText(text, { exact: true })).toBeVisible({ timeout })
  return { page, connect, action, versions, create: (...dependencies) => project(temp, dependencies) }
}
