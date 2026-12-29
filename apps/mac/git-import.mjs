import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { workerEnvironment } from './environment.mjs'
import { detectRepository } from './git.mjs'
import { prepareImport, recoverHistory } from './git-history.mjs'
import { readLibrary } from './library.mjs'

const execute = promisify(execFile)
const timeline = (file, key) => file + '\0' + key

// The web view never supplies a path, commit list, class value or author.
// Keep a digest instead of retaining the source or the plan between actions.
function digest({ summary, ancestry, working, candidates }, { status, cutoffs }) {
  const hash = createHash('sha256').update(JSON.stringify([summary, ancestry, status]))
  for (const { file, key, fingerprint } of working) {
    hash.update(JSON.stringify([file, key, fingerprint, cutoffs.get(timeline(file, key))]))
  }
  for (const { file, key, hash: commit } of candidates) hash.update(JSON.stringify([file, key, commit]))
  return hash.digest('hex')
}

// Estimate the version row, its fingerprint and timeline index. Some rows
// will link to live saves instead. Leave optional screenshots out entirely.
function versionBytes({ file, key, className }) {
  return 112 + 2 * (Buffer.byteLength(file) + Buffer.byteLength(key)) + Buffer.byteLength(className)
}

function scope({ summary, ancestry, candidates, working }, { status, cutoffs, fresh }) {
  const ranks = new Map(ancestry.map((hash, index) => [hash, index]))
  const compatible = !status || (summary.branch === status.branch && ranks.has(status.head))
  const names = new Map()
  const commits = new Set()
  const timelines = new Set()
  let earliest = Infinity
  let latest = -Infinity
  let pending = 0
  let bytes = 0
  for (const step of candidates) {
    const { file, key, hash, date } = step
    earliest = Math.min(earliest, date)
    latest = Math.max(latest, date)
    const name = key.split('#', 1)[0]
    const component = timeline(file, name)
    if (!names.has(component)) names.set(component, { name, designs: 0 })
    names.get(component).designs++

    // Mirror the Rust importer's ancestry cutoff per style key. A fresh
    // match can overlap a live save and still need a Git link.
    const id = timeline(file, key)
    const last = cutoffs.get(id)
    const cutoff = ranks.get(last?.boundary ?? last?.hash) ?? Infinity
    if (!compatible || ranks.get(hash) >= cutoff) continue
    pending++
    bytes += versionBytes(step) + 96 // Git link and position index
    commits.add(hash)
    timelines.add(id)
  }
  if (pending) {
    for (const row of working) if (timelines.has(timeline(row.file, row.key))) bytes += versionBytes(row)
    // Reserve an average attribution row without reading untrusted commit
    // text at scan time, then allow for SQLite pages and a fresh schema.
    bytes += commits.size * 256
    bytes = (Math.ceil(bytes / 4096) + (fresh ? 13 : 0)) * 4096
  }
  const components = [...names.values()].slice(0, 50).map(({ name, designs }) => ({
    name: name.length > 128 ? name.slice(0, 127) + '…' : name, designs,
  }))
  return {
    earliest: candidates.length ? earliest : null, latest: candidates.length ? latest : null,
    bytes, components, omitted: names.size - components.length, compatible, pending,
  }
}

export async function reviewGit(project, signal, base) {
  const plan = await recoverHistory(project.root, signal)
  signal.throwIfAborted()
  const snapshot = readImport(base, project.id, plan)
  const review = { id: project.id, head: plan.summary.head, digest: digest(plan, snapshot) }
  return { summary: { ...plan.summary, scope: scope(plan, snapshot) }, review }
}

// Checking status must not create a project library.
export function gitStatus(base, id) {
  return readImport(base, id).status
}

function readImport(base, id, plan) {
  const snapshot = { status: null, cutoffs: new Map(), fresh: true }
  if (!base) return snapshot
  return readLibrary(base, id, snapshot, db => {
    snapshot.fresh = false
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='git_status'").get()) return snapshot
    snapshot.status = db.prepare('SELECT head,branch,imported,linked FROM git_status').get() ?? null
    if (plan && snapshot.status) {
      // The importer assigns a unique, ascending position to each link.
      // Read the last one per style in the same snapshot as the totals.
      const links = db.prepare(`SELECT file, component, commit_hash, version_id FROM (
          SELECT file, component, MAX(position) AS latest FROM git_links
          JOIN versions ON id=version_id GROUP BY file, component
        ) JOIN git_links ON position=latest`)
      for (const row of links.iterate()) snapshot.cutoffs.set(timeline(row.file, row.component),
        { hash: row.commit_hash, version: row.version_id })

      // Shortening a clone or losing a blob can make a label-only edit
      // appear to introduce an already imported style. Check just the first
      // new step per key, within the history covered by the last import.
      const ranks = new Map(plan.ancestry.map((hash, index) => [hash, index]))
      const previous = ranks.get(snapshot.status.head)
      const same = db.prepare('SELECT 1 FROM versions WHERE id=? AND class_name=?')
      const checked = new Set()
      for (const step of plan.candidates) {
        const last = snapshot.cutoffs.get(timeline(step.file, step.key))
        const rank = ranks.get(step.hash)
        if (!last || checked.has(last) || rank >= (ranks.get(last.hash) ?? Infinity)) continue
        checked.add(last)
        if (rank >= previous && same.get(last.version, step.className)) last.boundary = step.hash
      }
    }
    return snapshot
  })
}

// A one-shot process uses the same canonical library and transaction
// machinery as the recorder, without exposing imports on its Vite pipe.
async function write(base, project, request, signal) {
  const packaged = process.env.PENTOMI_DESKTOP === '1'
  const binary = fileURLToPath(new URL('../../../../MacOS/pentomi-engine', import.meta.url))
  const manifest = fileURLToPath(new URL('../../crates/engine/Cargo.toml', import.meta.url))
  const args = packaged ? [] : ['run', '--quiet', '--locked', '--manifest-path', manifest, '--']
  const command = execute(packaged ? binary : 'cargo', [...args, '--git-history', project.root], {
    cwd: new URL('.', import.meta.url), env: workerEnvironment(base),
    signal, maxBuffer: 64 * 1024, timeout: 30000,
  })
  command.child.stdin.on('error', () => command.child.kill())
  command.child.stdin.end(JSON.stringify(request))
  const { stdout } = await command
  return JSON.parse(stdout)
}

export async function updateGit(base, project, action, value, review, signal, beforeWrite) {
  if (action === 'git-status') return gitStatus(base, project.id)
  const head = value?.head
  if (!head || typeof head !== 'string' || Object.keys(value).length !== 1) throw Error('Missing Git review.')
  if (action === 'git-remove') {
    if (gitStatus(base, project.id)?.head !== head) throw Error('Import changed.')
    return write(base, project, { type: 'remove', head }, signal)
  }
  if (review?.id !== project.id || review.head !== head) throw Error('Scan this project first.')
  const plan = await prepareImport(project.root, signal)
  const snapshot = readImport(base, project.id, plan)
  if (!plan.candidates.length || digest(plan, snapshot) !== review.digest) throw Error('Scan changed.')
  const { status } = snapshot
  const { ancestry, candidates, working, commits, summary: { branch } } = plan
  if (status && (branch !== status.branch || !ancestry.includes(status.head))) throw Error('Git lineage changed.')
  // Repeated large blobs can expand beyond the unique blob scan budget.
  let budget = 96 * 1024 * 1024
  for (const rows of [candidates, working, commits]) {
    for (const row of rows) {
      budget -= Buffer.byteLength(JSON.stringify(row)) + 1
      if (budget < 0) throw Error('Import too large.')
    }
  }
  // Large plans can take time to validate. Give cancellation a chance to
  // arrive and check the selected checkout again at the write boundary.
  const checkout = await detectRepository(project.root, { signal })
  signal.throwIfAborted()
  if (checkout.head !== head || checkout.branch !== branch || checkout.shallow !== plan.summary.shallow) {
    throw Error('Scan changed.')
  }
  beforeWrite?.()
  return write(base, project, { type: 'import', head, branch, ancestry, candidates, working, commits }, signal)
}
