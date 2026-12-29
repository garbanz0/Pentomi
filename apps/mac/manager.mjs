import { execFile, fork } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify, stripVTControlCharacters } from 'node:util'
import { workerEnvironment } from './environment.mjs'
import { library, projectId, settings } from './library.mjs'
import { gallery } from '../../packages/vite-plugin/src/gallery.ts'

const open = async (url) => promisify(execFile)('/usr/bin/open', [url], { env: workerEnvironment() })
const base = process.env.PENTOMI_DATA_DIR || join(homedir(), '.pentomi')
const prefs = settings(base)
const { data } = prefs
let running
let lastFailure = ''
let shuttingDown = false
const gitOperations = new Set(['git-scan', 'git-import', 'git-remove'])
let gitTask
let gitReview
const demo = { id: 'demo', name: 'Sonora', demo: true }
// Only the visibility preference and completion survive a restart. A demo
// restore belongs to a disposable copy and cannot be undone once it closes.
let stage = data.guide === 'complete' ? 'complete' : 'intro'
const guideEnabled = () => data.guide === 'enabled' || (data.guide === undefined && !data.projects.length)
function guide(enabled) {
  if (typeof enabled !== 'boolean') throw Error('Choose whether to show the guide.')
  if (enabled !== guideEnabled()) prefs.update(data, { guide: enabled ? 'enabled' : 'dismissed' })
  if (enabled && stage === 'complete') stage = 'intro'
  if (running?.temp && running.child.connected && !running.expected) {
    running.child.send({ guide: enabled }, () => {}) // The demo may have closed in the meantime.
  }
}
function projects() { return [demo, ...data.projects] }
function select(id) {
  const project = projects().find(p => p.id === id)
  if (!project) throw Error('Choose a project first.')
  return project
}
function state() {
  return {
    projects: projects().map(p => ({ ...p, missing: !p.demo && !existsSync(p.root) })),
    active: running?.id, url: running?.url, failure: lastFailure,
    siteWarning: running?.siteWarning,
    siteReview: running?.site?.siteReview ?? undefined,
    siteUndo: running?.site?.siteUndo ?? undefined,
    guide: { enabled: guideEnabled(), stage },
  }
}
async function check(project) {
  if (project.demo) return { ready: true, checks: [] }
  const { checkProject } = await import('./preflight.mjs')
  return checkProject(project)
}
function folderId(path) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  return stat?.isDirectory() ? `${stat.dev}:${stat.ino}` : null
}
function clean(session) {
  if (running !== session) return
  running = undefined
  if (session.temp) {
    if (stage === 'restored') stage = 'intro'
    if (session.tempId && folderId(session.temp) === session.tempId) {
      rmSync(session.temp, { recursive: true, force: true })
    }
  }
}
async function stop() {
  const session = running
  if (!session) return
  session.expected = true
  if (session.child.exitCode === null && session.child.signalCode === null) {
    session.child.kill('SIGTERM')
    const killer = setTimeout(() => session.child.kill('SIGKILL'), 6000)
    await session.closed
    clearTimeout(killer)
  }
  clean(session)
}
async function start(project) {
  if (running?.id === project.id && running.url) return state()
  // Check again at start. A failed setup should leave the current preview intact.
  const report = await check(project)
  if (!report.ready) throw Error(report.checks.find(row => row.status === 'error').detail)
  await stop()
  if (shuttingDown) throw Error('Pentomi is closing.')
  lastFailure = ''
  const temp = project.demo ? realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-sonora-'))) : null
  const tempId = temp && folderId(temp)
  const root = temp ? join(temp, 'app') : realpathSync(project.root)
  if (!temp && root !== project.root) throw Error('The folder changed. Add its new location and try again.')
  const history = temp ? join(temp, 'history') : base
  if (temp) mkdirSync(root)
  const vanilla = project.kind === 'vanilla'
  const entry = vanilla ? './site-preview.mjs' : './launch.ts'
  const child = fork(fileURLToPath(new URL(entry, import.meta.url)), [], {
    cwd: root, silent: true, execArgv: ['--experimental-strip-types', '--disable-warning=ExperimentalWarning'],
    env: workerEnvironment(history),
  })
  const session = { id: project.id, temp, tempId, history, root, child, closed: new Promise(resolve => child.once('close', resolve)), output: '' }
  running = session
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', chunk => { session.output = stripVTControlCharacters(session.output + chunk).slice(-4000) })
  }
  try {
    session.closed.then(() => {
      if (!session.expected && running === session) {
        lastFailure = session.failure || session.output.trim().slice(-900) || 'The preview stopped. Start it again to continue.'
        clean(session)
        // A hidden window suspends polling. Keep the native menu in sync
        // when a previously healthy preview exits on its own.
        if (session.url && process.env.PENTOMI_MENU === '1') {
          process.stdout.write(JSON.stringify({ event: 'preview-failed', result: state() }) + '\n')
        }
      }
    })
    const ready = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('The preview took too long. Check the project configuration and try again.')), 60000)
      const end = () => clearTimeout(timeout)
      child.once('close', () => { end(); reject(Error(session.output.trim().slice(-900) || 'Preview stopped during startup.')) })
      const fail = error => {
        end()
        session.failure = error.message || String(error)
        reject(error)
      }
      child.on('error', fail)
      child.on('message', reply => {
        if (vanilla && reply?.site) {
          const requested = reply.site.siteReview?.action === 'restore' &&
            reply.site.siteReview.token !== session.site?.siteReview?.token
          session.site = reply.site
          if (requested && running === session && !session.expected && process.env.PENTOMI_MENU === '1') {
            process.stdout.write(JSON.stringify({ event: 'site-review' }) + '\n')
          }
          return
        }
        if (vanilla && reply?.command) {
          if (session.waiting?.command === reply.command) session.waiting.done(reply.problem)
          return
        }
        if (vanilla && typeof reply?.siteWarning === 'string') {
          session.siteWarning = reply.siteWarning
          return
        }
        if (reply && Object.hasOwn(reply, 'guide')) {
          // A project's Vite config shares its child process. Only a running
          // bundled player can signal demonstration progress or dismissal.
          if (running !== session || !temp || !session.url || session.expected) return
          if (reply.guide === 'restored' || reply.guide === 'undone') stage = reply.guide
          else if (typeof reply.guide === 'boolean') {
            try { guide(reply.guide) } catch {
              // If settings failed to save, keep all tabs on the last saved preference.
              if (child.connected) child.send({ guide: guideEnabled() }, () => {})
            }
          }
          return
        }
        end()
        if (reply?.error) return fail(Error(reply.error))
        if (session.url) return
        if (!URL.canParse(reply?.url)) return reject(Error('Expected a local preview address.'))
        const url = new URL(reply.url)
        if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port) return reject(Error('Expected a local preview.'))
        resolve(url)
      })
      const request = project.demo ? { demo: true, tempId, guide: guideEnabled() }
        : vanilla ? { root, port: project.port } : { theme: project.theme, port: project.port ?? 0 }
      child.send(request, error => {
        if (error) fail(error)
      })
    })
    const url = await ready
    session.url = url.href
    if (project.demo) stage = 'intro'
    else {
      prefs.remember({ ...project, port: Number(url.port) }, { guide: 'complete' })
      stage = 'complete'
    }
    return state()
  } catch (error) {
    await stop()
    throw error
  }
}

// Scans and the recheck before import can be cancelled. Once the engine
// starts a transaction, wait for its result instead of racing a commit.
function cancelGit(id) {
  if (!gitTask || gitTask.id !== id || !['scanning', 'checking'].includes(gitTask.phase)) return false
  gitTask.controller.abort()
  return true
}

async function gitWork(project, action, value) {
  const scanning = action === 'git-scan'
  const removing = action === 'git-remove'
  if (gitTask && gitTask.phase !== 'scanning') throw Error('A Git update is already in progress.')
  if (!scanning && running?.id === project.id) throw Error('Stop this preview before changing Git history.')
  gitTask?.controller.abort()
  const review = gitReview
  gitReview = undefined
  const controller = new AbortController()
  const task = {
    id: project.id, controller, done: Promise.withResolvers(),
    phase: scanning ? 'scanning' : removing ? 'removing' : 'checking',
  }
  gitTask = task
  const timeout = AbortSignal.timeout(scanning ? 15000 : 30000)
  const signal = AbortSignal.any([controller.signal, timeout])
  try {
    const { reviewGit, updateGit } = project.kind === 'vanilla'
      ? await import('./site-git-import.mjs') : await import('./git-import.mjs')
    signal.throwIfAborted()
    if (scanning) {
      const result = await reviewGit(project, signal, base)
      signal.throwIfAborted()
      gitReview = result.review
      return result.summary
    }
    return await updateGit(base, project, action, value, review, signal, () => { task.phase = 'saving' })
  } catch (error) {
    // Never relay Git or engine diagnostics. They may contain local paths,
    // commit text or source. Only describe the action needed to recover.
    if (controller.signal.aborted) throw Error(scanning ? 'Git scan cancelled.' : 'Git import cancelled.')
    if (scanning) {
      if (timeout.aborted) throw Error('Git scan timed out. You can still start the preview.')
      throw Error('Could not read local Git history. Check the checkout and scan again. Recording still works without Git.')
    }
    if (timeout.aborted) throw Error('Git update timed out. Check the local history before trying again.')
    if (removing) throw Error('Could not remove the Git import. Check the current import and try again.')
    if (error.message === 'Import too large.') throw Error('This Git history is too large to import. Recording still works without Git.')
    if (error.message === 'Git lineage changed.') throw Error('The branch or commit history changed. Return to the imported branch and scan again.')
    if (error.message === 'Git element changed.') throw Error('An element’s history has a gap. Check the previous import before starting over.')
    if (task.phase === 'checking') throw Error('Could not verify this review. Check the branch and working files, then scan again.')
    throw Error('Could not save Git designs. Check the local library and scan again.')
  } finally {
    if (gitTask === task) gitTask = undefined
    task.done.resolve()
  }
}

let sequence = 0
async function siteCommand(id, action, value) {
  const session = running
  if (session?.id !== id || !session?.url || session.expected || !session.child.connected) {
    throw Error('Start this website preview to review its styles.')
  }
  const command = ++sequence
  await new Promise((resolve, reject) => {
    const closed = () => done('The preview stopped. Check the source before trying again.')
    function done(problem) {
      if (session.waiting?.command !== command) return
      session.waiting = undefined
      session.child.off('close', closed)
      if (problem) reject(Error(problem))
      else resolve()
    }
    session.waiting = { command, done }
    session.child.once('close', closed)
    session.child.send({ command, action, value }, error => { if (error) closed() })
  })
  return state()
}

async function handle({ action, id, value }) {
  if (action === 'state') return state()
  if (action === 'guide') { guide(value); return state() }
  if (action === 'stop') {
    if (id != null && id !== running?.id) throw Error('The active preview changed. Check the recording status and try again.')
    await stop()
    lastFailure = ''
    return state()
  }
  // Keep the first-run guide through setup, even if the first folder has
  // missing dependencies. Save it atomically with the new recent project.
  if (action === 'add') return prefs.add(value, guideEnabled() ? { guide: 'enabled' } : {})
  const project = select(id)
  if (action === 'check') {
    const report = await check(project)
    if (!project.demo) {
      const { detectRepository } = await import('./git.mjs')
      const { status, branch, head, shallow } = await detectRepository(project.root, { signal: AbortSignal.timeout(2500) })
      report.git = { status, branch, head, shallow }
    }
    return report
  }
  if (project.kind === 'vanilla') {
    if (['site-confirm', 'site-cancel', 'site-undo-review'].includes(action)) return siteCommand(id, action, value)
    if (action === 'library' || action === 'versions') {
      try {
        const { siteLibrary } = await import('./site-history.mjs')
        return siteLibrary(base, id, action === 'versions' ? value ?? {} : undefined)
      } catch {
        throw Error('Could not read style history. Check access to the local library and try again.')
      }
    }
    if (!['start', 'open', 'reveal', 'forget', 'git-status', 'git-progress', 'git-cancel'].includes(action) &&
        !gitOperations.has(action)) {
      throw Error('Static sites support inspection and recording. Review a saved declaration in Pentomi to restore it.')
    }
  }
  if (!project.demo) {
    if (action === 'git-progress') return gitTask?.id === id ? gitTask.phase : null
    if (action === 'git-cancel') return cancelGit(id)
    if (action === 'git-status') {
      try {
        const { gitStatus } = project.kind === 'vanilla'
          ? await import('./site-git-import.mjs') : await import('./git-import.mjs')
        return gitStatus(base, id)
      } catch {
        throw Error('Could not read the local Git import. Check access to the project library.')
      }
    }
    if (gitOperations.has(action)) return gitWork(project, action, value)
    if (gitTask?.id === id && gitTask.phase !== 'scanning' &&
        (action === 'start' || action === 'forget' || (action === 'gallery' && value?.op?.type === 'edit'))) {
      throw Error('Wait for the Git update to finish before changing this project.')
    }
  }
  if (action === 'start' || action === 'forget') {
    if (gitTask?.phase === 'scanning') gitTask.controller.abort()
    gitReview = undefined
  }
  if (action === 'start') return start(project)
  if (action === 'open' && running?.id === project.id && running.url) {
    await open(running.url)
    return true
  }
  if (action === 'library' || action === 'versions' || action === 'gallery') {
    const session = project.demo ? running?.id === project.id && running : null
    if (project.demo && !session) return []
    const directory = session ? session.history : base
    const projectKey = session ? projectId(session.root) : id
    if (action === 'gallery') {
      if (!['list', 'get', 'edit'].includes(value?.op?.type)) throw Error('Unsupported gallery operation.')
      return gallery(join(directory, projectKey, 'history.sqlite3'), value.file, value.key, value.op)
    }
    return library(directory, projectKey, action === 'versions' ? value : undefined)
  }
  if (action === 'reveal' && !project.demo) { await open(project.root); return true }
  if (action === 'forget' && !project.demo && running?.id !== project.id) {
    prefs.update(data, { projects: data.projects.filter(p => p !== project) })
    return state()
  }
  if (action === 'theme' && !project.demo && running?.id !== project.id) {
    const name = value.trim()
    if (name && (!name.endsWith('.css') || name.split('/').some(part => !part || part === '..'))) {
      throw Error('Use a relative CSS file path, for example src/index.css.')
    }
    prefs.update(project, { theme: name })
    return state()
  }
  throw Error('This action is unavailable. Check the preview status.')
}

// One local pipe connects the native host to this supervisor. Project Vite
// configs run in a second process and cannot issue desktop commands over stdout.
const input = createInterface({ input: process.stdin })
async function shutdown() {
  // On EOF cancel reads and give SQLite a chance to finish an accepted
  // write. The native host sends SIGTERM if graceful shutdown times out.
  if (shuttingDown) return gitTask?.controller.abort()
  shuttingDown = true
  if (gitTask) cancelGit(gitTask.id)
  await Promise.all([stop(), gitTask?.done.promise])
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
input.on('close', shutdown)
async function respond(request) {
  try {
    const result = await handle(request)
    if (shuttingDown) return
    process.stdout.write(JSON.stringify({ request: request.request, result }) + '\n')
  } catch (error) {
    if (shuttingDown) return
    process.stdout.write(JSON.stringify({ request: request?.request, error: String(error.message).slice(0, 1400) }) + '\n')
  }
}
for await (const line of input) {
  if (shuttingDown) break
  let request
  try { request = JSON.parse(line) } catch { request = {} }
  // Keep the pipe responsive to cancellation, progress and native menu
  // actions. Concurrent Git mutations are rejected before the first await.
  if (gitOperations.has(request?.action)) void respond(request)
  else await respond(request)
}
