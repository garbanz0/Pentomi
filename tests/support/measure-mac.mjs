import { execFileSync } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// On macOS ps reports resident KiB and cumulative user + system CPU time.
// Match only the two trees rooted in the processes created for this run.
// No process names, arguments, source, paths or PIDs enter the saved report.
function sample(roots) {
  const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss=,time='], { encoding:'utf8' })
  const processes = new Map()
  for (const row of rows.trim().split('\n')) {
    const [pid, parent, rss, time] = row.trim().split(/\s+/)
    const seconds = time.split(':').reduce((sum, unit) => sum * 60 + Number(unit), 0)
    processes.set(Number(pid), { parent: Number(parent), rss: Number(rss), seconds })
  }
  const snapshot = { time: performance.now(), trees: {} }
  for (const [name, root] of Object.entries(roots)) {
    const tree = new Map()
    if (!processes.has(root)) throw Error(name + ' exited while measuring')
    for (const [pid, entry] of processes) {
      let current = pid
      while (current && current !== root) current = processes.get(current)?.parent
      if (current === root) tree.set(pid, entry)
    }
    snapshot.trees[name] = tree
  }
  return snapshot
}

export const round = n => Math.round(n * 100) / 100
export function distribution(values) {
  const sorted = values.toSorted((a, b) => a - b)
  const pct = n => round(sorted[Math.ceil(n * sorted.length) - 1])
  return { samples: sorted.length, p50: pct(.5), p95: pct(.95), max: pct(1) }
}

export async function measure(roots, run, interval = 500) {
  const samples = [sample(roots)]
  let failure
  const timer = setInterval(() => {
    try { samples.push(sample(roots)) }
    catch (error) { failure = error; clearInterval(timer) }
  }, interval)
  try { await run() } finally { clearInterval(timer) }
  if (failure) throw failure
  samples.push(sample(roots))
  const seconds = (samples.at(-1).time - samples[0].time) / 1000
  const report = { seconds: round(seconds) }
  for (const name of Object.keys(roots)) {
    let cpu = 0
    const rss = samples.map(({ trees }, index) => {
      let total = 0
      for (const [pid, entry] of trees[name]) {
        if (index) cpu += Math.max(0, entry.seconds - (samples[index - 1].trees[name].get(pid)?.seconds ?? 0))
        total += entry.rss
      }
      return total / 1024
    })
    report[name] = { cpuPercent: round(cpu / seconds * 100), rssMiB: distribution(rss) }
  }
  return report
}

export function storage(folder) {
  const db = new DatabaseSync(join(folder, 'history.sqlite3'), { readOnly: true })
  let versions, recoveryBytes, imageBytes
  try {
    db.exec('PRAGMA busy_timeout=1000')
    const first = sql => db.prepare(sql).get().n
    versions = first('SELECT count(*) AS n FROM versions')
    recoveryBytes = first('SELECT coalesce(sum(length(CAST(original AS BLOB))),0) AS n FROM recovery')
    imageBytes = first("SELECT count(*) AS n FROM sqlite_master WHERE name='gallery'")
      ? first('SELECT coalesce(sum(length(image)),0) AS n FROM gallery') : 0
  } finally { db.close() }
  let bytes = 0, allocated = 0
  for (const file of readdirSync(folder, { recursive:true })) {
    const info = statSync(join(folder, file), { throwIfNoEntry:false })
    if (info?.isFile()) { bytes += info.size; allocated += info.blocks * 512 }
  }
  return { versions, bytes, allocated, recoveryBytes, imageBytes }
}
