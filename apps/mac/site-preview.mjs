// One child per website. Read files relative to its fixed working directory.
// Site JavaScript executes in the browser. No Vite config or project imports.
import { isUtf8 } from 'node:buffer'
import { closeSync, createReadStream, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { pipeline } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { locate, maxSource, openTarget, readSource, root, stamp } from './site-files.mjs'
import { startRecorder } from './site-recorder.mjs'
import { createReviews } from './site-review.mjs'
import { projectType } from './project-type.mjs'
import { parseStyles } from './site-css.mjs'
import { instrumentPage } from './site-html.mjs'

const modules = new Map()
for (const file of ['site-bind.js', 'site-inspector.mjs', 'site-trace.mjs', 'site-rewind.mjs', 'site-overlay.mjs', 'site-dial.mjs']) {
  modules.set('/__pentomi/' + file, readFileSync(new URL('./' + file, import.meta.url)))
}
// Share the React dial's canvas artwork and turning physics. Only these two
// bundled, framework-independent files are translated, never project code.
for (const name of ['engraving', 'turn']) {
  const file = new URL('../../packages/vite-plugin/src/client/' + name + '.ts', import.meta.url)
  modules.set('/__pentomi/' + name + '.mjs', Buffer.from(stripTypeScriptTypes(readFileSync(file, 'utf8'))))
}

// Associate the random marker in each instrumented navigation with the files
// served at that time. Keep no document contents or parsed trees across loads.
const pages = new Map()
function revision(path) {
  try { return stamp(locate(path)?.info) }
  catch { return '' }
}
function current({ dependencies }) {
  return [...dependencies].every(([name, old]) => revision(name) === old)
}
function remember(marker, file, opened, entries, origin) {
  const path = '/' + file.split('/').map(encodeURIComponent).join('/')
  const dependencies = new Map([[path, stamp(opened)]])
  const base = entries.find(({ node }) => node.name === 'base' && node.attribs.href != null)
  const relativeTo = URL.parse(base?.node.attribs.href ?? '', origin + path) ?? origin + path
  for (const { node, record } of entries) {
    const ref = record.tag === 'script' ? node.attribs.src : record.href
    if (!ref) continue
    const url = URL.parse(ref, relativeTo)
    if (url?.origin !== origin || dependencies.has(url.pathname)) continue
    if (dependencies.size > 64 || url.pathname.length > 4096) return
    dependencies.set(url.pathname, revision(url.pathname))
  }
  if (pages.size >= 64) pages.delete(pages.keys().next().value)
  pages.set(marker, { file, dependencies })
}

// The sole POST just queues a proposal for the Mac app. Accept identifiers
// and advisory counts, never a file name, replacement text or approval.
async function propose(request, response) {
  const { headers } = request
  const marker = headers['x-pentomi-page']
  const finish = status => response.writeHead(status, { 'Content-Length': '0' }).end()
  if (!marker || !headers.origin || headers['sec-fetch-site'] !== 'same-origin' ||
      headers['sec-fetch-mode'] !== 'same-origin') return finish(403)
  const page = pages.get(marker)
  if (!page || !current(page)) return finish(409)
  if (headers['content-type'] !== 'application/json' || !(Number(headers['content-length']) <= 32768)) return finish(400)
  let input
  try {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    input = JSON.parse(Buffer.concat(chunks).toString())
    const { line, column, version, scope } = input
    const positive = n => Number.isSafeInteger(n) && n > 0
    const count = n => Number.isSafeInteger(n) && n >= 0
    if (Object.keys(input).length !== 4 || !positive(line) || !positive(column) || !positive(version) ||
        !Array.isArray(scope) || scope.length > 500 || !scope.every(item =>
          Object.keys(item).length === 3 && count(item.index) && positive(item.matches) &&
          count(item.visible) && item.visible <= item.matches)) return finish(400)
  } catch { return finish(400) }
  const isCurrent = () => pages.get(marker) === page && current(page)
  if (!reviews || !isCurrent()) return finish(409)
  return finish(reviews.propose(page.file, input, isCurrent))
}

const server = createServer(async (request, response) => {
  const fail = status => response.writeHead(status).end()
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  response.setHeader('Referrer-Policy', 'no-referrer')
  const host = '127.0.0.1:' + request.socket.localPort
  const { headers, method } = request
  if (headers.host !== host || (headers.origin && headers.origin !== 'http://' + host) ||
      headers['service-worker'] || ['cross-site', 'same-site'].includes(headers['sec-fetch-site'])) return fail(403)
  if (method === 'POST' && request.url === '/__pentomi/review') {
    try { await propose(request, response) }
    catch { if (!response.headersSent) fail(409) }
    return
  }
  if (method !== 'GET' && method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD')
    return fail(405)
  }

  let fd
  try {
    if (request.url.split('?', 1)[0] === '/__pentomi/timeline') {
      // No user-supplied file, selector, project or database ID. A coordinate
      // resolves only through this page's current committed source index.
      const marker = headers['x-pentomi-page']
      if (!marker || headers['sec-fetch-site'] !== 'same-origin' || headers['sec-fetch-mode'] !== 'same-origin') {
        return fail(403)
      }
      const page = pages.get(marker)
      if (!page || !current(page)) return fail(409)
      if (method === 'HEAD') return response.writeHead(request.url.includes('?') ? 400 : 204).end()
      const point = /^\/__pentomi\/timeline\?line=([1-9]\d{0,6})&column=([1-9]\d{0,6})$/.exec(request.url)
      if (!point) return fail(400)
      const position = point[1] + ':' + point[2]
      let result = recorder.timeline(page.file, position)
      if (!result) {
        // Let the independent recorder finish its next scan on a fast reload.
        // A browser request must never trigger a write.
        await delay(200)
        if (response.destroyed || !recorder) return
        result = recorder.timeline(page.file, position)
      }
      if (!current(page) || pages.get(marker) !== page) return fail(409)
      response.setHeader('Content-Type', 'application/json; charset=utf-8')
      return response.end(JSON.stringify(result ?? { versions: [], truncated: false }))
    }
    const script = modules.get(request.url)
    if (script) {
      response.setHeader('Content-Type', 'text/javascript; charset=utf-8')
      response.setHeader('Content-Length', script.length)
      return response.end(method === 'HEAD' ? undefined : script)
    }
    const target = locate(request.url)
    if (!target) return fail(404)
    if (target.redirect) return response.writeHead(302, { Location: target.redirect }).end()

    // Serve the validated descriptor, even if an editor replaces the pathname.
    const { file, type } = target
    const source = openTarget(target)
    fd = source.fd
    const { opened } = source
    // Only top-level navigations get markers. Site fetches, frames and raw
    // downloads still see their original files. CSS metadata is read through
    // the same descriptor checks as the stylesheet the browser loaded.
    if (method === 'GET' && type === 'text/html' && headers['sec-fetch-dest'] === 'document' &&
        opened.size && opened.size <= maxSource) {
      const data = readSource(fd, opened.size)
      if (isUtf8(data)) {
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        let html = data.toString()
        try {
          html = instrumentPage(html, file, 'http://' + host + '/__pentomi/site-bind.js',
            (marker, entries) => remember(marker, file, opened, entries, 'http://' + host))
        } catch { /* Preserve the plain preview if parsing fails. */ }
        return response.end(html)
      }
      response.setHeader('Content-Type', type)
      return response.end(data)
    }
    if (method === 'GET' && type === 'text/css' && headers['x-pentomi-styles'] === '1') {
      if (opened.size > maxSource) return fail(413)
      const data = readSource(fd, opened.size)
      if (!isUtf8(data)) return fail(415)
      const text = data.toString()
      response.setHeader('Content-Type', 'application/json; charset=utf-8')
      return response.end(JSON.stringify({ file, text, ...parseStyles(text, { file, kind: 'linked' }) }))
    }
    response.setHeader('Content-Type', type)
    response.setHeader('Content-Length', String(opened.size))
    if (method === 'HEAD' || !opened.size) return response.end()
    const stream = createReadStream(file, { fd, end: Number(opened.size) - 1 })
    fd = undefined // The stream closes its descriptor on completion or disconnect.
    pipeline(stream, response, () => {})
  } catch {
    if (!response.headersSent) fail(404)
    else response.destroy()
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
})

let recorder, reviews
function stop() {
  reviews?.close()
  reviews = undefined
  recorder?.close()
  recorder = undefined
  server.close(() => process.exit(0))
  server.closeAllConnections()
}
process.once('disconnect', stop)
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
process.once('message', request => {
  try {
    if (request.root !== root || projectType(root) !== 'vanilla') throw Error()
    let port = Number.isInteger(request.port) && request.port >= 1024 && request.port <= 65535 ? request.port : 0
    server.on('error', error => {
      if (port && error.code === 'EADDRINUSE') {
        port = 0
        server.listen(port, '127.0.0.1')
      } else process.send?.({ error: 'Could not start the local website preview.' }, stop)
    })
    server.once('listening', () => {
      try {
        recorder = startRecorder(process.env.PENTOMI_DATA_DIR, siteWarning => {
          if (process.connected) process.send({ siteWarning }, () => {})
        })
        const send = message => { if (process.connected) process.send(message, () => {}) }
        reviews = createReviews(recorder, site => send({ site }))
        process.on('message', ({ action, value, command }) => {
          if (!reviews || !Number.isSafeInteger(command)) return
          try {
            reviews.command(action, value)
            send({ command })
          } catch (error) {
            send({ command, problem: error.message || 'Unable to complete the review.' })
          }
        })
        process.send?.({ url: 'http://127.0.0.1:' + server.address().port + '/' })
      } catch {
        process.send?.({ error: 'Could not start style recording. Check the local library and try again.' }, stop)
      }
    })
    server.listen(port, '127.0.0.1')
  } catch {
    process.send?.({ error: 'The website changed. Check index.html and try again.' }, stop)
  }
})
