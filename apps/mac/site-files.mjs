// Used only inside the preview child, whose working directory is the site root.
import { isUtf8 } from 'node:buffer'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { extname, join } from 'node:path'

const types = new Map(Object.entries({
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  avif: 'image/avif', gif: 'image/gif', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
}))
export const root = process.cwd()
const original = lstatSync('.', { bigint: true })
export const maxSource = 1024n * 1024n

export function readSource(fd, size) {
  const data = Buffer.alloc(Number(size))
  let offset = 0
  while (offset < data.length) {
    const count = readSync(fd, data, offset, data.length - offset, offset)
    if (!count) throw Error('File changed during read')
    offset += count
  }
  return data
}

export function publicName(name) {
  return !!name && !name.startsWith('.') && !/[\\/\x00-\x1f\x7f]/.test(name) &&
    !/^(node_modules|bower_components)$/i.test(name) && !/\.config\.(?:m?js|css)$/i.test(name)
}

export function locate(raw) {
  // Check the original segments before any URL or filesystem normalisation.
  const path = raw.split('?', 1)[0]
  if (!path.startsWith('/')) return
  const parts = path.slice(1).split('/')
  if (!parts.at(-1)) parts[parts.length - 1] = 'index.html'
  const current = lstatSync(root, { bigint: true })
  if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino) return

  let file = '.'
  for (const [index, part] of parts.entries()) {
    const name = decodeURIComponent(part)
    if (!publicName(name)) return
    file = join(file, name)
    const info = lstatSync(file, { bigint: true })
    if (info.isDirectory()) {
      if (index === parts.length - 1 && !path.endsWith('/')) return { redirect: path + '/' + raw.slice(path.length) }
      continue
    }
    if (index !== parts.length - 1 || !info.isFile() || info.nlink !== 1n) return
    const type = types.get(extname(file).slice(1).toLowerCase())
    if (!type) return
    return { file, info, type }
  }
}

// Keep streaming and recording on the descriptor that passed the checks.
export function openTarget({ file, info }) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (opened.dev !== info.dev || opened.ino !== info.ino || opened.nlink !== 1n ||
        realpathSync(file) !== join(root, file)) throw Error('File changed')
    return { fd, opened }
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

export function findSource(file) {
  try {
    const target = locate('/' + file.split('/').map(encodeURIComponent).join('/'))
    if (target?.file === file && ['text/html', 'text/css'].includes(target.type)) return target
  } catch { /* Missing, unreadable or temporarily replaced during a save. */ }
}

export function stamp(info) {
  return info ? [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':') : ''
}

export function readText(target) {
  const { fd, opened } = openTarget(target)
  try {
    if (opened.size > maxSource || stamp(opened) !== stamp(target.info)) throw Error('Unsupported file')
    const data = readSource(fd, opened.size)
    if (!isUtf8(data) || stamp(opened) !== stamp(fstatSync(fd, { bigint: true }))) throw Error('Unstable file')
    return data.toString()
  } finally { closeSync(fd) }
}
