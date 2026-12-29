import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { detectRepository, git } from '../apps/mac/git.mjs'
import { fixture } from './support/git.mjs'

test('detection handles non-repos, empty branches and a nested app under a shallow or detached checkout', async t => {
  const { root, setup } = fixture(t)
  const app = join(root, 'apps', 'Météo [spring]')
  mkdirSync(app, { recursive: true })
  assert.deepEqual(await detectRepository(app), { status: 'none' })
  const branch = 'design/theme'
  const prefix = 'apps/Météo [spring]/'
  setup('init', '-q', '-b', branch)
  assert.deepEqual(await detectRepository(app), { status: 'empty', branch, prefix, shallow: false })
  setup('commit', '--allow-empty', '-qm', 'First')
  const head = setup('rev-parse', 'HEAD')
  assert.deepEqual(await detectRepository(root), { status: 'ready', branch, head, prefix: '', shallow: false })
  assert.deepEqual(await detectRepository(app), { status: 'ready', branch, head, prefix, shallow: false })

  // Linked worktrees have a .git file and their own HEAD. Build just that
  // metadata inside the disposable fixture, without switching the main tree.
  const linked = join(root, 'linked')
  const metadata = join(root, '.git', 'worktrees', 'linked')
  mkdirSync(linked)
  mkdirSync(metadata, { recursive: true })
  writeFileSync(join(metadata, 'HEAD'), head + '\n')
  writeFileSync(join(metadata, 'commondir'), '../..\n')
  writeFileSync(join(metadata, 'gitdir'), join(linked, '.git') + '\n')
  writeFileSync(join(linked, '.git'), 'gitdir: ' + metadata + '\n')
  writeFileSync(join(root, '.git', 'shallow'), head + '\n')
  assert.deepEqual(await detectRepository(linked), { status: 'ready', branch: null, head, prefix: '', shallow: true })
  assert.deepEqual(await detectRepository(app), { status: 'ready', branch, head, prefix, shallow: true })
})

test('invalid markers, missing folders and redirected work trees do not expose an enclosing repository', async t => {
  const { root, setup } = fixture(t)
  setup('init', '-q', '-b', 'main')
  setup('commit', '--allow-empty', '-qm', 'Outer project')
  const app = join(root, 'app')
  const marker = join(app, '.git')
  assert.deepEqual(await detectRepository(app), { status: 'unavailable' })
  mkdirSync(app)
  symlinkSync(join(root, '.git'), marker)
  assert.deepEqual(await detectRepository(app), { status: 'unavailable' })
  await assert.rejects(git(app, ['log', '-1']))
  rmSync(marker)
  writeFileSync(marker, 'not a gitdir')
  assert.deepEqual(await detectRepository(app), { status: 'unavailable' })
  rmSync(marker)
  const home = process.env.HOME
  try {
    process.env.HOME = root
    assert.deepEqual(await detectRepository(app), { status: 'none' })
    await assert.rejects(git(app, ['log', '-1']))
  } finally {
    if (home === undefined) delete process.env.HOME
    else process.env.HOME = home
  }
  setup('config', 'core.worktree', app)
  assert.deepEqual(await detectRepository(app), { status: 'unavailable' })
})

test('Git reads ignore inherited repository, configuration and binary overrides and return bounded raw blobs', async t => {
  const { root, setup } = fixture(t)
  setup('init', '-q', '-b', 'main')
  const bytes = Buffer.from('new\0style\n💚\r\n')
  writeFileSync(join(root, 'button.tsx'), bytes)
  setup('add', 'button.tsx')
  setup('commit', '-qm', 'Test raw bytes')
  const blob = setup('rev-parse', 'HEAD:button.tsx')
  const head = setup('rev-parse', 'HEAD')
  const marker = join(root, 'executed')
  const trap = join(root, 'git')
  writeFileSync(trap, '#!/bin/sh\ntouch executed\nexit 1\n', { mode: 0o755 })
  setup('config', 'core.fsmonitor', trap)
  setup('config', 'log.showSignature', 'true')
  setup('config', 'gpg.program', trap)
  const original = process.env
  try {
    process.env = { ...original, PATH: root, GIT_DIR: root, GIT_WORK_TREE: root, GIT_TRACE: marker,
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.bare', GIT_CONFIG_VALUE_0: 'true' }
    assert.equal((await detectRepository(root)).head, head)
    assert.equal((await git(root, ['log', '--format=%H', '-1'])).toString(), head + '\n')
    const output = await git(root, ['cat-file', '--batch'], { input: blob + '\n' })
    assert.deepEqual(output, Buffer.concat([Buffer.from(blob + ' blob ' + bytes.length + '\n'), bytes, Buffer.from('\n')]))
    await assert.rejects(git(root, ['cat-file', '--batch'], { input: blob + '\n', maxBuffer: 4 }),
      { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
    await assert.rejects(git(root, ['cat-file', '--batch'], { input: blob + '\n', signal: AbortSignal.abort() }),
      { code: 'ABORT_ERR' })
    await assert.rejects(git(root, ['fetch']))
    assert.equal(existsSync(marker), false)
    assert.deepEqual(readFileSync(join(root, 'button.tsx')), bytes)
  } finally {
    process.env = original
  }
})

test('missing objects in a partial clone stay missing even with a reachable local promisor', async t => {
  const { root, setup } = fixture(t)
  const remote = fixture(t)
  remote.setup('init', '-q', '-b', 'main')
  writeFileSync(join(remote.root, 'missing.tsx'), 'Remote code')
  remote.setup('add', 'missing.tsx')
  remote.setup('commit', '-qm', 'Remote')
  const id = remote.setup('rev-parse', 'HEAD:missing.tsx')
  setup('init', '-q', '-b', 'main')
  setup('remote', 'add', 'origin', remote.root)
  setup('config', 'remote.origin.promisor', 'true')
  const response = await git(root, ['cat-file', '--batch-check'], { input: id + '\n' })
  assert.equal(response.toString(), id + ' missing\n')
  assert.match(setup('count-objects', '-v'), /^count: 0\nsize: 0\nin-pack: 0\n/)
})
