import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = file => readFileSync(file, 'utf8').trimEnd()
const manifest = dir => JSON.parse(read(join(dir, 'package.json')))
const command = (bin, args) => execFileSync(bin, args, {
  cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, CARGO_NET_OFFLINE: 'true', RUSTUP_AUTO_INSTALL: '0' },
}).trim()

function licences(dir, declared) {
  const names = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && !entry.name.endsWith('.json') &&
      /^(licen[cs]es?|notice|copying|copyright|unlicense|authors)($|[._-])/i.test(entry.name))
    .map(entry => entry.name).sort()
  if (declared && !names.includes(declared)) names.push(declared)
  return names.map(name => read(join(dir, name))).filter(Boolean)
}

// Read the packaged inventory. Build-time dependencies in the checkout may differ.
function* modules(dir) {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue
    const base = join(dir, name)
    if (name.startsWith('@')) {
      yield* modules(base)
    } else {
      yield base
      const nested = join(base, 'node_modules')
      if (existsSync(nested)) yield* modules(nested)
    }
  }
}

function sonora() {
  const source = read(join(root, 'docs/playground-assets.md'))
  const music = source.split('\n\n')[1].replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replaceAll('*', '')
  const tracks = Array.from(source.matchAll(/^### \[([^\]]+)\]/gm), match => match[1])
  const art = source.match(/^## Cover artwork\s+([^.]+\.)/m)?.[1]
  if (!tracks.length || !art) throw Error('Check Sonora credits in docs/playground-assets.md.')
  return ['Sonora', tracks.join(' · '), music, art].join('\n')
}

export function writeNotices(resources) {
  const packages = join(resources, 'runtime/node_modules')
  if (!existsSync(join(resources, 'Node-LICENSE'))) throw Error('Missing bundled Node-LICENSE.')
  const lines = [
    'Pentomi · Acknowledgements',
    'See Pentomi-SOURCE.md for the source of this version and Pentomi-LICENSE for its terms.',
    'Lightning CSS and its native binding (MPL-2.0) are available in source form at',
    'https://github.com/parcel-bundler/lightningcss/tree/v' + manifest(join(packages, 'lightningcss')).version,
    '',
    'For Node.js and its dependencies, see the adjacent file ./Node-LICENSE.',
    'React, Lucide icons, DM Sans and Newsreader are included in the inventory below.',
    'Bracketed numbers refer to the licence texts at the end of this file.',
    '', sonora(), '', 'JavaScript, native modules and fonts', '',
  ]
  const texts = new Map()
  function add(label, files) {
    if (!files.length) throw Error('No local licence text found for ' + label)
    const references = files.map(text => {
      if (!texts.has(text)) texts.set(text, texts.size + 1)
      return '[' + texts.get(text) + ']'
    })
    lines.push(label + '  ' + references.join(' '))
  }

  for (const dir of modules(packages)) {
    const shipped = manifest(dir)
    // The icon bundle has a generated manifest but keeps its upstream licence.
    const pkg = shipped.name === 'lucide-react' ? manifest(join(root, 'node_modules/lucide-react')) : shipped
    let files = licences(dir)
    let note = ''
    if (!files.length && pkg.name.startsWith('@rolldown/binding-')) {
      const upstream = join(packages, 'rolldown')
      if (manifest(upstream).version !== pkg.version) throw Error('Rolldown binding version mismatch.')
      files = licences(upstream)
      note = ' · Rolldown project licence'
    }
    add(pkg.name + ' ' + pkg.version + ' · ' + pkg.license + note, files)
  }

  // Locked metadata resolves Cargo.lock for the platform built by package-mac.
  // Do not fetch crates or attempt to resolve Windows-only dependencies.
  const cargo = JSON.parse(command('cargo', ['metadata', '--format-version', '1',
    '--locked', '--offline', '--filter-platform', 'aarch64-apple-darwin',
    '--manifest-path', 'crates/engine/Cargo.toml']))
  lines.push('', 'Rust engine dependencies and build tools', '')
  const sysroot = command('rustc', ['--print', 'sysroot'])
  const rust = existsSync(join(sysroot, 'LICENSE-MIT')) ? sysroot : join(sysroot, 'share/doc/rust')
  add('Rust standard library · ' + command('rustc', ['--version']), licences(rust))

  for (const pkg of cargo.packages) {
    if (pkg.id === cargo.resolve.root) continue
    const dir = dirname(pkg.manifest_path)
    let files = licences(dir, pkg.license_file)
    let note = ''
    // Published Oxc archives include their authors and MIT declaration in
    // Cargo.toml but omit the licence file. Identify the shared text explicitly.
    if (!files.length && pkg.license === 'MIT' && pkg.repository?.startsWith('https://github.com/oxc-project/')) {
      files = licences(join(packages, '@oxc-project/types'))
      note = ' · ' + pkg.authors.join(', ') + ' · MIT terms from @oxc-project/types'
    }
    add(pkg.name + ' ' + pkg.version + ' · ' + (pkg.license || pkg.license_file) + note, files)
    if (pkg.name === 'libsqlite3-sys') {
      const header = read(join(dir, 'sqlite3/sqlite3.h'))
      const version = header.match(/^#define SQLITE_VERSION\s+"([^"]+)"/m)?.[1]
      const notice = header.match(/^\/\*\s+([\s\S]*?)\n\*{4,}/)?.[1]
      if (!version || !notice) throw Error('Check SQLite header for the bundled version and credits.')
      add('SQLite ' + version, [notice.replace(/^\*\* ?/gm, '')])
    }
  }
  lines.push('', 'Licence texts')
  for (const [text, id] of texts) lines.push('', '[' + id + ']', text)
  writeFileSync(join(resources, 'Pentomi-Notices.txt'), lines.join('\n') + '\n')
}
