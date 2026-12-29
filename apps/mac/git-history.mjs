import { isUtf8 } from 'node:buffer'
import { stripVTControlCharacters } from 'node:util'
import { eligible, sourcePath } from '../../packages/vite-plugin/src/discovery.ts'
import { detectRepository, git } from './git.mjs'
import { matchDesigns, maxFile, maxSource } from './git-designs.mjs'

const commitLimit = 500
const revisionLimit = 4000
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const regular = /^100(644|755)$/

function requireFormat(condition) {
  if (!condition) throw Error('Unexpected Git output.')
}

// Ask for one extra parent. A history boundary should never make unchanged
// files look like they were created in the oldest commit of our window.
export async function ancestry(run, head) {
  const log = await run(['log', '--first-parent', '--no-notes', '--no-show-signature',
    '--no-patch', '--max-count=' + (commitLimit + 1), '--format=%H%x00%ct', '-z', head, '--'])
  const fields = log.toString().split('\0')
  requireFormat(fields.pop() === '' && fields.length % 2 === 0 && fields[0] === head)
  const commits = new Map()
  const pairs = []
  for (let i = 0; i < fields.length && commits.size < commitLimit; i += 2) {
    const hash = fields[i]
    const parent = fields[i + 2]
    const date = Number(fields[i + 1]) * 1000
    requireFormat(oid.test(hash) && (!parent || oid.test(parent)) && Number.isFinite(new Date(date).getTime()))
    commits.set(hash, { hash, date })
    pairs.push(parent ? hash + ' ' + parent : hash)
  }
  return { commits, input: pairs.join('\n') + '\n', limited: fields.length > commitLimit * 2 }
}

// --stdin compares each commit to its explicit first parent, including merges.
// NUL framing keeps spaces and unusual characters in filenames unambiguous.
async function changes(root, run, history) {
  const raw = await run(['diff-tree', '--stdin', '--root', '-r', '--relative', '--raw', '-z',
    '--no-ext-diff', '--no-textconv', '--no-renames', '--no-abbrev', '--no-color', '--', 'src'],
    { input: history.input, maxBuffer: 16 * maxFile })
  const tokens = raw.toString().split('\0')
  requireFormat(tokens.pop() === '')
  const matches = new Map()
  const deleted = new Set()
  const rows = []
  let commit
  for (let i = 0; i < tokens.length; i++) {
    const field = tokens[i]
    if (!field.startsWith(':')) {
      commit = history.commits.get(field)
      requireFormat(commit)
      continue
    }
    const [previousMode, mode, before, blob] = field.slice(1).split(' ')
    const file = tokens[++i]
    requireFormat(commit && file && oid.test(blob))
    if (file.includes('\uFFFD') || !eligible(file)) continue
    if (!matches.has(file)) matches.set(file, !!sourcePath(root, file))
    if (!matches.get(file)) continue
    // Walking newest first. A replacement by a link or a deletion severs
    // identity even when a new component later uses this exact path.
    if (!regular.test(mode)) {
      deleted.add(file)
      continue
    }
    if (regular.test(previousMode) && before === blob) continue
    if (rows.length === revisionLimit) {
      history.limited = true
      break
    }
    rows.push({ ...commit, file, blob, disconnected: deleted.has(file) })
  }
  return { rows, paths: [...matches.values()].filter(matched => !matched).length }
}

// Size-check before reading. Only request regular, matching source objects by
// their exact IDs. No path-based filters, checkouts or historical code execution.
export async function readBlobs(run, rows, history) {
  const ids = [...new Set(rows.map(row => row.blob))]
  const sources = new Map()
  if (!ids.length) return sources
  const check = await run(['cat-file', '--batch-check'], { input: ids.join('\n') + '\n' })
  const lines = check.toString().trimEnd().split('\n')
  requireFormat(lines.length === ids.length)
  const wanted = []
  let total = 0
  for (const [i, line] of lines.entries()) {
    const [id, type, bytes] = line.split(' ')
    requireFormat(id === ids[i])
    if (type === 'missing') continue
    const size = Number(bytes)
    requireFormat(type === 'blob' && Number.isSafeInteger(size) && size >= 0)
    if (size > maxFile) continue
    if (total + size > maxSource) {
      history.limited = true
      continue
    }
    total += size
    wanted.push(id)
  }
  if (!wanted.length) return sources
  const output = await run(['cat-file', '--batch'], {
    input: wanted.join('\n') + '\n', maxBuffer: total + wanted.length * 128,
  })
  let offset = 0
  for (const id of wanted) {
    const end = output.indexOf(10, offset)
    requireFormat(end !== -1)
    const [hash, type, bytes] = output.toString('ascii', offset, end).split(' ')
    const size = Number(bytes)
    requireFormat(hash === id && type === 'blob' && Number.isSafeInteger(size) && size >= 0 && size <= maxFile)
    const raw = output.subarray(end + 1, end + 1 + size)
    offset = end + 1 + size
    requireFormat(output[offset++] === 10)
    if (raw.includes(0) || !isUtf8(raw)) continue
    const source = raw.toString('utf8')
    if (!source.startsWith('version https://git-lfs.github.com/spec/')) sources.set(id, source)
  }
  requireFormat(offset === output.length)
  return sources
}

export async function checkCheckout(root, repo, signal) {
  const current = await detectRepository(root, { signal })
  if (current.head !== repo.head || current.branch !== repo.branch || current.shallow !== repo.shallow ||
      current.prefix !== repo.prefix) throw Error('Checkout changed.')
}

// Raw source and paths stay local to the supervisor.
export async function readRevisions(root, signal = AbortSignal.timeout(15000)) {
  const repo = await detectRepository(root, { signal })
  if (repo.status !== 'ready') throw Error('No local Git history.')
  const run = (args, options) => git(root, args, { ...options, signal })
  const history = await ancestry(run, repo.head)
  const { rows, paths } = await changes(root, run, history)
  const sources = await readBlobs(run, rows, history)
  await checkCheckout(root, repo, signal)
  const gaps = new Set()
  const entries = []
  for (const row of rows) {
    if (!sources.has(row.blob)) gaps.add(row.file)
    else entries.push({ ...row, disconnected: row.disconnected || gaps.has(row.file), source: sources.get(row.blob) })
  }
  return {
    ...repo, paths, commits: history.commits.size, ancestry: [...history.commits.keys()],
    entries, skipped: rows.length - entries.length, limited: history.limited,
  }
}

// Treat Git text as untrusted. Bound UTF-8 bytes without splitting a code
// point. Preserve ordinary text verbatim, including quotes and markup.
function plainText(value, limit) {
  const text = stripVTControlCharacters(value).replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, ' ').trim()
  if (Buffer.byteLength(text) <= limit) return text
  const buffer = Buffer.alloc(limit)
  const written = buffer.write(text)
  return buffer.toString('utf8', 0, written)
}

export async function attribution(root, candidates, signal) {
  // Read only the commits that introduced a matched design. No author
  // emails, message bodies, mailmap rewrites or additional ancestry walk.
  const dates = new Map(candidates.map(({ hash, date }) => [hash, date]))
  if (!dates.size) return []
  const hashes = [...dates.keys()]
  const output = await git(root, ['log', '--no-walk=unsorted', '--no-notes', '--no-show-signature',
    '--no-color', '--no-mailmap', '--no-patch', '--encoding=UTF-8', '--format=%H%x00%an%x00%s',
    '-z', '--stdin', '--'], { input: hashes.join('\n') + '\n', signal })
  const fields = output.toString().split('\0')
  requireFormat(fields.pop() === '' && fields.length === hashes.length * 3)
  return hashes.map((hash, index) => {
    const i = index * 3
    requireFormat(fields[i] === hash)
    return {
      hash, date: dates.get(hash),
      author: plainText(fields[i + 1], 512), subject: plainText(fields[i + 2], 4096),
    }
  })
}

async function matchedHistory(root, signal, withAttribution) {
  const history = await readRevisions(root, signal)
  const { entries, head, branch, shallow, commits, skipped } = history
  const changes = new Map()
  const files = new Map()
  for (const row of entries) {
    const { hash, date, file } = row
    if (!changes.has(hash)) changes.set(hash, { hash, date, files: 0 })
    changes.get(hash).files++
    if (!files.has(file)) files.set(file, [])
    files.get(file).push(row)
  }
  const { candidates, working, components, exclusions, limited } = await matchDesigns(root, files, signal)
  if (history.paths) exclusions.paths = history.paths
  const order = new Map([...changes.keys()].reverse().map((hash, index) => [hash, index]))
  // A handler-only edit can move a candidate's attribution back to a
  // previous commit. Break ties by path and key, independent of scan order.
  const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1
  candidates.sort((a, b) => order.get(a.hash) - order.get(b.hash) ||
    compare(a.file, b.file) || compare(a.key, b.key))
  const summary = {
    status: 'ready', head, branch, shallow, commits, skipped, limited: history.limited || limited,
    revisions: entries.length, files: files.size, recent: [...changes.values()].slice(0, 5),
    designs: candidates.length, components, exclusions,
  }
  const result = { candidates, working, summary, ancestry: history.ancestry }
  if (withAttribution) result.commits = await attribution(root, candidates, signal)
  await checkCheckout(root, history, signal)
  return result
}

// Only an import needs commit text. Neither the private timelines nor the
// checkout fingerprints belong in the scan summary sent to the desktop.
export async function prepareImport(root, signal = AbortSignal.timeout(15000)) {
  return matchedHistory(root, signal, true)
}

export async function recoverHistory(root, signal = AbortSignal.timeout(15000)) {
  return matchedHistory(root, signal, false)
}

export async function scanHistory(root, signal) {
  return (await recoverHistory(root, signal)).summary
}
