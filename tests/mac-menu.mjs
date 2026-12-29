// Run with `node tests/mac-menu.mjs path/to/Pentomi.app` on macOS.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { constants, cpSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const bundle = resolve(process.argv[2] || 'dist/Pentomi.app')
const root = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-menu-')))
const app = join(root, 'Pentomi.app')
const binary = 'Contents/MacOS/Pentomi'
try {
  cpSync(bundle, app, { recursive: true, mode: constants.COPYFILE_FICLONE, filter: path => path !== join(bundle, binary) })
  execFileSync('clang', ['-fobjc-arc', '-fblocks', '-fno-modules', '-mmacosx-version-min=14.0', '-Wall', '-Werror',
    '-O2', '-framework', 'Cocoa', '-framework', 'WebKit', 'tests/mac-menu.m', '-o', join(app, binary)], { stdio: 'inherit' })
  cpSync('examples/vanilla', join(root, 'Low Tide'), { recursive: true })
  for (const args of [[], ['--quit-starting'], ['--close-window'], ['--vanilla']]) {
    const output = execFileSync(join(app, binary), ['--verify-launch', ...args], {
      env: {
        ...process.env, PENTOMI_DATA_DIR: join(root, 'sandbox'), TMPDIR: root, HOME: root,
        PENTOMI_TEST_PRIVATE: 'unused', SSH_AUTH_SOCK: join(root, 'agent'), npm_config_userconfig: join(root, 'config'),
      },
      encoding: 'utf8', timeout: 30000,
    })
    assert.match(output, /Pentomi menu and preview shutdown passed/)
    assert.ok(!readdirSync(root).some(name => name.startsWith('pentomi-sonora-')))
    console.log(output.trim(), args[0] ?? '(recording)')
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
