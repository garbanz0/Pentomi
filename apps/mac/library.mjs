import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { projectType } from './project-type.mjs'

export function projectId(root) {
  return createHash('sha256').update(root).digest('hex')
}

export function settings(base) {
  mkdirSync(base, { recursive: true, mode: 0o700 })
  const path = join(base, 'desktop.json')
  const initial = { projects: [] }
  let data = initial
  if (existsSync(path)) {
    try {
      data = JSON.parse(readFileSync(path, 'utf8'))
      if (!Array.isArray(data.projects) || data.projects.some(p =>
        typeof p.root !== 'string' || p.id !== projectId(p.root) || !p.root.startsWith('/'))) throw Error()
    } catch {
      throw Error('Could not read ' + path + '. Move that file aside and reopen Pentomi. Project history is stored separately.')
    }
  }
  return {
    data,
    update(target, changes) {
      const previous = { ...target }
      Object.assign(target, changes)
      const temp = path + '.' + process.pid
      try {
        writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
        renameSync(temp, path)
      } catch (error) {
        for (const key of Object.keys(changes)) delete target[key]
        Object.assign(target, previous)
        if (error.code !== 'EEXIST') rmSync(temp, { force: true })
        throw error
      }
    },
    // Replace the list in one write so a failure also rolls back the port and
    // timestamp. Projects saved before lastOpened keep their original order.
    remember(project, changes = {}) {
      const recent = { ...project, lastOpened: Date.now() }
      this.update(data, { ...changes, projects: [recent, ...data.projects.filter(p => p.id !== project.id)] })
      return recent
    },
    add(directory, changes) {
      if (!existsSync(directory)) throw Error('Project folder is missing. Add its new location.')
      const root = realpathSync(directory)
      const id = projectId(root)
      const existing = data.projects.find(p => p.id === id)
      if (existing) return this.remember(existing, changes)
      if (!lstatSync(root).isDirectory()) throw Error('Choose the folder containing the project.')
      const kind = projectType(root)
      // Retain the original shape of React recents, including older settings.
      const options = kind === 'vanilla' ? { kind } : { theme: '' }
      return this.remember({ root, id, name: basename(root), ...options }, changes)
    },
  }
}

// A killed writer can leave a hot rollback journal. A read-only connection
// detects it but SQLite needs write access to restore the last commit.
const SQLITE_READONLY_ROLLBACK = 776
export function readLibrary(base, id, empty, read, name = 'history.sqlite3') {
  if (name !== 'history.sqlite3' && name !== 'site-history.sqlite3') throw Error('Unknown project library.')
  const folder = join(base, id)
  const path = join(folder, name)
  const stat = name => lstatSync(name, { throwIfNoEntry: false })
  const directory = stat(folder)
  if (!directory) return empty
  if (!directory.isDirectory()) throw Error('Project history unavailable.')
  const file = stat(path)
  if (!file) return empty
  if (!file.isFile()) throw Error('Project history unavailable.')

  function snapshot(db) {
    try {
      db.exec('PRAGMA busy_timeout=600; PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
      return read(db)
    } finally {
      db.close()
    }
  }
  try {
    return snapshot(new DatabaseSync(path, { readOnly: true, allowExtension: false }))
  } catch (error) {
    if (error.errcode !== SQLITE_READONLY_ROLLBACK) throw error
    // Reject replaced files and links. mode=rw forbids creating a missing
    // database. SQLite handles journal validation, locking and rollback.
    const current = stat(path)
    const journal = stat(path + '-journal')
    if (!stat(folder)?.isDirectory() || !current?.isFile() || current.nlink !== 1 ||
        current.dev !== file.dev || current.ino !== file.ino || !journal?.isFile() || journal.nlink !== 1 ||
        stat(path + '-wal') || stat(path + '-shm')) throw error
    return snapshot(new DatabaseSync(pathToFileURL(path).href + '?mode=rw', { allowExtension: false }))
  }
}

// Keep the background library poll independent of thumbnail sizes.
export function library(base, id, selection) {
  return readLibrary(base, id, [], db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='versions'").get()) return []
    const timeline = db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='version_timeline'").get()
    if (selection) {
      if (timeline) {
        return db.prepare(`SELECT id, class_name AS style, saved_at AS saved, before_id IS NOT NULL AS imported,
            commit_hash AS hash, committed_at AS date, author, subject
          FROM version_timeline WHERE file=? AND component=?
          ORDER BY anchor DESC, (before_id IS NULL) DESC, position DESC, id DESC`)
          .all(selection.file, selection.key)
          .map(({ id, style, saved, imported, hash, date, author, subject }) => ({
            id, style, saved, ...(imported ? { imported: true } : {}),
            ...(hash == null ? {} : { git: { hash, date, author, subject } }),
          }))
      }
      return db.prepare('SELECT id, class_name AS style, saved_at AS saved FROM versions WHERE file=? AND component=? ORDER BY id DESC')
        .all(selection.file, selection.key)
    }
    const revision = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gallery'").get()
      ? db.prepare('SELECT COALESCE(MAX(revision),0) AS revision FROM gallery').get().revision : 0
    // Imported IDs and commit times can both exceed the latest live save.
    // Poll only the links so we don't read every commit's author and subject.
    const latest = timeline ? 'max(id) FILTER (WHERE before_id IS NULL)' : 'max(id)'
    const links = timeline ? 'LEFT JOIN git_links ON version_id=id' : ''
    // Linking an existing save changes its attribution without adding a version.
    const linked = timeline ? ', count(version_id) AS gitLinks' : ''
    return db.prepare(`SELECT counts.*, v.saved_at AS saved FROM (
        SELECT file, component AS key, count(*) AS count, ${latest} AS latest${linked}
        FROM versions ${links} GROUP BY file, component
      ) counts JOIN versions v ON v.id=counts.latest ORDER BY latest DESC`)
      .all().map(row => ({ ...row, revision }))
  })
}
