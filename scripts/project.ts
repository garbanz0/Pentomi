import { readFileSync, realpathSync } from 'node:fs'
import { createServer } from 'vite'
import { sourcePath } from '../packages/vite-plugin/src/discovery.ts'
import { pentomi } from '../packages/vite-plugin/src/index.ts'
import { markComponents, supportedFile } from '../packages/vite-plugin/src/mark.ts'
import { themeEntry } from '../packages/vite-plugin/src/utilities.ts'

// Fail before running the host's Vite config if any requested target is unsafe
// or would be absent from the picker. The engine checks again on every write.
export function projectTargets(root: string, specs: string[]) {
  if (!specs.length) return undefined
  const targets: Record<string, string[]> = {}
  for (const spec of specs) {
    const [file, name, extra] = spec.replace(/^\.\//, '').split(':')
    if (extra !== undefined || !supportedFile(file) || !name || !/^[A-Z][\w$]*$/.test(name)) {
      throw new Error(`Invalid target ${spec}. Use a project-relative path like src/Card.tsx:Card.`)
    }
    const path = sourcePath(root, file)
    if (!path) {
      throw new Error(`Choose an existing, non-symlinked TSX file inside the project (${file}).`)
    }
    if (!markComponents(readFileSync(path, 'utf8'), file, [name])) {
      throw new Error(`Cannot select ${spec}. Choose a named component returning one HTML root with a literal className or a supported conditional.`)
    }
    const names = targets[file] ??= []
    if (!names.includes(name)) names.push(name)
  }
  return targets
}

export async function startProject(directory: string, specs: string[], stylesheet: string | undefined, port: number) {
  const root = realpathSync(directory)
  const targets = projectTargets(root, specs)
  themeEntry(root, stylesheet)
  // Run project-relative PostCSS and Vite configuration from the same directory
  // as the host's own dev command. This process is dedicated to one app.
  process.chdir(root)
  const server = await createServer({
    root,
    plugins: [pentomi(targets, { stylesheet, shared: true })],
    server: {
      host: '127.0.0.1', port, strictPort: true, open: false,
      watch: process.platform === 'darwin' ? { usePolling: true, interval: 200 } : undefined,
    },
  })
  try {
    await server.listen()
  } catch (error) {
    await server.close()
    throw error
  }
  const stop = () => { void server.close().then(() => process.exit(0)) }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  return server
}
