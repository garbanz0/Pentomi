import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { sourceFiles } from '../../packages/vite-plugin/src/discovery.ts'
import { themeEntry } from '../../packages/vite-plugin/src/utilities.ts'
import { projectType } from './project-type.mjs'

// Check installed versions, including dependencies hoisted to the workspace.
// Only read metadata. Never load the project's modules, plugins or Vite config.
function installed(root, name) {
  for (let dir = root; ; dir = dirname(dir)) {
    const file = join(dir, 'node_modules', name, 'package.json')
    try {
      const info = statSync(file, { throwIfNoEntry: false })
      if (info) {
        if (!info.isFile() || info.size > 1024 * 1024) return
        const { version } = JSON.parse(readFileSync(file, 'utf8'))
        if (typeof version === 'string' && /^\d+\.\d+\.\d+([-+][\w.+-]+)?$/.test(version)) return version
        return
      }
    } catch { return }
    if (dir === dirname(dir)) return
  }
}

export function checkProject({ root, theme, kind = 'react' }) {
  const checks = []
  const row = (label, status, detail) => checks.push({ label, status, detail })
  try {
    if (realpathSync(root) !== root || !statSync(root).isDirectory()) throw Error()
  } catch {
    row('Project', 'error', 'Project folder is missing or has moved. Add its new location.')
    return { ready: false, checks }
  }
  try {
    if (projectType(root) !== kind) {
      throw Error('The project type changed. Remove it from the list and reopen the folder.')
    }
  } catch (error) {
    row('Project', 'error', error.code ? 'Check access to the project folder and try again.' : error.message)
    return { ready: false, checks }
  }
  if (kind === 'vanilla') {
    row('Website', 'ok', 'Found index.html in the selected folder.')
    return { ready: true, checks }
  }

  for (const [name, label, major] of [['react', 'React', 19], ['vite', 'Vite', 8], ['tailwindcss', 'Tailwind CSS', 4]]) {
    const version = installed(root, name)
    if (!version) {
      row(label, name === 'tailwindcss' ? 'warn' : 'error',
        'Cannot find ' + name + '. Install the project dependencies with its package manager.')
    } else if (!version.startsWith(major + '.')) {
      row(label, 'warn', 'Found ' + version + '. This beta was tested with ' + label + ' ' + major + '.')
    } else {
      row(label, 'ok', version)
    }
  }

  // Use the same discovery rules and path checks as the live connector.
  try {
    if (!lstatSync(join(root, 'src')).isDirectory()) throw Error()
    const first = sourceFiles(root, undefined, () => {}).next()
    if (first.done) row('TSX files', 'warn', 'Add a .tsx component under src/. Tests, stories and links are skipped.')
    else row('TSX files', 'ok', 'Found TSX under src/.')
  } catch {
    row('TSX files', 'error', 'Choose an app with a readable src/ folder inside the project. Linked folders are skipped.')
  }
  try {
    const file = themeEntry(root, theme || undefined)
    const path = relative(root, file)
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    if (/@(?:import|reference)\s+['"]tailwindcss(?:\/[^'"]+)?['"]/.test(css)) row('Stylesheet', 'ok', path)
    else row('Stylesheet', 'warn', path + ' has no direct Tailwind import. Check the entry in Project settings.')
  } catch {
    const target = theme || 'src/styles.css or src/index.css'
    row('Stylesheet', 'error', 'Cannot use ' + target + '. Set a local, unlinked Tailwind .css file in Project settings.')
  }
  return { ready: !checks.some(row => row.status === 'error'), checks }
}
