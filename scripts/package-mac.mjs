import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, basename, dirname } from 'node:path'
import { build } from 'esbuild'
import { betaBuildDir, buildUI, icon } from './mac-ui.mjs'
import { linkBinding } from './mac-bindings.mjs'
import { writeNotices } from './notices.mjs'

const env = process.env
const handoff = process.argv.includes('--handoff')
const edition = { channel: 'beta' }
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('Build on an Apple Silicon Mac.')
// Leave an open local development app and its demo untouched.
const dist = handoff ? betaBuildDir() : resolve('dist')
if (handoff && existsSync(join(dist, 'Pentomi.xcarchive'))) {
  throw Error('This build already has a release archive. Increment CFBundleVersion for a new beta.')
}
const app = join(dist, 'Pentomi.app')
const mac = join(app, 'Contents/MacOS')
const resources = join(app, 'Contents/Resources')
const runtime = join(resources, 'runtime')
const archive = join(dist, 'Pentomi-beta-arm64.zip')
const command = (bin, args) => execFileSync(bin, args, { stdio: 'inherit' })
const copy = (from, to) => cpSync(from, to, { recursive:true, mode:constants.COPYFILE_FICLONE })
const sign = (path, args = []) => command('/usr/bin/codesign', ['--force', '--sign', '-',
  // Xcode's cloud signing service preserves the archive's hardened runtime flags.
  '--options', 'runtime', '--timestamp=none', ...args, path])

// Copy only the runtime dependency closure. Keep native bindings and notices.
// Tree shake lucide-react so a developer doesn't have to install the icon set.
async function packages() {
  const dependencies = ['react', 'react-dom', 'vite', '@vitejs/plugin-react', '@tailwindcss/vite', 'tailwindcss',
    '@fontsource-variable/dm-sans', '@fontsource-variable/newsreader', '@babel/types', '@babel/parser', 'magic-string', '@tailwindcss/node',
    'parse5', 'parse5-htmlparser2-tree-adapter', 'css-select', 'css-tree', 'postcss', 'postcss-selector-parser',
    '@csstools/selector-specificity']
  const inventory = new Set(dependencies)
  for (const name of inventory) {
    const base = join('node_modules', name)
    const dest = join(runtime, base)
    const info = JSON.parse(readFileSync(join(base, 'package.json'), 'utf8'))
    for (const dep of Object.keys({ ...info.dependencies, ...info.optionalDependencies })) {
      if (existsSync(join('node_modules', dep)) && !dep.endsWith('wasm32-wasi')) inventory.add(dep)
    }
    cpSync(base, dest, { recursive: true, mode: constants.COPYFILE_FICLONE,
      filter: path => !/\.(map|d\.ts|d\.mts|d\.cts)$/.test(path) && !['node_modules','.bin'].includes(basename(path)) })
  }
  const lucide = join(runtime, 'node_modules/lucide-react')
  mkdirSync(lucide)
  const icons = new Set()
  for (const dir of ['apps/playground/src', 'packages/vite-plugin/src/client']) {
    for (const file of readdirSync(dir).filter(name => name.endsWith('.tsx'))) {
      for (const [, names] of readFileSync(join(dir,file),'utf8').matchAll(/import\s*\{([^}]+)\}\s*from 'lucide-react'/g)) {
        for (const name of names.split(',')) if (name.trim()) icons.add(name.trim())
      }
    }
  }
  await build({ stdin: { contents: 'export { ' + [...icons].join(',') + " } from 'lucide-react'", resolveDir: process.cwd() },
    bundle: true, external: ['react'], format: 'esm', minify: true, outfile: join(lucide, 'index.js') })
  writeFileSync(join(lucide,'package.json'), JSON.stringify({ name:'lucide-react', type:'module', main:'index.js' }))
  copy('node_modules/lucide-react/LICENSE', join(lucide, 'LICENSE'))
  // Native modules belong in Frameworks and load by a relative path.
  const frameworks = join(app, 'Contents/Frameworks')
  mkdirSync(frameworks)
  for (const file of readdirSync(join(runtime,'node_modules'), {recursive:true})) {
    if (!file.endsWith('.node')) continue
    const path = join(runtime,'node_modules',file)
    const target = join(frameworks, basename(file))
    if (existsSync(target)) throw Error('Duplicate native binding: ' + file)
    renameSync(path, target)
    linkBinding(path, target)
    sign(target)
  }
}

function nodeRuntime(tmp) {
  const name = 'node-v22.24.0-darwin-arm64'
  const sha = 'f9ae3f7a1f6b2824904a30a5c9bb0b9cd9ef0d8fbc1f1c9545adaa5bc8f071b8'
  const cache = join(dist, name + '.tar.xz')
  const bytes = existsSync(cache) ? readFileSync(cache) :
    execFileSync('/usr/bin/curl', ['-fsSL', '--retry', '2', 'https://nodejs.org/dist/v22.24.0/' + name + '.tar.xz'], { maxBuffer: 64*1024*1024 })
  if (createHash('sha256').update(bytes).digest('hex') !== sha) throw Error('Node download checksum mismatch.')
  if (!existsSync(cache)) writeFileSync(cache, bytes)
  execFileSync('/usr/bin/tar', ['-xf','-','-C',tmp, name + '/bin/node',name + '/LICENSE'], {input:bytes})
  renameSync(join(tmp,name,'bin/node'), join(mac,'node'))
  copy(join(tmp,name,'LICENSE'), join(resources, 'Node-LICENSE'))
  rmSync(join(tmp,name), { recursive:true })
  sign(join(mac,'node'), ['--entitlements','apps/mac/node.entitlements'])
}

function buildEngine() {
  const paths = new Set([homedir(), process.cwd(), env.CARGO_HOME, env.RUSTUP_HOME].filter(Boolean))
  const flags = [...paths].map(dir => '--remap-path-prefix=' + resolve(dir) + '=/build')
  execFileSync('cargo', ['build','--release','--locked','--manifest-path','crates/engine/Cargo.toml'], {
    stdio: 'inherit', env: { ...env, CARGO_INCREMENTAL:'0', CARGO_ENCODED_RUSTFLAGS:flags.join('\x1f') },
  })
}

function copySources() {
  // A developer may have their own TSX, screenshots or credentials in this checkout.
  // Only package reviewed files. Refuse symlinks even if they resolve inside the repo.
  const list = readFileSync('scripts/mac-runtime.txt', 'utf8').trim().split('\n')
  if (handoff) execFileSync('git', ['diff','--exit-code','--quiet','HEAD','--','apps/playground'])
  for (const path of list) {
    if (!/^(apps|packages|scripts)\//.test(path) || path.split('/').some(s => !s || s.startsWith('.')) ||
        !lstatSync(path).isFile() || realpathSync(path) !== resolve(path)) throw Error('Invalid runtime file ' + path)
    const target = join(runtime, path)
    mkdirSync(dirname(target), {recursive:true})
    copy(path, target)
  }
}

mkdirSync(dist, {recursive:true})
const staging = mkdtempSync(join(dist,'.build-'))
try {
  buildEngine()
  // Only replace our own ignored build output.
  if (existsSync(app) && !existsSync(join(app,'Contents/Info.plist'))) throw Error('Unexpected app in dist.')
  rmSync(app, {recursive:true, force:true})
  mkdirSync(mac, {recursive:true})
  mkdirSync(runtime, {recursive:true})
  copy('apps/mac/Info.plist',join(app,'Contents/Info.plist'))
  copy('LICENSE',join(resources,'Pentomi-LICENSE'))
  copy('NOTICE.md',join(resources,'Pentomi-SOURCE.md'))
  command('clang',['-fobjc-arc','-fblocks','-fno-modules','-mmacosx-version-min=14.0','-Wall','-Werror','-O2',
    '-framework','Cocoa','-framework','WebKit','apps/mac/Pentomi.m','-o',join(mac,'Pentomi')])
  copy('crates/engine/target/release/pentomi-engine',join(mac,'pentomi-engine'))
  command('/usr/bin/strip',['-x',join(mac,'pentomi-engine')])
  sign(join(mac,'pentomi-engine'))
  await buildUI(join(resources,'ui'))
  const iconset = join(staging,'Pentomi.iconset')
  await icon(iconset)
  command('iconutil',['-c','icns',iconset,'-o',join(resources,'Pentomi.icns')])
  copySources()
  writeFileSync(join(runtime,'package.json'),JSON.stringify({ private:true, type:'module' }))
  writeFileSync(join(runtime,'apps/mac/release.json'),JSON.stringify(edition))
  await packages()
  nodeRuntime(staging)
  await writeNotices(resources)
  sign(app)
  command('/usr/bin/codesign',['--verify','--deep','--strict',app])
  if (!handoff && !process.argv.includes('--no-zip')) {
    command('/usr/bin/ditto',['-c','-k','--keepParent','--norsrc',app,archive])
    console.log(archive)
  }
  console.log('Built',edition.channel,app)
} finally {
  rmSync(staging, { recursive:true, force:true })
}
