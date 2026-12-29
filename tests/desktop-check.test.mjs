import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { connectManager } from '../apps/mac/probe.mjs'
import { workerEnvironment } from '../apps/mac/environment.mjs'

const bundle = process.env.PENTOMI_TEST_BUNDLE

test('Mac workers receive only runtime settings and the selected history directory', () => {
  const launcher = {
    HOME: '/home', TMPDIR: '/temporary', LANG: 'en_US.UTF-8', PATH: '/tools',
    CARGO_HOME: '/cache', CARGO_NET_OFFLINE: 'true', PENTOMI_DATA_DIR: '/other',
    SSH_AUTH_SOCK: '/agent', NODE_OPTIONS: 'unused', npm_config_userconfig: '/config',
    PENTOMI_MENU: '1', VITE_PRIVATE: 'unused', SERVICE_TOKEN: 'unused', UNRELATED: 'unused',
  }
  const shared = { HOME: '/home', TMPDIR: '/temporary', LANG: 'en_US.UTF-8' }
  assert.deepEqual(workerEnvironment('/selected', launcher), {
    ...shared, PATH: '/tools', CARGO_HOME: '/cache', CARGO_NET_OFFLINE: 'true', PENTOMI_DATA_DIR: '/selected',
  })
  const packaged = { ...launcher, PENTOMI_DESKTOP: '1' }
  const expected = {
    ...shared, PATH: dirname(process.execPath) + ':/usr/bin:/bin:/usr/sbin:/sbin', PENTOMI_DESKTOP: '1',
  }
  assert.deepEqual(workerEnvironment('/selected', packaged), { ...expected, PENTOMI_DATA_DIR: '/selected' })
  assert.deepEqual(workerEnvironment(undefined, packaged), expected)
})

async function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi setup ')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'app')
  const save = (path, text) => {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  save('package.json', JSON.stringify({ dependencies: { react: '^19' }, devDependencies: { vite: '^8' } }))
  save('vite.config.mjs', "import { writeFileSync } from 'node:fs'; writeFileSync('config-ran', 'yes'); export default {}")
  const { send } = await connectManager(t, dir, bundle)
  const { id } = await send('add', null, root)
  const check = () => send('check', id)
  const dependency = (name, version, base = 'node_modules') => {
    save(join(base, name, 'package.json'), JSON.stringify({ name, version }))
    save(join(base, name, 'index.js'), "throw Error('Dependency code must not run during setup.')")
  }
  return { root, save, send, id, check, dependency }
}

test('project setup reads installed versions without loading project code or installing packages', async t => {
  const { root, save, send, id, check, dependency } = await fixture(t)
  assert.deepEqual(await send('check', 'demo'), { ready: true, checks: [] })
  const pending = await check()
  assert.equal(pending.ready, false)
  assert.deepEqual(pending.checks.filter(row => row.status === 'error').map(row => row.label),
    ['React', 'Vite', 'TSX files', 'Stylesheet'])
  assert.equal(existsSync(join(root, 'node_modules')), false)
  await assert.rejects(send('start', id), /dependencies/)
  assert.equal((await send('state')).projects[1].id, id)

  // npm workspaces can have all dependencies in a parent directory.
  dependency('react', '19.2.0', '../node_modules')
  dependency('vite', '8.0.0', '../node_modules')
  dependency('tailwindcss', '4.1.7', '../node_modules')
  save('src/index.css', '@import "tailwindcss";')
  save('src/components/Badge.tsx', 'export const Badge = () => <span className="p-4">Test</span>')
  assert.deepEqual(await check(), { ready: true, git: { status: 'none' }, checks: [
    { label: 'React', status: 'ok', detail: '19.2.0' },
    { label: 'Vite', status: 'ok', detail: '8.0.0' },
    { label: 'Tailwind CSS', status: 'ok', detail: '4.1.7' },
    { label: 'TSX files', status: 'ok', detail: 'Found TSX under src/.' },
    { label: 'Stylesheet', status: 'ok', detail: 'src/index.css' },
  ] })
  dependency('react', '18.3.1')
  dependency('vite', '7.0.1')
  dependency('tailwindcss', '3.4.0')
  const changed = await check()
  assert.equal(changed.ready, true)
  assert.deepEqual(changed.checks.filter(row => row.status === 'warn').map(row => row.label),
    ['React', 'Vite', 'Tailwind CSS'])
  assert.match(changed.checks[0].detail, /18\.3\.1.*React 19/)
  assert.equal(existsSync(join(root, 'config-ran')), false)

  save('package.json', '{} invalid')
  assert.equal((await check()).ready, false)
  await assert.rejects(send('start', id), /package\.json/)
  renameSync(root, root + ' moved')
  assert.equal((await check()).ready, false)
  await assert.rejects(send('start', id), /Project folder is missing/)
})

test('project setup follows discovery exclusions, stylesheet precedence and custom settings', async t => {
  const { root, save, send, id, check, dependency } = await fixture(t)
  dependency('react', '19.3.1')
  dependency('vite', '8.4.2')
  save('src/__tests__/Only.tsx', '')
  save('src/Hidden.test.tsx', '')
  save('src/Hidden.stories.tsx', '')
  save('src/dist/Hidden.tsx', '')
  save('src/index.css', '@import "tailwindcss";')
  save('src/styles.css', '/* @import "tailwindcss"; */ body { color: red }')
  symlinkSync(join(root, 'src/__tests__/Only.tsx'), join(root, 'src/Linked.tsx'))
  const warnings = await check()
  assert.equal(warnings.ready, true)
  assert.deepEqual(warnings.checks.filter(row => row.status === 'warn').map(row => row.label),
    ['Tailwind CSS', 'TSX files', 'Stylesheet'])
  assert.match(warnings.checks.at(-1).detail, /src\/styles\.css/)
  await send('theme', id, 'css/theme.css')
  const missing = await check()
  assert.equal(missing.ready, false)
  assert.match(missing.checks.at(-1).detail, /css\/theme\.css.*Project settings/)
  mkdirSync(join(root, 'css'))
  symlinkSync(join(root, 'src/index.css'), join(root, 'css/theme.css'))
  assert.equal((await check()).ready, false)
  await assert.rejects(send('start', id), /Project settings/)
  assert.equal(existsSync(join(root, 'config-ran')), false)
  rmSync(join(root, 'css/theme.css'))
  save('css/theme.css', "@import 'tailwindcss';")
  assert.deepEqual((await check()).checks.at(-1), { label: 'Stylesheet', status: 'ok', detail: 'css/theme.css' })
  assert.equal((await check()).ready, true)
})

test('failed project setup keeps Sonora running with its real component history', { timeout: 60000 }, async t => {
  const { root, save, send, id, check, dependency } = await fixture(t)
  dependency('react', '19.3.1')
  dependency('vite', '8.4.2')
  save('src/Button.tsx', 'export const Button = () => <button className="p-4">Test</button>')
  save('src/index.css', '@import "tailwindcss";')
  assert.equal((await check()).ready, true)
  const { url } = await send('start', 'demo')
  rmSync(join(root, 'src/index.css'))
  await assert.rejects(send('start', id), /Project settings/)
  assert.equal((await send('state')).active, 'demo')
  assert.equal((await send('state')).url, url)
  assert.equal((await fetch(url)).status, 200)
  const rows = await send('library', 'demo')
  assert.equal(rows.find(row => row.key === 'PlayButton').count, 3)
  assert.equal(existsSync(join(root, 'config-ran')), false)
  await send('stop')
})
