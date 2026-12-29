import { lstatSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

type Kind = 'live' | 'recreated'
export type GalleryOp =
  | { type: 'list' }
  | { type: 'get'; ids: number[] }
  | { type: 'edit'; id: number; name?: string; pinned?: boolean }
  | { type: 'capture'; id: number; image: string; kind: Kind }
  | { type: 'clear' }

export interface GalleryItem {
  id: number
  name: string
  pinned: boolean
  kind: Kind | null
  image?: string
}

const prefix = 'data:image/webp;base64,'
const maxBytes = 96 * 1024
const projectBudget = 32 * 1024 * 1024

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Invalid visual history request.')
}

// Accept a single, bounded WebP frame from canvas. Both the container and
// the compressed frame declare dimensions. Reject animation, EXIF and XMP.
function webp(url: string) {
  check(typeof url === 'string' && url.startsWith(prefix) && url.length <= prefix.length + maxBytes * 4 / 3)
  const encoded = url.slice(prefix.length)
  const bytes = Buffer.from(encoded, 'base64')
  check(bytes.toString('base64') === encoded && bytes.length >= 26 &&
    bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.readUInt32LE(4) === bytes.length - 8 &&
    bytes.toString('latin1', 8, 12) === 'WEBP')

  let offset = 12
  const tag = () => bytes.toString('latin1', offset, offset + 4)
  function chunk(name: string) {
    check(offset + 8 <= bytes.length && tag() === name)
    const length = bytes.readUInt32LE(offset + 4)
    const start = offset + 8
    offset = start + length + length % 2
    check(offset <= bytes.length && (length % 2 === 0 || bytes[offset - 1] === 0))
    return bytes.subarray(start, start + length)
  }

  let width, height
  if (tag() === 'VP8X') {
    const ext = chunk('VP8X')
    check(ext.length === 10 && (ext.readUInt32LE(0) & ~0x30) === 0)
    width = ext.readUIntLE(4, 3) + 1
    height = ext.readUIntLE(7, 3) + 1
    if (ext[0] & 0x20) {
      const profile = chunk('ICCP')
      check(profile.length >= 128 && profile.readUInt32BE(0) === profile.length && profile.toString('latin1', 36, 40) === 'acsp')
    }
    if (ext[0] & 0x10 && tag() !== 'VP8L') {
      const alpha = chunk('ALPH')
      check(alpha.length > 1 && !(alpha[0] & 0xe2) && ((alpha[0] & 1) || alpha.length === 1 + width * height))
    }
  }
  let w, h
  if (tag() === 'VP8L') {
    const frame = chunk('VP8L')
    check(frame.length > 5 && frame[0] === 0x2f && !(frame[4] & 0xe0))
    const bits = frame.readUInt32LE(1)
    w = (bits & 0x3fff) + 1
    h = ((bits >>> 14) & 0x3fff) + 1
  } else {
    const frame = chunk('VP8 ')
    check(frame.length > 10 && (frame[0] & 0x19) === 0x10 && frame.readUIntBE(3, 3) === 0x9d012a)
    const partition = frame.readUIntLE(0, 3) >>> 5
    check(partition > 0 && partition < frame.length - 10)
    w = frame.readUInt16LE(6)
    h = frame.readUInt16LE(8)
  }
  check(offset === bytes.length && w > 0 && h > 0 && w <= 512 && h <= 512)
  if (width) check(width === w && height === h)
  return bytes
}

function validate(op: GalleryOp) {
  check(op && typeof op === 'object' && Object.getPrototypeOf(op) === Object.prototype && Object.hasOwn(op, 'type'))
  const fields = (...keys: string[]) => check(Object.keys(op).every(key => key === 'type' || keys.includes(key)))
  const valid = (id: number) => Number.isSafeInteger(id) && id > 0
  switch (op.type) {
    case 'list': case 'clear':
      fields()
      break
    case 'get':
      fields('ids')
      check(Array.isArray(op.ids) && op.ids.length <= 8 && new Set(op.ids).size === op.ids.length)
      for (const id of op.ids) check(valid(id))
      break
    case 'edit':
      fields('id', 'name', 'pinned')
      check(valid(op.id) && ('name' in op || 'pinned' in op))
      if ('name' in op) check(typeof op.name === 'string' && op.name.length <= 80 && !/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(op.name))
      if ('pinned' in op) check(typeof op.pinned === 'boolean')
      break
    case 'capture':
      fields('id', 'image', 'kind')
      check(valid(op.id) && (op.kind === 'live' || op.kind === 'recreated'))
      return webp(op.image)
    default:
      throw Error('Unknown visual history request.')
  }
  return null
}

// The recorder creates the project database. Browsing a pre-gallery project
// must be read-only. BEGIN IMMEDIATE serialises policy checks with captures,
// scope checks with editor saves, and partial edits from different windows.
function access<T>(path: string, write: boolean, empty: T, run: (db: DatabaseSync) => T): T {
  check(isAbsolute(path))
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (!file && !write) return empty
  if (!file?.isFile()) throw Error('Project history unavailable.')
  const db = new DatabaseSync(path, { readOnly: !write, allowExtension: false })
  try {
    db.exec('PRAGMA busy_timeout=600; PRAGMA trusted_schema=OFF')
    db.exec(write ? 'PRAGMA secure_delete=ON; BEGIN IMMEDIATE' : 'BEGIN')
    const result = run(db)
    db.exec('COMMIT')
    return result
  } finally {
    db.close() // SQLite rolls back any uncommitted transaction.
  }
}

function exists(db: DatabaseSync, table: string) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
}

function scope(file: string, key: string) {
  check(typeof file === 'string' && file.length && !file.includes('\0') &&
    typeof key === 'string' && key.length && !key.includes('\0'))
}

function enabled(db: DatabaseSync, file: string, key: string) {
  return exists(db, 'gallery_enabled') &&
    !!db.prepare('SELECT 1 FROM gallery_enabled WHERE file=? AND component=?').get(file, key)
}

export function enabledTargets(path: string): { file: string; key: string }[] {
  return access(path, false, [], db => !exists(db, 'gallery_enabled') ? [] :
    db.prepare('SELECT file, component FROM gallery_enabled').all().map(row => ({
      file: String(row.file), key: String(row.component),
    })))
}

function clear(db: DatabaseSync, file: string, key: string) {
  if (!exists(db, 'gallery')) return
  db.prepare(`UPDATE gallery SET image=NULL, kind=NULL, captured=NULL, revision=(SELECT MAX(revision)+1 FROM gallery)
    WHERE image IS NOT NULL AND version_id IN (SELECT id FROM versions WHERE file=? AND component=?)`).run(file, key)
}

export function captureEnabled(path: string, file: string, key: string, set?: boolean): boolean {
  scope(file, key)
  check(set === undefined || typeof set === 'boolean')
  return access(path, set !== undefined, false, db => {
    if (set === undefined) return enabled(db, file, key)
    check(db.prepare('SELECT 1 FROM versions WHERE file=? AND component=? LIMIT 1').get(file, key))
    if (set) {
      db.exec(`CREATE TABLE IF NOT EXISTS gallery_enabled (
        file TEXT NOT NULL, component TEXT NOT NULL, PRIMARY KEY(file, component)
      ) WITHOUT ROWID`)
      db.prepare('INSERT OR IGNORE INTO gallery_enabled VALUES (?,?)').run(file, key)
    } else {
      if (exists(db, 'gallery_enabled')) db.prepare('DELETE FROM gallery_enabled WHERE file=? AND component=?').run(file, key)
      clear(db, file, key)
    }
    return set
  })
}

function prepare(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS gallery (
    version_id INTEGER PRIMARY KEY REFERENCES versions(id),
    name TEXT NOT NULL DEFAULT '', pinned INTEGER NOT NULL DEFAULT 0,
    kind TEXT CHECK(kind IN ('live', 'recreated')), image BLOB,
    captured INTEGER, revision INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS gallery_revision ON gallery(revision);
  CREATE INDEX IF NOT EXISTS gallery_bytes ON gallery(captured, length(image)) WHERE captured IS NOT NULL`)
}

// Keep the newest 32 MiB of binary image data. The index covers the budget
// calculation so it doesn't load all previews. Labels, pins and TSX survive.
function trim(db: DatabaseSync, revision: number) {
  const total = db.prepare('SELECT SUM(length(image)) AS bytes FROM gallery WHERE captured IS NOT NULL').get()!
  if (Number(total.bytes) <= projectBudget) return
  db.prepare(`UPDATE gallery SET image=NULL, kind=NULL, captured=NULL, revision=? WHERE version_id IN (
    SELECT version_id FROM (
      SELECT version_id, SUM(length(image)) OVER (ORDER BY captured DESC) AS bytes
      FROM gallery WHERE captured IS NOT NULL
    ) WHERE bytes > ?
  )`).run(revision, projectBudget)
}

export function gallery(path: string, file: string, key: string, op: GalleryOp, requireOptIn = false): GalleryItem[] {
  scope(file, key)
  const bytes = validate(op)
  const write = op.type !== 'list' && op.type !== 'get'
  return access<GalleryItem[]>(path, write, [], db => {
    if (!write && !exists(db, 'gallery')) return []
    if (op.type === 'clear') {
      clear(db, file, key)
      return []
    }
    const ids = op.type === 'list' ? [] : op.type === 'get' ? op.ids : [op.id]
    if (op.type === 'get' && !ids.length) return []
    const filter = ids.length ? ' AND id IN (' + ids.map(() => '?').join(',') + ')' : ''
    if (ids.length) {
      const rows = db.prepare('SELECT id FROM versions WHERE file=? AND component=?' + filter).all(file, key, ...ids)
      if (rows.length !== ids.length) throw Error('Version does not belong to this component.')
    }
    if (op.type === 'edit' || op.type === 'capture') {
      if (op.type === 'capture') {
        if (requireOptIn && !enabled(db, file, key)) throw Error('Visual capture is disabled for this component.')
        if (op.kind === 'live') {
          // Git-only styles can have higher IDs but can only be recreated.
          const latest = db.prepare(exists(db, 'git_links')
            ? `SELECT MAX(id) AS id FROM versions LEFT JOIN git_links ON version_id=id
               WHERE file=? AND component=? AND before_id IS NULL`
            : 'SELECT MAX(id) AS id FROM versions WHERE file=? AND component=?').get(file, key)
          if (latest?.id !== op.id) throw Error('Save changed before capture.')
        }
      }
      prepare(db)
      const revision = Number(db.prepare('SELECT COALESCE(MAX(revision),0)+1 AS n FROM gallery').get()!.n)
      db.prepare('INSERT OR IGNORE INTO gallery(version_id, revision) VALUES (?,?)').run(op.id, revision)
      if (op.type === 'edit') {
        db.prepare('UPDATE gallery SET name=COALESCE(?,name), pinned=COALESCE(?,pinned), revision=? WHERE version_id=?')
          .run(op.name?.trim() ?? null, op.pinned === undefined ? null : Number(op.pinned), revision, op.id)
      } else {
        const result = db.prepare(`UPDATE gallery SET image=?, kind=?, captured=?, revision=?
          WHERE version_id=? AND (kind IS NULL OR (kind='recreated' AND ?='live'))`)
          .run(bytes, op.kind, revision, revision, op.id, op.kind)
        if (result.changes) trim(db, revision)
      }
    }
    const image = op.type === 'get' ? ', image' : ''
    return db.prepare(`SELECT id, name, pinned, kind${image} FROM versions JOIN gallery ON id=version_id
        WHERE file=? AND component=?${filter} ORDER BY id`).all(file, key, ...ids).map(row => ({
      id: Number(row.id), name: String(row.name), pinned: !!row.pinned, kind: row.kind as Kind | null,
      ...(row.image instanceof Uint8Array ? { image: prefix + Buffer.from(row.image).toString('base64') } : {}),
    }))
  })
}
