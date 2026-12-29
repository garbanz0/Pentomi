import { accessSync, constants, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Many Vite projects also have an index.html. Check the manifest first so a
// broken React setup never quietly starts as an uninstrumented static page.
export function projectType(root) {
  const manifest = join(root, 'package.json')
  const file = lstatSync(manifest, { throwIfNoEntry: false })
  if (file) {
    let pkg
    try {
      if (!file.isFile() || file.size > 1024 * 1024) throw Error()
      pkg = JSON.parse(readFileSync(manifest, 'utf8'))
      if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw Error()
    } catch {
      throw Error('Restore a readable local package.json or choose the correct project folder.')
    }
    const packages = { ...pkg.devDependencies, ...pkg.dependencies, ...pkg.peerDependencies }
    if (packages.react && packages.vite) return 'react'
    const viteConfig = ['js', 'mjs', 'cjs', 'ts', 'mts', 'cts'].some(ext =>
      lstatSync(join(root, 'vite.config.' + ext), { throwIfNoEntry: false }))
    if (viteConfig || packages.vite || packages.react || packages['react-dom'] || packages.next ||
        packages.vue || packages.svelte || packages['@angular/core']) {
      throw Error('Choose a React app with Vite in package.json or the folder containing the built static site.')
    }
  }

  const path = join(root, 'index.html')
  try {
    const entry = lstatSync(path)
    if (!entry.isFile() || entry.nlink !== 1) throw Error()
    accessSync(path, constants.R_OK)
  } catch {
    throw Error('Choose a website with a readable, unlinked index.html or a React and Vite project with package.json.')
  }
  return 'vanilla'
}
