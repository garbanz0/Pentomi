import { isUtf8 } from 'node:buffer'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { workerEnvironment } from './environment.mjs'
import { sourcePath } from '../../packages/vite-plugin/src/discovery.ts'
import { discoverStyles } from '../../packages/vite-plugin/src/mark.ts'
import { jsxClass } from '../../packages/vite-plugin/src/utilities.ts'

export const maxFile = 1024 * 1024
export const maxSource = 32 * maxFile
const maxComparisons = 100_000

// No database, project cwd or restore commands on this pipe. Analyze one
// snapshot at a time so large scans cannot queue unbounded TSX or ASTs.
function analyzer(signal) {
  const packaged = process.env.PENTOMI_DESKTOP === '1'
  const engine = fileURLToPath(new URL('../../../../MacOS/pentomi-engine', import.meta.url))
  const manifest = fileURLToPath(new URL('../../crates/engine/Cargo.toml', import.meta.url))
  const args = packaged ? [] : ['run', '--quiet', '--locked', '--manifest-path', manifest, '--']
  const child = spawn(packaged ? engine : 'cargo', [...args, '--analyze-styles'], {
    cwd: new URL('.', import.meta.url), env: workerEnvironment(), signal, stdio: ['pipe', 'pipe', 'ignore'],
  })
  const lines = createInterface({ input: child.stdout })
  const replies = lines[Symbol.asyncIterator]()
  child.on('error', () => lines.close())
  child.stdin.on('error', () => lines.close())
  async function analyze(file, source) {
    signal.throwIfAborted()
    child.stdin.write(JSON.stringify({ source }) + '\n')
    const line = await replies.next()
    if (line.done) throw Error('Style analysis stopped.')
    const report = JSON.parse(line.value)
    if (report.invalid) return report
    // Babel decides which roots can be instrumented in Vite. The Rust
    // writer decides which exact literals can be safely addressed.
    let allowed
    try { allowed = new Set(discoverStyles(source, file)) }
    catch { return { invalid: true } }
    const rejected = new Set(report.styles.filter(s => !allowed.has(s.key)).map(s => s.key.split('#')[0]))
    report.unsupported += rejected.size
    report.styles = report.styles.filter(s => !rejected.has(s.key.split('#')[0]))
    return report
  }
  return { analyze, close() { lines.close(); child.stdin.end(); child.kill() } }
}

function identity(info) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
}

async function workingCopy(root, file, remaining) {
  const path = sourcePath(root, file)
  if (!path) return
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat({ bigint: true })
    if (!info.isFile() || info.size > maxFile) return
    const bytes = Number(info.size)
    if (bytes > remaining) return { limited: true }
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer)
    if (bytesRead !== bytes || !isUtf8(buffer) || buffer.includes(0)) return
    const fingerprint = createHash('sha256').update(buffer).digest('hex')
    return { source: buffer.toString(), bytes, stamp: identity(info), fingerprint }
  } finally {
    await handle.close()
  }
}

// Compare JSX as rendered, while retaining original bytes for the writer.
// Conditional JS strings cannot be entity-escaped. Replacing one arm by
// the other would make the branches indistinguishable to the inspector.
function comparable(style, live, opposite) {
  if (!opposite) return jsxClass(style.value)
  if (style.value === opposite.value || style.value.includes(live.quote) || /[\\\r\n]/.test(style.value)) return
  return style.value
}

function tracks(styles) {
  const current = new Map(styles.map(style => [style.key, style]))
  const result = new Map()
  for (const live of styles) {
    const parts = live.key.split('#')
    let opposite
    if (parts.length > 1) {
      parts[2] = parts[2] === '1' ? '0' : '1'
      opposite = current.get(parts.join('#'))
      if (!opposite) continue
    }
    result.set(live.key, { live, opposite, previous: opposite ? live.value : jsxClass(live.value) })
  }
  return result
}

export async function matchDesigns(root, files, signal) {
  const candidates = []
  const working = []
  const components = new Set()
  const exclusions = {}
  function skip(key, count = 1) {
    if (count) exclusions[key] = (exclusions[key] ?? 0) + count
  }
  const checked = new Map()
  const cache = new Map()
  let remaining = maxSource
  let comparisons = 0
  let limited = false
  let reader
  async function inspect(file, source, blob) {
    reader ??= analyzer(signal)
    // Identical committed blobs may be shared by many files. The parser
    // sees only eligible paths. Match component identities per file below.
    const result = cache.get(blob) ?? await reader.analyze(file, source)
    if (blob) cache.set(blob, result)
    if (result.invalid) {
      skip('invalid')
      return
    }
    skip('unsupported', result.unsupported)
    skip('ambiguous', result.ambiguous)
    return result.styles
  }

  try {
    for (const [file, rows] of files) {
      signal.throwIfAborted()
      const copy = await workingCopy(root, file, remaining).catch(() => undefined)
      if (!copy) { skip('unreadable'); continue }
      if (copy.limited) { limited = true; break }
      checked.set(file, copy.stamp)
      remaining -= copy.bytes
      const live = await inspect(file, copy.source)
      if (!live) continue
      const current = tracks(live)
      // Walk back from the working file. Once a key vanishes, stop following
      // it even if a still older definition happens to reuse the same name.
      let active = current
      for (const [index, row] of rows.entries()) {
        signal.throwIfAborted()
        if (row.disconnected) { skip('gaps', rows.length - index); break }
        const styles = row.source === copy.source ? live : await inspect(file, row.source, row.blob)
        if (!styles) { skip('gaps', rows.length - index - 1); break }
        comparisons += styles.length
        if (comparisons > maxComparisons) { limited = true; break }
        const next = new Map()
        for (const style of styles) {
          const { key, tag } = style
          const track = active.get(key)
          if (!track || track.live.tag !== tag) {
            skip(current.get(key)?.live.tag === tag ? 'gaps' : 'changed')
            continue
          }
          next.set(key, track)
          const value = comparable(style, track.live, track.opposite)
          if (value === undefined) {
            // An omitted transition ends the run. A still older repeat
            // must not take credit for the newer commit.
            track.candidate = undefined
            skip('unsafe')
            continue
          }
          const candidate = { file, key, className: style.value, hash: row.hash, date: row.date }
          if (track.previous === value) {
            // Attribute a repeated run to the commit that introduced the
            // style, never to a subsequent edit of text or behaviour.
            if (track.candidate) Object.assign(track.candidate, candidate)
            skip('duplicate')
          } else {
            track.previous = value
            track.candidate = candidate
            track.matched = true
            candidates.push(candidate)
            components.add(file + ':' + key.split('#')[0])
          }
        }
        active = next
      }
      // Keep one baseline for each matched timeline, including unstaged
      // edits. Do not seed a sibling or the other arm of a conditional.
      for (const [key, track] of current) {
        if (track.matched) working.push({ file, key, className: track.live.value, fingerprint: copy.fingerprint })
      }
      if (limited) break
    }
  } finally {
    reader?.close()
  }
  // Do not report a match for a working copy replaced during the scan.
  for (const [file, stamp] of checked) {
    signal.throwIfAborted()
    const path = sourcePath(root, file)
    if (!path || identity(await stat(path, { bigint: true })) !== stamp) throw Error('Working source changed.')
  }
  return { candidates, working, components: components.size, exclusions, limited }
}
