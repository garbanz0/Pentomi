// The preview child owns the writer. Never accept source, file paths or
// requests to record versions from a page script or a browser endpoint.
import { lstatSync, opendirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { projectId } from './library.mjs'
import { findSource, maxSource, publicName, readText, root, stamp } from './site-files.mjs'
import { openSiteHistory } from './site-history.mjs'
import { pageStyles, staticSelector } from './site-designs.mjs'
import { parseStyles, splitSelectors } from './site-css.mjs'

const partial = 'Some pages could not be recorded. Check for missing stylesheets, invalid markup or unsupported CSS. Earlier versions are kept.'
const limited = 'Only part of this folder fits the recording limits. Choose a smaller public site folder.'
const unavailable = 'Style recording paused. Check the local library and available disk space.'

// Walk only public folders. Always include the entry page, even while the
// editor is replacing it. Only linked stylesheets are read.
export function discover(sources) {
  const files = new Set(['index.html'])
  const pending = ['.']
  let warning = ''
  let visited = 0
  for (const folder of pending) {
    let dir
    try {
      if (!lstatSync(folder).isDirectory() || realpathSync(folder) !== join(root, folder)) throw Error()
      dir = opendirSync(folder)
      for (let entry; (entry = dir.readSync());) {
        if (++visited > 8192) return { files, warning: limited }
        if (!publicName(entry.name)) continue
        const file = join(folder, entry.name)
        if (entry.isDirectory()) {
          if (pending.length < 512 && file.split('/').length <= 12) pending.push(file)
          else warning = limited
        } else if (entry.isFile()) {
          if (sources && /\.(?:html?|css|m?js)$/i.test(file)) sources.add(file)
          if (/\.html?$/i.test(file)) {
            if (files.size < 128 || files.has(file)) files.add(file)
            else warning = limited
          }
        }
      }
    } catch { warning ||= partial }
    finally { dir?.closeSync() }
  }
  return { files, warning }
}

export function startRecorder(base, notify) {
  const history = openSiteHistory(base, projectId(root))
  // Cache only identities and timestamps between scans. mtime alone misses
  // atomic replaces and saves that restore an earlier modification time.
  let previous = new Map()
  let discovery
  let lastWarning = ''
  function warn(message) {
    if (lastWarning === message) return
    lastWarning = message
    notify(message)
  }

  function scan(rediscover) {
    if (rediscover) discovery = discover()
    const next = new Map()
    const changes = []
    const targets = new Map()
    const styles = new Map()
    let warning = discovery.warning
    let bytes = 0n
    let matches = 0
    const overBudget = count => bytes > 16n * maxSource || targets.size > 512 || matches + count > 100_000
    function get(file) {
      if (!targets.has(file)) {
        const target = findSource(file)
        if (target && target.info.size <= maxSource) bytes += target.info.size
        targets.set(file, target)
      }
      return targets.get(file)
    }
    for (const file of discovery.files) {
      const before = previous.get(file)
      if (before && !(rediscover && before.limited) &&
          [...before.dependencies].every(([path, old]) => old === stamp(get(path)?.info))) {
        // Unchanged pages consume the same budget as on a cold start.
        if (overBudget(before.matches)) {
          warning = limited
          next.set(file, { ...before, limited: true })
          continue
        }
        matches += before.matches
        next.set(file, before)
        if (before.limited) warning = limited
        else if (before.invalid) warning ||= partial
        continue
      }

      const dependencies = new Map()
      let skipped = false
      function source(path, type) {
        const target = get(path)
        dependencies.set(path, stamp(target?.info))
        if (overBudget(0)) {
          skipped = true
          throw Error('Source limit')
        }
        if (target?.type !== type) throw Error('Missing source')
        return target
      }
      function loadCss(path) {
        if (dependencies.size > 32 && !dependencies.has(path)) throw Error('Too many sheets')
        const target = source(path, 'text/css')
        if (!styles.has(path)) styles.set(path, parseStyles(readText(target), { file: path, kind: 'linked' }))
        return styles.get(path)
      }
      try {
        const html = readText(source(file, 'text/html'))
        const { elements, issues } = pageStyles(html, file, loadCss)
        if (issues.length) throw Error('Partial snapshot')
        const count = elements.reduce((sum, el) => sum + el.rules.length, 0)
        if (overBudget(count)) {
          skipped = true
          throw Error('Match limit')
        }
        matches += count
        const locations = new Map()
        if (elements.length) changes.push({ file, elements, locations })
        next.set(file, { dependencies, matches: count, locations })
      } catch {
        // Retain last good versions. Retry on change, including a missing
        // linked file being restored without another save of the HTML.
        next.set(file, { dependencies, invalid: true, limited: skipped, matches: 0 })
        if (skipped) warning = limited
        else warning ||= partial
      }
    }
    // One transaction per scan, including every page sharing a stylesheet.
    // Never commit a mixture of two file revisions from a concurrent save.
    if (changes.length) {
      for (const [file, target] of targets) {
        if (stamp(findSource(file)?.info) !== stamp(target?.info)) return
      }
      history.record(changes)
    }
    previous = next
    warn(warning)
  }

  const update = rediscover => {
    try { scan(rediscover) }
    catch { warn(unavailable) }
  }
  update(true)
  // Poll known dependencies by identity. On macOS, watching the file itself
  // can miss atomic renames and a recursive watcher can delay shutdown.
  // Assign no versions to transient invalid writes or deleted pages.
  let ticks = 0
  const timer = setInterval(() => update(++ticks % 10 === 0), 180)
  return {
    writer: history.writer,
    refresh: () => update(true),
    timeline(file, point) {
      // A reload can arrive between an editor save and the next poll. Don't
      // let the old coordinate index name an element in the new document.
      const page = previous.get(file)
      if (!page || [...page.dependencies].some(([path, old]) => old !== stamp(findSource(path)?.info))) return
      const element = !page.limited && page.locations?.get(point)
      if (!element) return { versions: [], truncated: false }
      const result = history.timeline(element)
      result.versions.reverse()
      const selectors = new Map()
      for (const version of result.versions) {
        for (const rule of version.rules) {
          if (rule.kind === 'inline') continue
          if (!selectors.has(rule.selector)) {
            selectors.set(rule.selector, splitSelectors(rule.selector).filter(staticSelector))
          }
          rule.selectors = selectors.get(rule.selector)
        }
      }
      return result
    },
    close() {
      clearInterval(timer)
      update(true)
      history.close()
    },
  }
}
