// Assemble a page and its local stylesheets at the same commit. Source text
// stays in this scan. Nothing from an old tree is installed or run.
import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { detectRepository, git } from './git.mjs'
import { ancestry, attribution, checkCheckout, readBlobs } from './git-history.mjs'
import { maxSource, publicName, readSource, stamp } from './site-files.mjs'
import { pageStyles } from './site-designs.mjs'
import { parseStyles } from './site-css.mjs'

const regular = /^100(644|755)$/
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const pageName = /\.html?$/i
const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1

// Reject a link in any path component, including a replaced project folder.
// Unlike the recorder process, the manager's working directory isn't the site.
function infoFor(root, file) {
  try {
    let path = root
    for (const part of file.split('/')) {
      if (!lstatSync(path).isDirectory()) return
      path = join(path, part)
    }
    const info = lstatSync(path, { bigint: true })
    if (info.isFile() && info.nlink === 1n && realpathSync(path) === path) return info
  } catch { /* Temporarily missing or inaccessible. */ }
}

function verifyFiles(root, stamps) {
  return () => {
    for (const [file, before] of stamps) {
      if (stamp(infoFor(root, file)) !== before) throw Error('Working source changed.')
    }
  }
}

function workingCopy(root, state) {
  const stamps = new Map()
  const sources = new Map()
  const digest = createHash('sha256')
  let remaining = 16n * maxSource
  function read(file) {
    if (sources.has(file)) return sources.get(file)
    if (stamps.size >= 512) { state.limited = true; return }
    const info = infoFor(root, file)
    const before = stamp(info)
    stamps.set(file, before)
    digest.update(JSON.stringify([file, before]))
    sources.set(file, undefined)
    if (!info || info.size > maxSource) return
    if (info.size > remaining) { state.limited = true; return }
    remaining -= info.size
    const path = join(root, file)
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (stamp(fstatSync(fd, { bigint: true })) !== before || realpathSync(path) !== path) return
      const data = readSource(fd, info.size)
      if (data.includes(0) || !isUtf8(data)) return
      digest.update(data)
      const text = data.toString()
      sources.set(file, text)
      return text
    } finally { closeSync(fd) }
  }
  return { read, check: verifyFiles(root, stamps), fingerprint: () => digest.digest('hex') }
}

async function headTree(run, head, skip) {
  const raw = await run(['ls-tree', '-r', '-z', head, '--', '.'], { maxBuffer: 16 * 1024 * 1024 })
  const tree = new Map()
  for (const row of raw.toString().split('\0')) {
    const tab = row.indexOf('\t')
    const file = row.slice(tab + 1)
    if (!/\.(?:html?|css)$/i.test(file) || file.includes('\uFFFD') || !file.split('/').every(publicName)) continue
    const [mode, type, blob] = row.slice(0, tab).split(' ')
    if (!regular.test(mode) || type !== 'blob' || !oid.test(blob)) { skip('paths'); continue }
    tree.set(file, blob)
  }
  return tree
}

// Process newest to oldest. Stop at the first addition or replacement by a
// link. An older page with the same path may have a completely different owner.
async function changes(run, history, files, skip) {
  const raw = await run(['diff-tree', '--stdin', '--root', '-r', '--relative', '--raw', '-z',
    '--no-ext-diff', '--no-textconv', '--no-renames', '--no-abbrev', '--no-color', '--', '.'],
    { input: history.input, maxBuffer: 16 * 1024 * 1024 })
  const tokens = raw.toString().split('\0')
  const additions = new Map()
  const revisions = new Map()
  let commit
  let count = 0
  for (let i = 0; i < tokens.length - 1; i++) {
    const field = tokens[i]
    if (!field.startsWith(':')) {
      commit = history.commits.get(field)
      if (!commit) throw Error('Unexpected Git commit.')
      continue
    }
    const file = tokens[++i]
    if (!files.has(file)) continue
    if (additions.has(file)) {
      // An ordinary first addition or a shallow root is not proof of a
      // discontinuity. An older entry at that path is.
      additions.get(file).reused = true
      skip('gaps')
      continue
    }
    const [previous, mode, before, blob] = field.slice(1).split(' ')
    if (!commit || !regular.test(mode) || !oid.test(before) || !oid.test(blob)) throw Error('Unexpected Git revision.')
    if (regular.test(previous) && before === blob) continue
    if (++count > 4000) {
      // Never assemble a page from an incomplete commit.
      revisions.delete(commit)
      history.limited = true
      break
    }
    const update = { file, blob, before: regular.test(previous) ? before : null }
    if (!update.before) {
      update.reused = previous !== '000000'
      additions.set(file, update)
    }
    if (!revisions.has(commit)) revisions.set(commit, [])
    revisions.get(commit).push(update)
  }
  return revisions
}

// Compare author data in source order, ignoring coordinates. Avoid expanding
// large shared rules once for every element when computing the scan budget.
function matcher(history, skip) {
  const signatures = new WeakMap()
  let remaining = 64 * 1024 * 1024
  let matches = 100_000
  function describe(element) {
    const hash = createHash('sha256')
    let bytes = 0
    for (const rule of element.rules) {
      if (!signatures.has(rule)) {
        const data = JSON.stringify([rule.key, rule.declarations])
        signatures.set(rule, {
          hash: createHash('sha256').update(data).digest(),
          bytes: Buffer.byteLength(JSON.stringify(rule)),
        })
      }
      const entry = signatures.get(rule)
      hash.update(entry.hash)
      bytes += entry.bytes
    }
    if ((matches -= element.rules.length) < 0) return
    return { signature: hash.digest('hex'), bytes }
  }
  const tracks = []
  const candidates = []
  // A refresh must not silently connect the newer identity to a link on
  // the older side of a gap. Record the oldest *valid* matching snapshot.
  // A previous link at the boundary itself is still safe. No snapshot
  // means this key has no candidate that could extend an old timeline.
  const gaps = new Map()
  function stop(page, key) {
    if (page.boundary) gaps.set(page.file + '\0' + key, page.boundary)
    page.active.delete(key)
  }
  function disconnect(page) {
    for (const key of page.active.keys()) stop(page, key)
  }
  function begin(file, html, elements) {
    const active = new Map()
    for (const element of elements) {
      const design = describe(element)
      if (!design) { history.limited = true; break }
      const track = { live: { file, ...element }, ...design }
      tracks.push(track)
      active.set(element.key, track)
    }
    return { file, html, active }
  }
  function match(page, html, elements, commit) {
    const available = new Map(elements.map(el => [el.key, el]))
    for (const [key, track] of page.active) {
      const element = available.get(key)
      // A positional key can't disambiguate a reorder of repeated siblings.
      // Only follow those elements across CSS changes with identical markup.
      if (!element || element.label !== track.live.label || (key.includes('[') && html !== page.html)) {
        stop(page, key)
        skip(!element ? 'gaps' : element.label !== track.live.label ? 'changed' : 'ambiguous')
        continue
      }
      const design = describe(element)
      if (!design) { history.limited = true; return false }
      const candidate = { file: page.file, ...element, ...commit }
      if (design.signature === track.signature) {
        // A markup or handler edit should not take credit for a style.
        if (track.last) Object.assign(track.last, candidate)
        skip('duplicate')
      } else {
        remaining -= design.bytes + (track.last ? 0 : track.bytes)
        if (remaining < 0) { history.limited = true; return false }
        track.signature = design.signature
        track.last = candidate
        candidates.push(candidate)
      }
    }
    page.boundary = commit.hash
    return true
  }
  return { begin, match, disconnect, gaps, candidates, working: () => tracks.filter(t => t.last).map(t => t.live) }
}

export async function scanSite(root, signal = AbortSignal.timeout(15000), withAttribution = false) {
  signal.throwIfAborted()
  const repo = await detectRepository(root, { signal })
  if (repo.status !== 'ready') throw Error('No local Git history.')
  const run = (args, options) => git(root, args, { ...options, signal })
  const { head, branch, shallow } = repo
  const history = await ancestry(run, head)
  const exclusions = {}
  const skip = reason => { exclusions[reason] = (exclusions[reason] ?? 0) + 1 }
  const tree = await headTree(run, head, skip)
  const copy = workingCopy(root, history)
  const { begin, match, disconnect, gaps, candidates, working } = matcher(history, skip)
  const uses = new Map()
  const sheets = new Map()
  // The entry point wins a slot even when many subpages sort before it.
  const pages = new Set(tree.has('index.html') ? ['index.html'] : [])
  for (const file of tree.keys()) {
    if (!pageName.test(file) || pages.has(file)) continue
    if (pages.size >= 128 || file.split('/').length > 13) { history.limited = true; continue }
    pages.add(file)
  }
  for (const file of pages) {
    await setImmediate(undefined, { signal })
    const dependencies = new Set([file])
    let unreadable = false
    let html
    try { html = copy.read(file) } catch { /* Report unreadable below. */ }
    if (html == null) { skip('unreadable'); continue }
    const { elements, issues } = pageStyles(html, file, path => {
      if (!tree.has(path)) { unreadable = true; return }
      dependencies.add(path)
      if (!sheets.has(path)) {
        const css = copy.read(path)
        if (css == null) { unreadable = true; return }
        sheets.set(path, parseStyles(css, { file: path, kind: 'linked' }))
      }
      return sheets.get(path)
    })
    if (issues.length) { skip(unreadable ? 'unreadable' : 'invalid'); continue }
    if (!elements.length) { skip('unsupported'); continue }
    const page = begin(file, html, elements)
    page.dependencies = dependencies
    for (const path of dependencies) {
      if (!uses.has(path)) uses.set(path, [])
      uses.get(path).push(page)
    }
  }

  const steps = await changes(run, history, new Set(uses.keys()), skip)
  const rows = [...steps.values()].flat()
  // Untouched files provide context for a changed dependency but don't count
  // as new revisions at the oldest commit in a bounded first-parent walk.
  const context = [...uses.keys()].map(file => ({ blob: tree.get(file) }))
  const blobs = await readBlobs(run, [...context, ...rows], history)
  const recent = []
  const files = new Set()
  let skipped = 0
  let revisions = 0
  walk: for (const [commit, updates] of steps) {
    const affected = new Set()
    const changed = new Map()
    let count = 0
    for (const { file, blob, reused } of updates) {
      if (tree.get(file) !== blob) throw Error('Git tree changed.')
      changed.set(file, reused)
      for (const page of uses.get(file)) if (page.active.size) affected.add(page)
      if (!blobs.has(blob)) { skipped++; continue }
      files.add(file)
      revisions++
      count++
    }
    if (count && recent.length < 5) recent.push({ ...commit, files: count })
    const parsed = new Map()
    for (const page of affected) {
      await setImmediate(undefined, { signal })
      const html = blobs.get(tree.get(page.file))
      let missing = html == null
      let relevant = changed.has(page.file)
      let reused = changed.get(page.file)
      const { elements, issues } = pageStyles(html, page.file, path => {
        if (changed.has(path)) relevant = true
        if (changed.get(path)) reused = true
        const css = page.dependencies.has(path) ? blobs.get(tree.get(path)) : undefined
        if (css == null) { missing = true; return }
        if (!parsed.has(path)) parsed.set(path, parseStyles(css, { file: path, kind: 'linked' }))
        return parsed.get(path)
      })
      if (issues.length) {
        disconnect(page)
        skip(missing ? 'gaps' : 'invalid')
      } else if (relevant) {
        if (!match(page, html, elements, commit)) break walk
        if (reused) disconnect(page)
      }
    }
    for (const { file, before } of updates) {
      tree.set(file, before)
      // Stylesheet changes before this page existed are irrelevant.
      if (!before && pageName.test(file)) for (const page of uses.get(file)) page.active.clear()
    }
  }

  const hashes = [...history.commits.keys()]
  const rank = new Map(hashes.map((hash, i) => [hash, i]))
  candidates.sort((a, b) => rank.get(b.hash) - rank.get(a.hash) || compare(a.file, b.file) || compare(a.key, b.key))
  const current = working()
  const summary = {
    status: 'ready', head, branch, shallow, commits: hashes.length, skipped, limited: history.limited,
    revisions, files: files.size, recent, designs: candidates.length, components: current.length, exclusions,
  }
  const result = { summary, ancestry: hashes, candidates, working: current, gaps, fingerprint: copy.fingerprint(), check: copy.check }
  if (withAttribution) result.commits = await attribution(root, candidates, signal)
  await checkCheckout(root, repo, signal)
  signal.throwIfAborted()
  result.check()
  return result
}
