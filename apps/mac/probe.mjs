import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Replace the WebKit message transport and intercept requests to open a browser.
// All other operations use the real manager over its local pipe.
export async function attachInterface(page, send) {
  const opens = []
  await page.exposeFunction('bridge', async ({request, action, id, value}) => {
    if (action === 'rendered') return {}
    if (action === 'open') {
      opens.push(id)
      return { request, result: true }
    }
    try { return { request, result: await send(action, id, value) } }
    catch (error) { return { request, error: error.message } }
  })
  await page.addInitScript(() => {
    window.webkit = { messageHandlers: { pentomi: { postMessage: async input => {
      window.pentomiReceive(await window.bridge(input))
    } } } }
  })
  return opens
}

export async function connectManager(t, dir, bundle) {
  const manager = bundle ? join(bundle, 'Contents/Resources/runtime/apps/mac/manager.mjs') : fileURLToPath(new URL('./manager.mjs', import.meta.url))
  const node = bundle ? join(bundle, 'Contents/MacOS/node') : process.execPath
  const child = spawn(node, ['--disable-warning=ExperimentalWarning', manager], {
    // Isolate temporary demos without changing the test process's TMPDIR.
    cwd: dir, env: { ...process.env, TMPDIR: dir, PATH: bundle ? '/usr/bin:/bin' : process.env.PATH, PENTOMI_DATA_DIR: dir, PENTOMI_DESKTOP: bundle ? '1' : '0' },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const end = once(child, 'exit')
  // Background Git scans can finish after a newer state or menu request.
  const pending = new Map()
  const lines = createInterface({ input: child.stdout })
  lines.on('line', line => {
    const { request, result, error } = JSON.parse(line)
    const entry = pending.get(request)
    if (!entry) return
    pending.delete(request)
    if (error) entry.reject(Error(error))
    else entry.resolve(result)
  })
  lines.on('close', () => {
    for (const entry of pending.values()) entry.reject(Error('Desktop supervisor stopped.'))
    pending.clear()
  })
  let sequence = 0
  async function send(action, id, value) {
    if (lines.closed) throw Error('Desktop supervisor stopped.')
    const request = ++sequence
    const reply = Promise.withResolvers()
    pending.set(request, reply)
    child.stdin.write(JSON.stringify({ request, action, id, value }) + '\n')
    return reply.promise
  }
  async function close() {
    child.stdin.end()
    await end
  }
  t?.after(close)
  return { send, close, pid: child.pid }
}
