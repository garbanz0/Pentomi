import { realpathSync } from 'node:fs'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizePath, type Plugin, type ResolvedConfig } from 'vite'
import { startRecorder, type GuideHost } from './recorder.ts'
import { eligible, sourcePath, type Targets } from './discovery.ts'
import { markComponents } from './mark.ts'

const client = '/@pentomi/inspector.tsx'
const clientRoot = normalizePath(fileURLToPath(new URL('./client', import.meta.url)))

/** Discover eligible roots in development, or limit inspection to an explicit list. */
export function pentomi(targets?: Targets, options: { stylesheet?: string; shared?: boolean; demo?: boolean; guide?: GuideHost } = {}): Plugin {
  const shared = options.shared ?? !targets
  // Vite can reuse this inline plugin when a config edit starts a replacement
  // server before closing the previous one. Each server gets its own config.
  const sessions = new WeakMap<ResolvedConfig, { project: string; stop?: ReturnType<typeof startRecorder> }>()
  return {
    name: 'pentomi',
    apply: 'serve',
    enforce: 'pre',
    config() {
      // Inspector hooks and icons must use the same React as the host renderer.
      return { resolve: { dedupe: ['react', 'react-dom'] } }
    },
    configResolved(config) {
      sessions.set(config, { project: realpathSync(config.root) })
      // An external app's filesystem allowlist does not include this checkout.
      // Only the browser client belongs in the development module graph.
      config.server.fs.allow.push(clientRoot)
    },
    configureServer(server) {
      const session = sessions.get(server.config)!
      session.stop ??= startRecorder(server, targets, options.stylesheet, shared, options.demo, options.guide)
    },
    closeBundle() {
      // Multiple environments can close together. stop() shares its completion.
      return sessions.get(this.environment.getTopLevelConfig())?.stop?.()
    },
    transform(code, id) {
      if (!id.endsWith('.tsx')) return
      const config = this.environment.getTopLevelConfig()
      const file = normalizePath(relative(config.root, id))
      const session = sessions.get(config)
      if (session && eligible(file, targets) && sourcePath(session.project, file)) {
        return markComponents(code, file, targets?.[file], shared, { explainSkipped: true })
      }
    },
    transformIndexHtml() {
      return [{ tag: 'script', attrs: { type: 'module', src: client }, injectTo: 'body' }]
    },
    resolveId(id) {
      if (id === client) return clientRoot + '/main.tsx'
    },
  }
}
