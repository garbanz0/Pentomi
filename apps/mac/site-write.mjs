// Only the preview child uses this writer. Every operation works on a
// validated public source relative to its fixed website working directory.
import { isUtf8 } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import {
  accessSync, closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync,
  realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { findSource, maxSource, readText, root, stamp } from './site-files.mjs'

const changed = 'The source changed. Reload the website and review the latest styles.'
const staleUndo = 'The file changed since restore. Undo would overwrite newer edits.'
const unavailable = 'Could not verify the latest restore. Check the source file and the local library.'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

function current(file, expected) {
  const target = findSource(file)
  if (!target || (expected && stamp(target.info) !== expected)) throw Error(changed)
  let text
  try { text = readText(target) } catch { throw Error(changed) }
  return { text, info: target.info }
}

// Store the inverse byte range only. Neither the rest of a stylesheet nor
// unrelated page text, scripts or handlers belong in the undo journal.
function inverse(before, after) {
  let start = 0
  let end = after.length
  let oldEnd = before.length
  while (start < oldEnd && before[start] === after[start]) start++
  while (end > start && oldEnd > start && before[oldEnd - 1] === after[end - 1]) {
    end--
    oldEnd--
  }
  return { start, end, original: before.subarray(start, oldEnd) }
}

function reconstruct(row, live) {
  const bytes = Buffer.from(live)
  if (digest(bytes) !== row.after_hash) throw Error(staleUndo)
  if (row.start < 0 || row.end < row.start || row.end > bytes.length) throw Error(unavailable)
  const before = Buffer.concat([bytes.subarray(0, row.start), row.original, bytes.subarray(row.end)])
  if (!isUtf8(before) || digest(before) !== row.before_hash) throw Error(unavailable)
  // Verify the actual edit agrees with both sides of the declaration diff
  // shown by the desktop, even if the local recovery data is damaged.
  const { file, from, to } = JSON.parse(row.detail).option
  const oldValue = Buffer.from(from)
  const newValue = Buffer.from(to)
  const offset = row.start - inverse(oldValue, newValue).start
  if (file !== row.file || offset < 0 || !bytes.subarray(offset, offset + newValue.length).equals(newValue) ||
      !before.subarray(offset, offset + oldValue.length).equals(oldValue) ||
      !before.subarray(offset + oldValue.length).equals(bytes.subarray(offset + newValue.length))) throw Error(unavailable)
  return before.toString()
}

function writable(file, info) {
  if (!(info.mode & 0o222n) || (info.mode & 0o7000n) || info.uid !== BigInt(process.getuid())) return false
  try { accessSync(file, constants.W_OK); return true } catch { return false }
}

const stageName = (file, token) => join(dirname(file), '.pentomi-' + token + '.tmp')
const stat = file => lstatSync(file, { bigint: true, throwIfNoEntry: false })

// A killed process may have left its hidden staging file behind. Only remove
// a complete, matching image at this operation's exact random path.
function cleanStage(row) {
  if (!/^[a-f0-9]{32}$/.test(row.pending) || !findSource(row.file)) return
  const file = stageName(row.file, row.pending)
  try {
    const info = stat(file)
    if (!info?.isFile() || info.nlink !== 1n) return
    const hash = digest(readText({ file, info }))
    if ((hash === row.before_hash || hash === row.after_hash) && stamp(stat(file)) === stamp(info)) unlinkSync(file)
  } catch { /* Leave unknown files alone. */ }
}

function replace({ file, before, after, expected, token }, check, published) {
  const { info, text } = current(file, expected)
  if (text !== before) throw Error(changed)
  if (!writable(file, info)) throw Error('The source file is read-only or belongs to another user.')
  const staged = stageName(file, token)
  let fd, dir
  try {
    dir = openSync(dirname(file), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    fd = openSync(staged, 'wx', 0o600)
    writeFileSync(fd, after)
    fchmodSync(fd, Number(info.mode & 0o777n))
    fsyncSync(fd)
    const stagedInfo = fstatSync(fd, { bigint: true })
    check()
    if (readText({ file: staged, info: stagedInfo }) !== after ||
        current(file, expected).text !== before || stamp(stat(staged)) !== stamp(stagedInfo)) throw Error(changed)
    renameSync(staged, file)
    published()
    fsyncSync(dir)
    if (current(file).text !== after) throw Error(changed)
  } finally {
    if (dir !== undefined) closeSync(dir)
    if (fd !== undefined) {
      try {
        const info = stat(staged)
        const own = fstatSync(fd, { bigint: true })
        if (info?.dev === own.dev && info.ino === own.ino && realpathSync(staged) === join(root, staged)) unlinkSync(staged)
      } finally { closeSync(fd) }
    }
  }
}

export function createWriter(db, checkFile) {
  db.exec(`CREATE TABLE IF NOT EXISTS site_undo (
    id INTEGER PRIMARY KEY AUTOINCREMENT, file TEXT NOT NULL, detail TEXT NOT NULL,
    before_hash TEXT NOT NULL, after_hash TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL,
    original BLOB NOT NULL, pending TEXT
  ) STRICT`)
  const top = db.prepare('SELECT * FROM site_undo ORDER BY id DESC LIMIT 1')
  function transaction(action) {
    checkFile()
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      db.exec('COMMIT')
      return result
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
  }

  function finish(id, keep) {
    if (!keep) db.prepare('DELETE FROM site_undo WHERE id=?').run(id)
    else {
      db.prepare('UPDATE site_undo SET pending=NULL WHERE id=?').run(id)
      db.exec('DELETE FROM site_undo WHERE id NOT IN (SELECT id FROM site_undo ORDER BY id DESC LIMIT 10)')
    }
  }

  // A crash can leave a durable intent on either side of the rename. Settle
  // metadata from the actual file. Never replay a write during recovery.
  function recover() {
    const row = top.get()
    if (!row?.pending) return row
    cleanStage(row)
    let hash
    try { hash = digest(current(row.file).text) } catch { /* Source unavailable. */ }
    finish(row.id, hash !== row.before_hash)
    return top.get()
  }

  // The first commit durably saves the inverse. The second transaction holds
  // SQLite's writer lock from token verification through publication. A second
  // process settling the intent between transactions invalidates this token.
  function publish(edit, undo, check) {
    let written = false
    let failure
    try {
      transaction(() => {
        const row = top.get()
        if (row?.pending !== edit.token) throw Error('The latest restore changed. Review it again.')
        try {
          replace(edit, () => { check(); checkFile() }, () => { written = true })
        } catch (error) {
          if (written) throw error
          failure = error
        }
        finish(row.id, written !== undo)
      })
    } catch (error) {
      if (written) throw Error('The file was replaced but could not be verified. Check the source and restart the preview.')
      throw error
    }
    if (failure) {
      if (failure.code) throw Error('Could not write the source file. Check folder permissions and free space.')
      throw failure
    }
  }

  return {
    latest() {
      checkFile()
      let row = top.get()
      if (row?.pending) row = transaction(recover)
      if (!row) return null
      const { id, file, detail } = row
      let available = false
      try {
        const { info, text } = current(file)
        reconstruct(row, text)
        available = writable(file, info)
      } catch { /* Keep the entry visible but never offer a stale undo. */ }
      return { id, file, detail: JSON.parse(detail), available }
    },
    apply({ file, before, after, stamp: expected, detail }, check) {
      if (!expected || !after || !after.isWellFormed() || before === after ||
          Buffer.byteLength(after) > maxSource || current(file, expected).text !== before) throw Error(changed)
      const token = randomBytes(16).toString('hex')
      const { start, end, original } = inverse(Buffer.from(before), Buffer.from(after))
      transaction(() => {
        recover()
        db.prepare(`INSERT INTO site_undo (file,detail,before_hash,after_hash,start,end,original,pending)
          VALUES (?,?,?,?,?,?,?,?)`).run(file, JSON.stringify(detail), digest(before), digest(after), start, end, original, token)
      })
      publish({ file, before, after, expected, token }, false, check)
    },
    undo(id, check) {
      const token = randomBytes(16).toString('hex')
      const edit = transaction(() => {
        const row = recover()
        if (!row || row.id !== id) throw Error('This restore is no longer the latest. Review undo again.')
        const { info, text } = current(row.file)
        const after = reconstruct(row, text)
        db.prepare('UPDATE site_undo SET pending=? WHERE id=?').run(token, id)
        return { file: row.file, before: text, after, expected: stamp(info), token }
      })
      publish(edit, true, check)
    },
  }
}
