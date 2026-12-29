import { readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'

// Keep native code out of Resources, including file symlinks that Apple's
// pre-submission check follows. Update only the staged dependency copies.
export function linkBinding(from, target) {
  const pkg = dirname(from)
  const file = join(pkg, 'package.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  const stub = 'pentomi-native.cjs'
  writeFileSync(join(pkg, stub), 'module.exports = require(' + JSON.stringify(relative(pkg, target)) + ')\n')
  if (manifest.main === basename(from)) {
    manifest.main = stub
    writeFileSync(file, JSON.stringify(manifest))
  } else if (manifest.name === 'fsevents' && manifest.main === 'fsevents.js') {
    const script = join(pkg, manifest.main)
    const code = readFileSync(script, 'utf8')
    const updated = code.replace('require("./fsevents.node")', 'require("./' + stub + '")')
    if (code === updated) throw Error('Review the fsevents binary path.')
    writeFileSync(script, updated)
  } else {
    throw Error('Review the native module entry point for ' + manifest.name)
  }
}
