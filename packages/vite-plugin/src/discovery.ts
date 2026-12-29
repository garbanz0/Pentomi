import { lstatSync, readdirSync, realpathSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import { supportedFile } from './mark.ts'

export type Targets = Record<string, readonly string[]>

const ignored = new Set([
  'node_modules', 'dist', 'build', 'out', 'coverage', 'target', 'generated',
  'test', 'tests', '__tests__', '__mocks__', 'stories', '__stories__',
])

function included(part: string) {
  return !part.startsWith('.') && !ignored.has(part)
}

// Apply the same boundary to startup, watcher events and Vite transforms.
// A supplied list always narrows the set to the named files and functions.
export function eligible(file: string, targets?: Targets) {
  if (!supportedFile(file)) return false
  if (targets) return Object.hasOwn(targets, file) && targets[file].length > 0
  return file.startsWith('src/') && file.split('/').every(included) &&
    !/\.(?:test|spec|stories|story|generated)\.tsx$/i.test(file)
}

// Watcher events and Vite's preserveSymlinks mode can bypass the directory walk.
// Resolve the file against the canonical project root before marking or reading it.
export function sourcePath(root: string, file: string) {
  if (!supportedFile(file)) return
  const path = join(root, file)
  try {
    if (lstatSync(path).isFile() && realpathSync(path) === path) return path
  } catch {
    // A rename can remove the file between a watch event and this check.
  }
}

export function* sourceFiles(root: string, targets?: Targets, warn = console.warn): Generator<string> {
  if (targets) {
    for (const file of Object.keys(targets)) if (eligible(file, targets)) yield file
    return
  }
  function* visit(dir: string): Generator<string> {
    let entries: Dirent[]
    try {
      // Dirent.isDirectory() excludes symbolic links. Check src itself as well.
      const path = join(root, dir)
      if (dir === 'src' && !lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return
      entries = readdirSync(path, { withFileTypes: true })
    } catch (error) {
      warn(`[Pentomi] Skipped unreadable directory ${dir}. ${error}`)
      return
    }
    for (const entry of entries) {
      const file = dir + '/' + entry.name
      if (entry.isDirectory() && included(entry.name)) yield* visit(file)
      else if (entry.isFile() && eligible(file)) yield file
    }
  }
  yield* visit('src')
}
