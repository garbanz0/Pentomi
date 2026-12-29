import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { expect } from '@playwright/test'
import { attachInterface, connectManager } from '../apps/mac/probe.mjs'
import { buildUI, releaseInfo } from '../scripts/mac-ui.mjs'
import { harness } from './support/external.mjs'
import { fixture, gitAt } from './support/git.mjs'

// Build the same working tree with and without Pentomi. Compare every emitted
// byte, including CSS for utilities seen only while previewing an old commit.
function production(app, data, plugin, privateValues) {
  const out = join(data, plugin ? 'connected' : 'baseline')
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { build } from 'vite'
    const plugins = process.argv[2] ? [(await import(process.argv[2])).pentomi()] : []
    await build({ plugins, build: { outDir: process.argv[1] }, logLevel: 'error' })
  `, out, plugin ? pathToFileURL(plugin).href : ''], {
    cwd: app.root, env: { ...process.env, PENTOMI_DATA_DIR: data }, timeout: 30000,
  })
  const files = readdirSync(out, { recursive: true, withFileTypes: true }).filter(file => file.isFile())
  const contents = {}
  for (const file of files) {
    const path = join(file.parentPath, file.name)
    const bytes = readFileSync(path)
    const name = relative(out, path)
    for (const value of privateValues) {
      assert.ok(!name.includes(value) && !bytes.includes(value), 'Production included private project data.')
    }
    assert.ok(!/pentomi/i.test(bytes.toString()), 'Production included Pentomi code or markers.')
    contents[name] = createHash('sha256').update(bytes).digest('hex')
  }
  assert.ok(contents['index.html'] && files.some(f => f.name.endsWith('.js')) && files.some(f => f.name.endsWith('.css')))
  return contents
}

test('imported Git history stays out of feedback and production while an older design is on screen',
  { timeout: 90000 }, async t => {
    const { page, create, action, versions } = await harness(t)
    const app = create()
    const { root } = fixture(t)
    const bundle = process.env.PENTOMI_TEST_BUNDLE
    const { send } = await connectManager(t, root, bundle)
    const file = 'src/components/OrchidBadge.tsx'
    const source = (style, label) => `// InternalOrchidNote
export function OrchidBadge() {
  return <button className="${style}">${label}</button>
}`
    app.save('package.json', JSON.stringify({ type: 'module', dependencies: { react: '19', vite: '8' } }))
    app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
      import { OrchidBadge } from './components/OrchidBadge'
      import './index.css'
      createRoot(document.getElementById('app')).render(<OrchidBadge />)`)
    const branch = 'feature/secret-orchid'
    const author = 'OrchidAuthor'
    const subject = 'OrchidSubject'
    const email = 'orchid@example.invalid'
    const body = 'OrchidBody'
    const retired = 'OrchidRetired'
    const historic = 'p-4 bg-[#ad4802]'
    const current = 'p-6 bg-black'
    const label = 'Reserve a place'
    const git = gitAt(app.root)
    git('init', '-q', '-b', branch)
    app.save(file, source(historic, retired))
    git('add', 'src')
    git('commit', '-qm', subject, '--author', `${author} <${email}>`, '-m', body)
    const head = git('rev-parse', 'HEAD')
    app.save(file, source(current, label))
    const project = await send('add', null, app.root)
    const { id, name } = project
    const privateValues = [app.root, project.root, name, id, root, file, 'InternalOrchidNote', retired,
      'ad4802', author, subject, email, body, branch, head.slice(0, 8), git('show', '-s', '--format=%ct')]
    const baseline = production(app, root, null, privateValues)
    await send('git-scan', id)
    assert.deepEqual(await send('git-import', id, { head }), { branch, head, imported: 1, linked: 0 })
    await page.goto((await send('start', id)).url)
    await action('Inspect').click()
    await action(label).click()
    await versions('2 versions', 15000)
    await page.keyboard.press('ArrowLeft')
    await expect(action(label)).toHaveCSS('background-color', 'rgb(173, 72, 2)')
    await action('Review restore').click()
    const review = page.getByRole('region', { name: 'Restore preview' })
    for (const value of [file, author, subject, head.slice(0, 8)]) await expect(review).toContainText(value)

    const ui = bundle ? join(bundle, 'Contents/Resources/ui') : join(root, 'ui')
    if (!bundle) await buildUI(ui)
    const mac = await page.context().browser().newPage()
    const copies = []
    await attachInterface(mac, async (action, id, value) => {
      if (action !== 'copy') return send(action, id, value)
      copies.push({ id, value })
      return true
    })
    await mac.goto(pathToFileURL(join(ui, 'index.html')).href)
    await mac.getByRole('main').getByRole('button', { name, exact: true }).click()
    for (const value of [author, subject, head.slice(0, 8), historic]) await expect(mac.locator('.past')).toContainText(value)
    await mac.getByRole('button', { name: 'Beta feedback' }).click()
    const dialog = mac.getByRole('dialog', { name: 'Beta feedback' })
    const template = await dialog.locator('pre').textContent()
    const { version, build } = releaseInfo()
    assert.equal(template.split('\n')[0], `Pentomi for Mac ${version} (${build})`)
    const feedback = await dialog.textContent()
    await dialog.getByRole('button', { name: 'Copy feedback template' }).click()
    await expect(dialog.getByText('Copied')).toBeVisible()
    assert.deepEqual(copies, [{ id: null, value: template }])
    for (const value of [...privateValues, 'OrchidBadge', current, label]) {
      assert.ok(!feedback.includes(value), 'Feedback included private project data.')
    }
    const runtime = bundle ? join(bundle, 'Contents/Resources/runtime') : resolve('.')
    const plugin = join(runtime, 'packages/vite-plugin/src/index.ts')
    assert.deepEqual(production(app, root, plugin, privateValues), baseline)
    assert.equal(app.read(file), source(current, label))
    await mac.close()
    await page.goto('about:blank')
    await send('stop', id)
  })
