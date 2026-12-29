import { once } from 'node:events'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

// Use the same app, watcher and recorder as npm run dev. Only this temporary
// copy is edited. Deleting it also drops its isolated SQLite history.
const app = resolve('apps/playground')
const demo = mkdtempSync(resolve('.pentomi-demo-'))
process.once('exit', () => rmSync(demo, { recursive: true, force: true }))
const root = join(demo, 'app')
process.env.PENTOMI_DATA_DIR = join(demo, 'history')
process.env.PENTOMI_SONORA_DEMO = '1'
for (const path of ['src', 'index.html', 'tsconfig.json', 'package.json']) {
  cpSync(join(app, path), join(root, path), { recursive: true })
}
const page = join(root, 'index.html')
writeFileSync(page, readFileSync(page, 'utf8').replace('<html ', '<html data-pentomi-sonora="1" '))
const player = join(root, 'src/Player.tsx')
const round = readFileSync(player, 'utf8')
const pill = round.replace('size-18', 'h-16 w-28').replace('sm:size-20', 'sm:w-32')
  .replace('bg-[#fff6e9]', 'bg-[#ffac76]')
const rectangle = round.replace('rounded-full', 'rounded-2xl').replace('bg-[#fff6e9]', 'bg-[#8cffc4]')
const cover = rectangle.replace('rounded-[3%]', 'rounded-[25%]')
if (new Set([round, pill, rectangle, cover]).size !== 4) {
  throw new Error('Demo styles no longer match Player.tsx. Use npm run dev to record your own changes.')
}
const server = await createServer({
  root, configFile: join(app, 'vite.config.ts'), publicDir: join(app, 'public'),
  cacheDir: join(demo, 'cache'), server: { port: 5174 },
})
try {
  const ready = once(server.watcher, 'ready')
  await server.listen()
  await ready
  for (const source of [pill, rectangle, cover]) {
    // Space out real editor saves so file watchers do not combine them.
    await delay(350)
    const saved = once(server.watcher, 'change', { signal: AbortSignal.timeout(5000) })
    writeFileSync(player, source)
    await saved
  }
  console.log('Inspect the play button or cover. Turn the ring anticlockwise or press ← to rewind. Hold Space to compare.')
  console.log('Changes here affect only the temporary demo copy.')
  server.printUrls()
} catch (error) {
  await server.close()
  throw error
}
