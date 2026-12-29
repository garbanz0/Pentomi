import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// Fixture writes must never use the developer's Git directory, global config,
// commit signing preferences, identity or hooks.
export function gitAt(cwd, input) {
  return (...args) => execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args,
  ], {
    cwd, input, encoding: 'utf8',
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trimEnd()
}

export function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi git ')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, setup: gitAt(root) }
}

export function repo(t) {
  const { root, setup } = fixture(t)
  setup('init', '-q', '-b', 'main')
  const save = (file, bytes) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), bytes)
  }
  const commit = () => {
    setup('add', '-A')
    setup('commit', '-qm', 'Sensitive subject')
    return setup('rev-parse', 'HEAD')
  }
  return { root, setup, save, commit }
}
