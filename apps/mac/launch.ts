// Entrypoint for one trusted project. Run in a separate process so its
// working directory, Vite config, plugins and environment die with the preview.
import { chmodSync, cpSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { channel } from 'node:diagnostics_channel'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { pentomi } from '../../packages/vite-plugin/src/index.ts'
import { startProject } from '../../scripts/project.ts'

const root = process.cwd()
let server: ViteDevServer | undefined
let closing = false
let demoId: string | undefined
async function close() {
  if (closing) return
  closing = true
  await server?.close()
  // The supervisor normally disposes of Sonora. If it died, remove only
  // the exact temporary directory that it created for this demo.
  if (demoId && !process.connected) {
    const temp = dirname(root)
    const stat = lstatSync(temp, { bigint: true, throwIfNoEntry: false })
    if (stat?.isDirectory() && `${stat.dev}:${stat.ino}` === demoId && process.env.PENTOMI_DATA_DIR === join(temp, 'history')) {
      rmSync(temp, { recursive: true, force: true })
    }
  }
  process.exit(0)
}
process.once('disconnect', close)
process.once('SIGTERM', close)
channel('pentomi.recorder.error').subscribe(() => {
  if (!closing) process.send?.({ error: 'History stopped. Check free space and access to ~/.pentomi, then restart the preview.' }, close)
})

async function demo(enabled: boolean) {
  const sample = fileURLToPath(new URL('../playground/', import.meta.url))
  const modules = fileURLToPath(new URL('../../node_modules/', import.meta.url))
  for (const path of ['src', 'package.json']) {
    cpSync(join(sample, path), join(root, path), { recursive: true })
  }
  // Only the disposable Sonora player gets the walkthrough.
  writeFileSync(join(root, 'index.html'), readFileSync(join(sample, 'index.html'), 'utf8')
    .replace('<html ', '<html data-pentomi-sonora="1" '))
  mkdirSync(join(root, 'node_modules'))
  for (const name of ['@fontsource-variable', 'lucide-react', 'react', 'react-dom', 'scheduler', 'tailwindcss']) {
    symlinkSync(join(modules, name), join(root, 'node_modules', name), 'junction')
  }
  const player = join(root, 'src/Player.tsx')
  // cpSync preserves file modes. Only the disposable copy needs write access.
  chmodSync(join(root, 'src'), 0o700)
  chmodSync(player, 0o600)
  const first = readFileSync(player, 'utf8')
  const warm = first.replace('size-18', 'h-16 w-28').replace('sm:size-20', 'sm:w-32').replace('#fff6e9', '#ffac76')
  const green = first.replace('rounded-full', 'rounded-2xl').replace('#fff6e9', '#8cffc4')
  const cover = green.replace('rounded-[3%]', 'rounded-[25%]')
  const app = await createServer({
    root, configFile: false, publicDir: join(sample, 'public'),
    plugins: [pentomi({ 'src/Player.tsx': ['PlayButton', 'AlbumArt'] }, {
      demo: true,
      guide: {
        enabled,
        notify(guide) {
          if (process.connected && !closing) process.send?.({ guide }, () => {})
        },
        subscribe(update) {
          const receive = (message: { guide?: boolean }) => {
            if (typeof message?.guide === 'boolean') update(message.guide)
          }
          process.on('message', receive)
          return () => process.off('message', receive)
        },
      },
    }), react(), tailwindcss()],
    server: { host: '127.0.0.1', port: 0, open: false, watch: { usePolling: true, interval: 150 },
      fs: { allow: [root, modules, join(sample, 'public')] } },
  })
  server = app
  await app.listen()

  // A watcher event can be unrelated or still waiting in the recorder's queue.
  // Wait for the actual commit before saving the next style or opening a tab.
  const { library, projectId } = await import(new URL('./library.mjs', import.meta.url).href)
  const id = projectId(root)
  const deadline = Date.now() + 45000
  async function waitForSaves(button: number, art: number, source?: string) {
    let retryAt = 0
    while (Date.now() < deadline) {
      const rows: { key: string; count: number }[] = library(process.env.PENTOMI_DATA_DIR, id)
      const counts = Object.fromEntries(rows.map(row => [row.key, row.count]))
      if (rows.length === 2 && counts.PlayButton === button && counts.AlbumArt === art) return
      // The first save may precede watcher readiness. Repeating the same
      // source is safe because the recorder skips consecutive duplicates.
      if (source && Date.now() >= retryAt) {
        writeFileSync(player, source)
        retryAt = Date.now() + 1000
      }
      await delay(75)
    }
    throw Error('Sonora could not record its example saves. Check available disk space and try again.')
  }
  await waitForSaves(1, 1)
  await waitForSaves(2, 1, warm)
  await waitForSaves(3, 1, green)
  await waitForSaves(3, 2, cover)
  return app
}

process.once('message', async (request: { demo: true; tempId: string; guide: boolean } | { demo?: false; theme?: string; port: number }) => {
  try {
    if (request.demo) {
      demoId = request.tempId
      server = await demo(request.guide)
    } else {
      try {
        server = await startProject(root, [], request.theme || undefined, request.port)
      } catch (error) {
        if (!request.port || !/already in use|EADDRINUSE/.test(String(error))) throw error
        server = await startProject(root, [], request.theme || undefined, 0)
      }
    }
    const url = server.resolvedUrls?.local[0]
    if (!url || !url.startsWith('http://127.0.0.1:')) throw Error('Use a local HTTP Vite project with a loopback address.')
    process.send?.({ url })
  } catch (error) {
    process.send?.({ error: error instanceof Error ? error.message : String(error) }, close)
  }
})
