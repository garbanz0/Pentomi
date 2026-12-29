// The website can propose an earlier version of an element on its own page.
// Only the desktop pipe receives the token and can approve one exact edit.
import { randomUUID } from 'node:crypto'
import { parseStyles } from './site-css.mjs'
import { pageStyles } from './site-designs.mjs'
import { planEdits } from './site-edit.mjs'
import { findSource, locate, maxSource, readText, root, stamp } from './site-files.mjs'
import { discover } from './site-recorder.mjs'
import { projectType } from './project-type.mjs'

const stale = 'The website changed. Reload the page and review the latest styles.'
const expired = 'This review has expired. Request a new review.'

function revision(file) {
  try { return stamp(locate('/' + file.split('/').map(encodeURIComponent).join('/'))?.info) }
  catch { return '' }
}

// Include changes to scripts (even imported modules), other pages using a
// shared sheet, file replacements with identical bytes and newly added pages.
function inventory() {
  const files = new Set()
  const { files: pages, warning } = discover(files)
  const stamps = new Map()
  for (const file of files) stamps.set(file, revision(file))
  return { pages, stamps, warning }
}

function snapshot() {
  const { pages, stamps, warning } = inventory()
  const cache = new Map()
  let bytes = 0n
  function read(file) {
    if (!cache.has(file)) {
      const target = findSource(file)
      if (!target || stamp(target.info) !== stamps.get(file)) throw Error(stale)
      bytes += target.info.size
      if (cache.size >= 512 || bytes > 16n * maxSource) throw Error('Website exceeds the review limit.')
      cache.set(file, readText(target))
    }
    return cache.get(file)
  }
  function check() {
    const next = inventory()
    if (warning !== next.warning || stamps.size !== next.stamps.size || projectType(root) !== 'vanilla') throw Error(stale)
    for (const [file, id] of stamps) if (next.stamps.get(file) !== id) throw Error(stale)
  }
  return { pages, stamps, read, check, incomplete: !!warning }
}

// Counts from saved markup are independent of the estimates sent by the
// browser. Use the actual source position so a sheet linked with different
// media attributes on two pages still counts as one shared edit.
function addScope(snapshot, page, options, point) {
  const css = new Map()
  const protectedPaths = new Set()
  function load(file) {
    if (!css.has(file)) css.set(file, parseStyles(snapshot.read(file), { file, kind: 'linked' }))
    return css.get(file)
  }
  let incomplete = snapshot.incomplete
  let label
  let total = 0
  const linked = options.some(option => option.kind === 'linked')
  const files = new Set([page, ...(linked ? snapshot.pages : [])])
  for (const file of files) {
    try {
      const result = pageStyles(snapshot.read(file), file, load, undefined, protectedPaths)
      if (result.issues.length) { incomplete = true; continue }
      if (file === page && point) {
        label = result.elements.find(el => el.line === point.line && el.column === point.column)?.label
      }
      total += result.elements.reduce((n, el) => n + el.rules.length, 0)
      if (total > 100_000) { incomplete = true; break }
      for (const option of options) {
        const count = result.elements.filter(el => el.rules.some(r => r.file === option.file &&
          r.kind === option.kind && r.line === option.ruleLine && r.column === option.ruleColumn)).length
        if (count) option.pages.push({ file, count })
      }
    } catch { incomplete = true }
  }
  for (const option of options) option.incomplete = incomplete
  return { label, protectedPaths }
}

function describe({ file, line, column, kind, selector, conditions, property, from, to, ruleLine, ruleColumn }) {
  return { file, line, column, kind, selector, conditions, property, from, to, ruleLine, ruleColumn }
}

function scopeFor(edit, counts) {
  return { ...describe(edit), matches: counts?.matches ?? null, visible: counts?.visible ?? null, pages: [] }
}

export function createReviews(recorder, notify) {
  const { writer } = recorder
  let pending
  let undo
  let undoStamp
  function publish() {
    try { undo = writer.latest() }
    catch { undo = null }
    undoStamp = undo && revision(undo.file)
    notify({ siteReview: pending?.review ?? null, siteUndo: undo })
  }
  publish()
  const timer = setInterval(() => {
    if (pending && Date.now() >= pending.expires) {
      pending = undefined
      publish()
    } else if (undo && undoStamp !== revision(undo.file)) publish()
  }, 1000)

  function begin(review, apply) {
    pending = { review: { ...review, token: randomUUID() }, apply, expires: Date.now() + 5 * 60_000 }
    publish()
  }

  function propose(page, { line, column, version, scope }, isCurrent) {
    if (pending) return 423
    const point = line + ':' + column
    const history = recorder.timeline(page, point)
    const live = history?.versions.at(-1)
    const earlier = history?.versions.find(item => item.id === version)
    if (!earlier || live === earlier) return 422
    const source = snapshot()
    const counts = new Map(scope.map(entry => [live.rules[entry.index]?.key, entry]))
    const changes = planEdits({ file: page, line, column, live, earlier, read: source.read })
      .filter(edit => counts.has(edit.ruleKey))
    if (!changes.length) return 422
    const choices = changes.map(edit => ({ edit, option: scopeFor(edit, counts.get(edit.ruleKey)) }))
    const { label, protectedPaths } = addScope(source, page, choices.map(c => c.option), { line, column })
    // A page with a different media attribute can still pin these same
    // stylesheet bytes. Never silently invalidate that integrity check.
    const eligible = choices.filter(({ edit }) => !protectedPaths.has(edit.file))
    if (!eligible.length) return 422
    function check() {
      source.check()
      if (!isCurrent()) throw Error(stale)
    }
    check()
    if (!label) return 409
    const detail = { page, label, saved: earlier.saved }
    begin({ ...detail, git: earlier.git, action: 'restore', options: eligible.map(c => c.option) }, index => {
      const { edit } = eligible[index]
      check()
      writer.apply({
        file: edit.file, before: edit.before, after: edit.after, stamp: source.stamps.get(edit.file),
        detail: { ...detail, option: describe(edit) },
      }, check)
    })
    return 202
  }

  function reviewUndo(id) {
    if (pending) throw Error('Finish the open review before undoing a restore.')
    const source = snapshot()
    const latest = writer.latest()
    if (!latest || latest.id !== id || !latest.available) throw Error('The latest restore changed. Check the file before undoing.')
    const { page, label, saved, option } = latest.detail
    if (option.file !== latest.file || !source.stamps.get(latest.file)) throw Error(stale)
    const options = [scopeFor({ ...option, from: option.to, to: option.from })]
    const { protectedPaths } = addScope(source, page, options)
    source.check()
    if (protectedPaths.has(latest.file)) {
      throw Error('Undo would change a stylesheet protected by an integrity check. Check the links to this file.')
    }
    begin({ action: 'undo', page, label, saved, options }, () => {
      source.check()
      writer.undo(id, source.check)
    })
  }

  function command(action, value) {
    try {
      if (action === 'site-undo-review') return reviewUndo(value?.id)
      const ticket = pending
      if (!ticket || ticket.review.token !== value?.token) throw Error(expired)
      if (action === 'site-cancel') { pending = undefined; return }
      if (action !== 'site-confirm') throw Error(expired)
      const { index, shared } = value
      const option = Number.isInteger(index) && ticket.review.options[index]
      if (!option) throw Error('Choose one declaration.')
      if (option.kind !== 'inline' && shared !== true) throw Error('Confirm the change to all matches of this shared rule.')
      // Consume before any disk operation. A stale or failed confirmation
      // must never be replayed, even if an editor later reverts its save.
      pending = undefined
      if (Date.now() >= ticket.expires) throw Error(expired)
      try { ticket.apply(index) }
      finally { recorder.refresh() }
    } finally { publish() }
  }

  return { propose, command, close: () => clearInterval(timer) }
}
