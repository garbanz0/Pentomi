import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { channel } from 'node:diagnostics_channel'
import { readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { normalizePath, type ViteDevServer, type WebSocketClient } from 'vite'
import { eligible, sourceFiles, sourcePath, type Targets } from './discovery.ts'
import { captureEnabled, enabledTargets, gallery } from './gallery.ts'
import { discoverStyles } from './mark.ts'
import type { DiffReply, Patch, Recovery, TimelineReply, Version, WriteReply } from './timeline.ts'
import { jsxClass, previewCss } from './utilities.ts'

const manifest = fileURLToPath(new URL('../../../crates/engine/Cargo.toml', import.meta.url))
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
export type HistoryCounts = Record<string, Record<string, number> | null>
type Reply =
  | { file: string; counts: Record<string, number>; skipped: boolean }
  | ({ versions: Version[] } & Recovery)
  | { patch: Patch }
  | { ok: true; undoId: string | null }
  | { error: string }
type Review = { id: string; targetId: string; versionId: number; fingerprint?: string }
type Reader = { requestId: string; client: WebSocketClient; targetId: string } & (
  | { channel: 'pentomi:versions' }
  | { channel: 'pentomi:diff'; review: Review }
  | { channel: 'pentomi:write' }
)

function respond(client: WebSocketClient, channel: Reader['channel'], reply: TimelineReply | DiffReply | WriteReply) {
  if (client.socket.readyState === client.socket.OPEN) client.send(channel, reply)
}

function validRequestId(id: unknown): id is string {
  return typeof id === 'string' && !!id.trim() && id.length <= 128
}

type WriteStage = 'restored' | 'undone'
export interface GuideHost {
  enabled: boolean
  notify: (change: boolean | WriteStage) => void
  subscribe: (update: (enabled: boolean) => void) => () => void
}

// The demo keeps a single walkthrough across reloads and tabs. The only
// browser command is visibility. Only the recorder can advance write steps.
function demoGuide(server: ViteDevServer, local: WeakSet<WebSocketClient['socket']>, host?: GuideHost) {
  let enabled = host?.enabled ?? true
  let stage: 'intro' | WriteStage = 'intro'
  let target: 'PlayButton' | 'AlbumArt' | undefined
  function send(peer: WebSocketClient) {
    if (local.has(peer.socket) && peer.socket.readyState === peer.socket.OPEN) {
      peer.send('pentomi:guide', { enabled, stage, desktop: !!host, target })
    }
  }
  function broadcast() {
    for (const peer of server.ws.clients) send(peer)
  }
  function update(show: boolean) {
    enabled = show
    broadcast()
  }
  const unsubscribe = host?.subscribe(update)
  function request(data: { enabled?: boolean }, client: WebSocketClient) {
    if (!local.has(client.socket) || !data || typeof data !== 'object' || Array.isArray(data)) return
    const fields = Object.keys(data)
    if (!fields.length) return send(client)
    if (fields.length !== 1 || fields[0] !== 'enabled' || typeof data.enabled !== 'boolean') return
    if (host) host.notify(data.enabled) // Publish the preference once the Mac confirms it.
    else update(data.enabled)
  }
  server.ws.on('pentomi:guide-request', request)
  return {
    wrote(name: string, step: WriteStage) {
      if (name !== 'PlayButton' && name !== 'AlbumArt') return
      target = step === 'restored' ? name : undefined
      stage = step
      host?.notify(step)
      broadcast()
    },
    close() {
      server.ws.off('pentomi:guide-request', request)
      unsubscribe?.()
    },
  }
}

export function startRecorder(server: ViteDevServer, targets?: Targets, stylesheet?: string, shared = false, demo = false, guideHost?: GuideHost) {
  const { root, logger } = server.config
  const project = realpathSync(root)
  const projectId = createHash('sha256').update(project).digest('hex')
  const database = resolve(project, process.env.PENTOMI_DATA_DIR || join(homedir(), '.pentomi'), projectId, 'history.sqlite3')
  // A stable ID per active style lets an open dial survive a save to a
  // different component. Retire IDs when a definition or condition goes away.
  const bindings = new Map<string, Map<string, string>>()
  const registry: Record<string, { file: string; name: string }> = Object.create(null)
  function register(file: string, names: string[]) {
    const previous = bindings.get(file)
    if (previous && names.length === previous.size && names.every(name => previous.has(name))) return
    const next = new Map<string, string>()
    for (const name of names) {
      const id = previous?.get(name) ?? randomUUID()
      next.set(name, id)
      registry[id] = { file, name }
    }
    previous?.forEach((id, name) => { if (!next.has(name)) delete registry[id] })
    if (next.size) bindings.set(file, next)
    else bindings.delete(file)
    return Object.fromEntries(Array.from(next, ([name, id]) => [id, name]))
  }
  // Only a browser on the local Vite origin may change project files. Check
  // the HTTP upgrade request, never peer details supplied in a custom message.
  const local = new WeakSet<WebSocketClient['socket']>()
  server.ws.on('connection', (socket, request) => {
    const { host, origin } = request.headers
    const peer = request.socket.remoteAddress
    if (peer !== '127.0.0.1' && peer !== '::1' && peer !== '::ffff:127.0.0.1') return
    if (!host || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return
    if (origin === 'http://' + host || origin === 'https://' + host) local.add(socket)
  })
  const guide = demo ? demoGuide(server, local, guideHost) : undefined
  // A newer diff, observed edit, disconnect or confirmation retires this review.
  const reviews = new WeakMap<WebSocketClient['socket'], Review>()
  const expired = 'The file changed or the review expired. Review again.'
  const counts: HistoryCounts = {}
  const bundled = fileURLToPath(new URL('../../../../../MacOS/pentomi-engine', import.meta.url))
  const packaged = process.env.PENTOMI_DESKTOP === '1'
  const child = spawn(packaged ? bundled : 'cargo', packaged ? [] : ['run', '--quiet', '--locked', '--manifest-path', manifest], {
    cwd: root,
    // Send bindings with their file snapshot, avoiding environment size limits.
    env: { ...process.env, PENTOMI_TARGETS: '{}' },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  let stopping = false
  let failed = false
  // The engine answers each line in order. A null entry belongs to a file capture.
  const pending: (Reader | null)[] = []
  function enqueue(message: object, reader: Reader | null = null) {
    const line = JSON.stringify(message) + '\n'
    pending.push(reader)
    child.stdin.write(line)
  }
  function unavailable(reason: string) {
    if (stopping || failed) return
    failed = true
    logger.error(`[Pentomi] History unavailable. ${reason}`)
    channel('pentomi.recorder.error').publish(reason)
    for (const reader of pending) {
      if (reader) respond(reader.client, reader.channel, { requestId: reader.requestId, error: 'History unavailable' })
    }
    pending.length = 0
    for (const file of bindings.keys()) counts[file] = null
    server.ws.send('pentomi:counts', counts)
  }
  child.on('error', err => unavailable(err.message))
  child.stdin.on('error', err => unavailable(err.message))
  child.stdout.on('error', err => unavailable(err.message))
  const closed = new Promise<void>(resolve => {
    child.once('close', code => {
      unavailable(`Recorder exited (${code}). Check Cargo and restart Vite.`)
      resolve()
    })
  })

  // Gallery payloads stay on the local preview and only go to the requesting tab.
  // Resolve the file/key against discovery, never a database path from the client.
  server.ws.on('pentomi:gallery-request', (data, client) => {
    if (!validRequestId(data?.requestId)) return
    const { requestId, file, key, op } = data
    const send = (value: object) => client.send('pentomi:gallery', { requestId, ...value })
    if (!local.has(client.socket) || stopping || failed) return send({ error: 'Open the local preview to access visual history.' })
    try {
      if (op?.type === 'settings') return send({ demo, enabled: demo ? [] : enabledTargets(database) })
      if (typeof file !== 'string' || typeof key !== 'string' || !bindings.get(file)?.has(key) || counts[file] === null) {
        return send({ error: 'Component unavailable.' })
      }
      if (op?.type === 'enable' && typeof op.value === 'boolean' && !demo) {
        captureEnabled(database, file, key, op.value)
        send({ items: [] })
      } else {
        if (!['list', 'get', 'edit', 'capture'].includes(op?.type)) return send({ error: 'Unknown gallery operation.' })
        const items = gallery(database, file, key, op, !demo)
        send({ items })
        if (op.type === 'list' || op.type === 'get') return
      }
      for (const peer of server.ws.clients) {
        if (local.has(peer.socket)) peer.send('pentomi:gallery-changed', { file, key, settings: op.type === 'enable' })
      }
    } catch {
      send({ error: 'Could not access visual history. Check the preview and retry.' })
    }
  })

  // Only counts and invalidations are broadcast. Replies belong to the requesting tab.
  server.ws.on('pentomi:request-versions', (data, client) => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return
    const { file, name, requestId } = data
    if (!validRequestId(requestId)) return
    const targetId = bindings.get(file)?.get(name)
    if (Object.keys(data).length !== (data.includeGit === true ? 4 : 3) || !targetId) {
      return respond(client, 'pentomi:versions', { requestId, error: 'Unknown component' })
    }
    if (stopping || failed || counts[file] === null) {
      return respond(client, 'pentomi:versions', { requestId, error: 'History unavailable' })
    }
    // Background thumbnail reads need styles only. Commit text is opt-in
    // for an inspected component on a verified local preview connection.
    const includeGit = data.includeGit === true && local.has(client.socket)
    enqueue({ type: 'versions', file, name, includeGit }, { channel: 'pentomi:versions', requestId, client, targetId })
  })

  server.ws.on('pentomi:request-diff', (data, client) => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return
    const { targetId, versionId, requestId } = data
    if (!validRequestId(requestId)) return
    if (Object.keys(data).length !== 3 || typeof targetId !== 'string' || !Object.hasOwn(registry, targetId) ||
        !Number.isSafeInteger(versionId) || versionId <= 0) {
      return respond(client, 'pentomi:diff', { requestId, error: 'Invalid diff request' })
    }
    if (stopping || failed) {
      return respond(client, 'pentomi:diff', { requestId, error: 'History unavailable' })
    }
    const review: Review = { id: randomUUID(), targetId, versionId }
    reviews.set(client.socket, review)
    enqueue({ type: 'diff', targetId, versionId }, { channel: 'pentomi:diff', requestId, client, targetId, review })
  })

  for (const type of ['restore', 'undo'] as const) {
    server.ws.on('pentomi:request-' + type, (data, client) => {
      if (!data || typeof data !== 'object' || Array.isArray(data)) return
      const { requestId, targetId } = data
      if (!validRequestId(requestId)) return
      const reader: Reader = { channel: 'pentomi:write', requestId, client, targetId }
      const reject = (error: string) => respond(client, reader.channel, { requestId, error })
      if (!local.has(client.socket)) return reject('Open the local Vite preview to edit source files.')
      if (typeof targetId !== 'string' || !Object.hasOwn(registry, targetId)) return reject('Unknown component')
      if (stopping || failed || counts[registry[targetId].file] === null) return reject('History unavailable')
      if (type === 'restore') {
        const review = reviews.get(client.socket)
        if (Object.keys(data).length !== 4 || !review?.fingerprint || review.id !== data.reviewId ||
            review.targetId !== targetId || review.versionId !== data.versionId) return reject(expired)
        reviews.delete(client.socket)
        enqueue({ type, targetId, versionId: review.versionId, fingerprint: review.fingerprint }, reader)
      } else {
        const { undoId } = data
        if (Object.keys(data).length !== 3 || typeof undoId !== 'string' || !/^[a-f0-9]{32}$/.test(undoId)) {
          return reject('Invalid undo request')
        }
        enqueue({ type, targetId, undoId }, reader)
      }
    })
  }

  async function sendTimeline({ client, requestId, targetId }: Reader, reply: { versions: Version[] } & Recovery) {
    try {
      const { versions: stored, undoId, undoDepth, undoTarget, undoStale } = reply
      // JavaScript string literals in ternaries don't decode JSX entities.
      const versions = registry[targetId]?.name.includes('#') ? stored
        : stored.map(v => ({ ...v, className: jsxClass(v.className) }))
      const css = await previewCss(project, versions.map(v => v.className), stylesheet)
      if (!stopping) respond(client, 'pentomi:versions', registry[targetId]
        ? { requestId, projectId, targetId, versions, css, undoId, undoDepth, undoTarget, undoStale }
        : { requestId, error: 'Unknown component' })
    } catch (error) {
      logger.error(`[Pentomi] Could not generate preview CSS. ${error}`)
      respond(client, 'pentomi:versions', { requestId, error: 'Check the Pentomi stylesheet and the Vite terminal.' })
    }
  }

  function report(reply: Reply) {
    const reader = pending.shift()
    if (reader) {
      const { client, channel, requestId } = reader
      if ('error' in reply) return respond(client, channel, { requestId, error: reply.error })
      if (!registry[reader.targetId]) return respond(client, channel, { requestId, error: expired })
      if (channel === 'pentomi:diff') {
        const { review } = reader
        if (reviews.get(client.socket) !== review) return respond(client, channel, { requestId, error: expired })
        const target = registry[reader.targetId]
        if ('patch' in reply && reply.patch.versionId === review.versionId &&
            reply.patch.file === target.file && reply.patch.name === target.name) {
          review.fingerprint = reply.patch.fingerprint
          return respond(client, channel, { requestId, reviewId: review.id, patch: reply.patch })
        }
      } else if (channel === 'pentomi:versions' && 'versions' in reply) {
        return void sendTimeline(reader, reply)
      } else if (channel === 'pentomi:write' && 'ok' in reply && reply.ok) {
        respond(client, channel, { requestId, ok: true, undoId: reply.undoId })
        guide?.wrote(registry[reader.targetId].name, reply.undoId ? 'restored' : 'undone')
        // Publish counts promptly, even if an editor's next save beats the watcher.
        return onSave(join(root, registry[reader.targetId].file))
      }
      return respond(client, channel, { requestId, error: 'History unavailable' })
    }
    if (reader === undefined || 'versions' in reply || 'patch' in reply || 'ok' in reply) throw new Error('Unexpected recorder response')
    if ('error' in reply) throw new Error(reply.error)
    const { file, skipped } = reply
    const active = bindings.get(file)
    if (!active) return
    if (skipped) logger.warn(`[Pentomi] Skipped invalid save of ${file}. Previous history retained.`)
    counts[file] = Object.fromEntries(Array.from(active.keys(), name => [name, reply.counts[name] ?? 0]))
    server.ws.send('pentomi:counts', { [file]: counts[file] })
  }
  createInterface({ input: child.stdout }).on('line', line => {
    if (stopping || failed) return
    try {
      report(JSON.parse(line))
    } catch (error) {
      // A parse error can quote a fragment of a private timeline reply.
      unavailable(error instanceof SyntaxError ? 'Invalid recorder response.' : `Recorder failure. ${error}`)
    }
  })

  // Snapshot each observed save immediately, in order, even while Cargo is starting.
  // No transform or page request is required for a file to have a history.
  function retire(file: string) {
    if (!bindings.has(file)) return
    enqueue({ type: 'record', file, names: [], source: '', bindings: register(file, []) })
    delete counts[file]
    server.ws.send('pentomi:counts', { [file]: null })
  }
  function capture(file: string) {
    if (stopping || failed) return
    try {
      const absolute = sourcePath(project, file)
      if (!absolute) return retire(file)
      const source = utf8.decode(readFileSync(absolute))
      const names = discoverStyles(source, file).filter(key => !targets || targets[file].includes(key.split('#')[0]))
      if (!names.length) return retire(file)
      enqueue({ type: 'record', file, names, source, bindings: register(file, names), shared })
    } catch (error) {
      logger.warn(`[Pentomi] Cannot read ${file}. ${error}`)
      retire(file)
    }
  }
  function invalidate(path: string) {
    const file = normalizePath(relative(root, path))
    if (!eligible(file, targets)) return
    for (const { socket } of server.ws.clients) {
      const review = reviews.get(socket)
      if (review && registry[review.targetId]?.file === file) reviews.delete(socket)
    }
    // Invalidate even when the edit doesn't produce a new style.
    bindings.get(file)?.forEach(targetId => server.ws.send('pentomi:invalidate', { targetId }))
    return file
  }
  function onSave(path: string) {
    const file = invalidate(path)
    if (file) capture(file)
  }
  function onUnlink(path: string) {
    const file = invalidate(path)
    if (file && !stopping && !failed) retire(file)
  }
  server.watcher.on('change', onSave).on('add', onSave).on('unlink', onUnlink)
  for (const file of sourceFiles(project, targets, message => logger.warn(message))) capture(file)

  return async () => {
    if (!stopping) {
      stopping = true
      guide?.close()
      server.watcher.off('change', onSave).off('add', onSave).off('unlink', onUnlink)
      child.stdin.end()
      // Flush pending saves, but don't block a Vite restart on a stuck Cargo build.
      const timeout = setTimeout(() => child.kill(), 6000)
      await closed
      clearTimeout(timeout)
    }
    return closed
  }
}
