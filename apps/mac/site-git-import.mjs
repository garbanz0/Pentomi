import { createHash } from 'node:crypto'
import { detectRepository } from './git.mjs'
import { projectType } from './project-type.mjs'
import { openSiteHistory, readSiteHistory, siteOrder } from './site-history.mjs'
import { scanSite } from './site-git-scan.mjs'

const identity = row => row.file + '\0' + row.key
const status = db => {
  const state = db.prepare('SELECT head,branch FROM git_state').get()
  if (!state) return null
  const counts = db.prepare(`SELECT count(before_id) AS imported,
    count(*)-count(before_id) AS linked FROM git_links`).get()
  return { ...state, ...counts }
}

export function gitStatus(base, id) {
  return readSiteHistory(base, id, null, (db, version) => version ? status(db) : null)
}

// A refresh only extends each element's existing first-parent timeline.
// Recheck both lineage and the previous cutoffs inside the write lock.
function snapshot(db, version) {
  const state = version ? status(db) : null
  const cutoffs = new Map()
  if (state) {
    const rows = db.prepare(`SELECT e.file,e.key,g.hash,g.version FROM git_links g
      JOIN versions v ON v.id=g.version JOIN elements e ON e.id=v.element
      ORDER BY g.position`)
    for (const row of rows.iterate()) cutoffs.set(identity(row), row)
  }
  return { state, cutoffs }
}

function pending(plan, { state, cutoffs }, db) {
  const ranks = new Map(plan.ancestry.map((hash, index) => [hash, index]))
  if (state && (state.branch !== plan.summary.branch || !ranks.has(state.head))) return {}
  const steps = []
  const checked = new Set()
  let previousRules
  for (const item of plan.candidates) {
    const last = cutoffs.get(identity(item))
    if (last) {
      const boundary = plan.gaps.get(identity(item))
      if (boundary && (ranks.get(last.hash) ?? Infinity) > ranks.get(boundary)) return { gap: true }
      const rank = ranks.get(item.hash)
      if (rank >= (ranks.get(last.hash) ?? Infinity)) continue
      // A shallow boundary can make the start of the last run appear
      // newer. Suppress only that first repeat, never a later reversion.
      if (!checked.has(last)) {
        checked.add(last)
        if (rank >= ranks.get(state.head)) {
          previousRules ??= db.prepare(`SELECT data FROM matches m JOIN rules r ON m.rule=r.id
            WHERE version=? ORDER BY position`)
          const before = previousRules.all(last.version)
          if (before.length === item.rules.length && item.rules.every((rule, i) => {
            const old = JSON.parse(before[i].data)
            return old.key === rule.key && JSON.stringify(old.declarations) === JSON.stringify(rule.declarations)
          })) continue
        }
      }
    }
    steps.push(item)
  }
  return { steps }
}

// Keep a small receipt in memory. The desktop only supplies a project and
// the reviewed HEAD. Neither candidate values nor file paths come from IPC.
function inspect(plan, db, version) {
  const previous = snapshot(db, version)
  const { steps, gap } = pending(plan, previous, db)
  const digest = createHash('sha256')
  const add = value => digest.update(JSON.stringify(value)).update('\n')
  add([plan.fingerprint, plan.ancestry, plan.summary, previous.state, gap])
  for (const entry of previous.cutoffs.values()) add(entry)
  const names = new Map()
  let earliest = Infinity, latest = -Infinity, bytes = 0
  let budget = 96 * 1024 * 1024
  const needed = new Set(steps?.map(identity))
  const charge = row => {
    const text = JSON.stringify(row)
    const size = Buffer.byteLength(text)
    budget -= size
    if (budget < 0) throw Error('Import too large.')
    digest.update(text).update('\n')
    return size
  }
  for (const row of plan.working) {
    const size = charge(row)
    if (needed.has(identity(row))) bytes += size
    names.set(identity(row), { name: row.label, designs: 0 })
  }
  for (const row of plan.candidates) {
    charge(row)
    names.get(identity(row)).designs++
    earliest = Math.min(earliest, row.date)
    latest = Math.max(latest, row.date)
  }
  if (steps?.length) {
    for (const row of steps) bytes += Buffer.byteLength(JSON.stringify(row)) + 192
    bytes = Math.ceil(bytes / 4096) * 4096 + (version ? 0 : 65536)
  }
  const scope = {
    compatible: !!steps, gap, pending: steps?.length ?? 0, bytes,
    earliest: Number.isFinite(earliest) ? earliest : null, latest: Number.isFinite(latest) ? latest : null,
    components: [...names.values()].slice(0, 50), omitted: Math.max(0, names.size - 50),
  }
  return { digest: digest.digest('hex'), scope, steps }
}

function review(base, id, plan) {
  return readSiteHistory(base, id, null, (db, version) => inspect(plan, db, version)) ?? inspect(plan)
}

export async function reviewGit(project, signal, base) {
  if (projectType(project.root) !== 'vanilla') throw Error('Project changed.')
  const plan = await scanSite(project.root, signal)
  const { digest, scope } = review(base, project.id, plan)
  signal.throwIfAborted()
  const { head } = plan.summary
  return { summary: { ...plan.summary, scope }, review: { id: project.id, head, digest } }
}

// Match newest to oldest. Reserve the newest live row for the working
// design. Unmatched commits go just before the next available live row.
function align(rows, steps) {
  const live = []
  let start = 0
  for (const row of rows) {
    if (row.before_id === null) live.push(row)
    if (row.hash) start = live.length
  }
  let end = live.length - 1
  if (start > end) throw Error('Missing working design.')
  const positions = new Map()
  for (let i = start; i < end; i++) {
    const key = live[i].signature
    if (!positions.has(key)) positions.set(key, [])
    positions.get(key).push(i)
  }
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]
    const matches = positions.get(JSON.stringify(step.order))
    while (matches?.length) {
      const index = matches.pop()
      if (index >= end) continue
      end = step.link = index
      break
    }
  }
  for (const step of steps) {
    if (step.link == null) step.before = live[start].id
    else {
      start = step.link + 1
      step.id = live[step.link].id
    }
  }
}

function append(db, write, plan, pendingSteps) {
  const groups = new Map()
  const ruleId = write.batch()
  for (const step of pendingSteps) {
    const key = identity(step)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push({ ...step, order: step.rules.map(ruleId) })
  }
  const working = plan.working.filter(item => groups.has(identity(item)))
  write.record(working.map(item => ({ file: item.file, elements: [item] })))
  const commits = new Map(plan.commits.map(commit => [commit.hash, commit]))
  const remember = db.prepare('INSERT OR IGNORE INTO git_commits VALUES (?,?,?,?)')
  const add = db.prepare('INSERT INTO git_links (version,hash,before_id,position) VALUES (?,?,?,?)')
  const find = db.prepare('SELECT id FROM elements WHERE file=? AND key=?')
  const timeline = db.prepare(`SELECT v.id, g.hash, g.before_id,
    (SELECT json_group_array(rule ORDER BY position) FROM matches WHERE version=v.id) AS signature
    FROM versions v LEFT JOIN git_links g ON g.version=v.id WHERE v.element=? ORDER BY ${siteOrder()}`)
  let index = db.prepare('SELECT coalesce(max(position),0) AS last FROM git_links').get().last
  for (const item of working) {
    const steps = groups.get(identity(item))
    const { id } = find.get(item.file, item.key)
    align(timeline.iterate(id), steps)
    for (const step of steps) {
      const { hash, date, author, subject } = commits.get(step.hash)
      remember.run(hash, date, author, subject)
      const version = step.id ?? write.insert(id, date, step.rules, step.order)
      add.run(version, hash, step.before ?? null, ++index)
    }
  }
  db.prepare('INSERT OR REPLACE INTO git_state VALUES (1,?,?)').run(plan.summary.head, plan.summary.branch)
  return status(db)
}

function remove(db, head) {
  if (status(db)?.head !== head) throw Error('Import changed.')
  // Keep live saves (including a restore made from Git), their exact IDs
  // and the independent undo journal. Never reuse a removed version ID.
  db.exec(`CREATE TEMP TABLE removed AS SELECT version FROM git_links WHERE before_id IS NOT NULL;
    INSERT INTO version_floor SELECT max(id) FROM versions;
    DELETE FROM version_floor WHERE rowid<>(SELECT rowid FROM version_floor ORDER BY reserved DESC LIMIT 1);
    DELETE FROM git_links;
    DELETE FROM git_commits;
    DELETE FROM git_state;
    DELETE FROM matches WHERE version IN (SELECT version FROM removed);
    DELETE FROM versions WHERE id IN (SELECT version FROM removed);
    DELETE FROM rules WHERE id NOT IN (SELECT rule FROM matches);`)
  return null
}

export async function updateGit(base, project, action, value, ticket, signal, beforeWrite) {
  const head = value?.head
  if (!head || typeof head !== 'string' || Object.keys(value).length !== 1) throw Error('Missing Git review.')
  const { id, root } = project
  let plan
  if (action === 'git-remove') {
    if (gitStatus(base, id)?.head !== head) throw Error('Import changed.')
  } else {
    if (action !== 'git-import' || ticket?.id !== id || ticket.head !== head) throw Error('Scan first.')
    plan = await scanSite(root, signal, true)
    const current = review(base, id, plan)
    if (!plan.candidates.length || current.digest !== ticket.digest) throw Error('Scan changed.')
    if (current.scope.gap) throw Error('Git element changed.')
    if (!current.scope.compatible) throw Error('Git lineage changed.')
    const repo = await detectRepository(root, { signal })
    if (repo.head !== head || repo.branch !== plan.summary.branch || repo.shallow !== plan.summary.shallow ||
        projectType(root) !== 'vanilla') throw Error('Checkout changed.')
    plan.check()
  }
  signal.throwIfAborted()
  beforeWrite?.()
  const history = openSiteHistory(base, id)
  try {
    return history.transaction((db, write) => {
      if (db.prepare('SELECT 1 FROM site_undo WHERE pending IS NOT NULL').get()) throw Error('Pending recovery.')
      if (!plan) return remove(db, head)
      const { digest, steps } = inspect(plan, db, 1)
      if (ticket.digest !== digest || !steps) throw Error('Import changed.')
      const next = append(db, write, plan, steps)
      plan.check()
      return next
    })
  } finally { history.close() }
}
