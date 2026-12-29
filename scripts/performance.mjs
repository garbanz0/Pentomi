import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { arch, cpus, tmpdir, totalmem } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { expect } from '@playwright/test'
import { connectManager } from '../apps/mac/probe.mjs'
import { harness } from '../tests/support/external.mjs'
import { gitAt } from '../tests/support/git.mjs'
import { populate } from '../tests/support/large-app.mjs'
import { distribution, measure, round, storage } from '../tests/support/measure-mac.mjs'

const { values } = parseArgs({ options: {
  bundle: { type: 'string' }, output: { type: 'string' }, git: { type: 'boolean' },
} })
if (process.platform !== 'darwin' || !values.bundle) {
  throw Error('On macOS run npm run perf:mac -- --bundle /path/to/Pentomi.app [--git] [--output report.json]')
}

// Populate a disposable repository in one Git process. The first eleven
// changes touch every station, then one component gets 360 more changes.
// The last commit is the same on-disk dashboard as the no-history workload.
const allStations = 11
const oneStation = 360
const firstDesign = 62
function seedHistory(app, focus) {
  const git = gitAt(app.root)
  git('init', '-q', '-b', 'main')
  const data = text => 'data ' + Buffer.byteLength(text) + '\n' + text + '\n'
  const file = (path, text) => 'M 100644 inline ' + path + '\n' + data(text)
  const stream = []
  const last = allStations + oneStation + 1
  for (let i = 1; i <= last; i++) {
    stream.push('commit refs/heads/main\ncommitter Weather <test@example.invalid> ' + (1700000000 + i * 60) +
      ' +0000\n' + data('Station design ' + i))
    if (i === 1) {
      for (const path of ['src/main.tsx', 'src/index.css', 'index.html', 'package.json', 'vite.config.ts']) {
        stream.push(file(path, app.read(path)))
      }
    }
    for (const entry of i <= allStations || i === last ? focus.stations : [focus]) {
      stream.push(file(entry.file, i === last ? entry.source : entry.update(firstDesign + i - 1)))
    }
    stream.push('\n')
  }
  gitAt(app.root, stream.join(''))('fast-import', '--quiet')
  git('read-tree', 'HEAD')
  git('diff', '--exit-code', 'HEAD', '--', 'src')
}

test('two-tab React workload in the packaged preview', { timeout: 240_000 }, async t => {
  const bundle = realpathSync(values.bundle)
  const { page: initial, create } = await harness(t)
  const app = create()
  const count = 300
  const focus = populate(app, count)
  if (values.git) seedHistory(app, focus)
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-perf-')))
  const manager = await connectManager(t, data, bundle)
  try {
    const { send } = manager
    const { id } = await send('add', null, app.root)
    const folder = join(data, id)
    const browser = initial.context().browser()
    const context = await browser.newContext({ colorScheme: 'light', reducedMotion: 'no-preference' })
    await initial.close()
    const session = await browser.newBrowserCDPSession()
    const { processInfo } = await session.send('SystemInfo.getProcessInfo')
    const roots = { server: manager.pid, browser: processInfo.find(p => p.type === 'browser').id }
    const tabs = [await context.newPage(), await context.newPage()]
    const [page] = tabs
    const errors = []
    for (const tab of tabs) {
      tab.setDefaultTimeout(15000)
      tab.on('pageerror', e => errors.push(e.message))
      await tab.setViewportSize({ width: 1280, height: 800 })
    }
    await tabs[1].emulateMedia({ colorScheme:'dark' })
    const report = {
      host: { macOS: execFileSync('sw_vers', ['-productVersion'], { encoding:'utf8' }).trim(),
        cpu: cpus()[0].model, arch: arch(), cores: cpus().length, memoryGiB: totalmem() / 2 ** 30,
        chromium: browser.version(), node: process.version },
      count, tabs: tabs.length, startupMs: {}, phases: {}, disk: {},
    }
    const run = async (phase, work, interval) => {
      const reading = await measure(roots, work, interval)
      report.phases[phase] = reading
      console.log(phase, JSON.stringify(reading))
    }
    const history = () => send('versions', id, { file: focus.file, key: focus.key })
    const imported = values.git ? allStations * count + oneStation : 0
    const earlier = values.git ? allStations + oneStation : 0
    if (values.git) {
      report.gitMs = {}
      const request = async (phase, action, payload) => {
        let reply
        await run(phase, async () => {
          const start = performance.now()
          reply = await send(action, id, payload)
          report.gitMs[phase] = round(performance.now() - start)
        }, 100)
        return reply
      }
      const scan = await request('scan', 'git-scan')
      const { head, commits, revisions, designs, components, limited, skipped } = scan
      report.git = { commits, revisions, designs, components, limited, skipped }
      assert.deepEqual(report.git, {
        commits: earlier + 1, revisions: imported + count + 1, designs: imported, components: count, limited: false, skipped: 0,
      })
      assert.deepEqual(await send('library', id), [])
      const status = await request('import', 'git-import', { head })
      assert.deepEqual(status, { head, branch:'main', imported, linked:0 })
      report.disk.imported = storage(folder)
      const rows = await history()
      assert.equal(rows.length, earlier + 1)
      assert.equal(rows[0].style, focus.style(0))
      assert.equal(rows.at(-1).style, focus.style(firstDesign))
      assert.equal(rows.at(-1).git.subject, 'Station design 1')
      const again = await request('rescan', 'git-scan')
      assert.equal(again.scope.pending, 0)
      assert.deepEqual(await request('retry', 'git-import', { head }), status)
      assert.deepEqual(await history(), rows)
      report.disk.retry = storage(folder)
      assert.equal(report.disk.retry.bytes, report.disk.imported.bytes)
      assert.equal(report.disk.retry.versions, report.disk.imported.versions)
    }
    const start = performance.now()
    const { url } = await send('start', id)
    report.startupMs.server = round(performance.now() - start)
    await expect.poll(async () => (await send('library', id)).length, { timeout:30000 }).toBe(count)
    report.startupMs.library = round(performance.now() - start)
    for (const [index, tab] of tabs.entries()) {
      await tab.goto(url)
      await expect(tab.locator('[data-pentomi-component]')).toHaveCount(count, { timeout:30000 })
      await expect(tab.getByRole('button', { name:'Inspect', exact:true })).toBeVisible()
      report.startupMs['tab' + (index + 1)] = round(performance.now() - start)
    }
    await page.bringToFront()
    const action = name => page.getByRole('button', { name, exact:true })
    const both = async changes => Promise.all(tabs.map(tab => tab.waitForFunction(changes =>
      changes.every(([key, style]) => document.querySelector('[data-pentomi-component="' + key + '"]')?.getAttribute('class') === style),
      changes, { polling: 25 }).then(handle => handle.dispose())))
    console.log('Startup ms', report.startupMs)
    report.disk.initial = storage(folder)
    assert.equal(report.disk.initial.versions, count + imported)
    await delay(1000)
    await run('idle', () => delay(8000))
    const click = performance.now()
    await action('Inspect').click()
    await expect(action('Select ' + focus.key)).toBeVisible()
    report.pickerMs = round(performance.now() - click)
    await run('picker', () => delay(8000))
    const select = performance.now()
    await action(focus.label).click()
    await expect(action('Browse history · ' + (earlier ? (earlier + 1) + ' versions' : '1 version'))).toBeVisible()
    report.dialMs = round(performance.now() - select)
    await delay(1000)
    await run('dial', () => delay(8000))

    // Every file is edited once. Measure how long it takes the last of both
    // tabs to render every edit in a wave. Don't count a partial update.
    const latencies = []
    await run('edits', async () => {
      for (let i = 0; i < count; i += 10) {
        const wave = focus.stations.slice(i, i + 10)
        const before = performance.now()
        for (const entry of wave) app.save(entry.file, entry.update(1))
        await both(wave.map(entry => [entry.key, entry.style(1)]))
        const elapsed = performance.now() - before
        latencies.push(elapsed)
        await delay(Math.max(0, 800 - elapsed))
      }
    })
    report.waveMs = distribution(latencies)
    await expect.poll(async () => (await send('library', id)).filter(row => row.count === 2 + (row.gitLinks || 0)).length).toBe(count)
    report.disk.edited = storage(folder)
    assert.equal(report.disk.edited.versions, 2 * count + imported)

    // The filesystem watcher may combine saves. Check the last style and
    // report how many intermediate writes actually made it to durable history.
    const burst = 60
    const final = burst + 1
    let lastWrite
    await run('burst', async () => {
      for (let revision = 2; revision <= final; revision++) {
        lastWrite = performance.now()
        app.save(focus.file, focus.update(revision))
        if (revision < final) await delay(25)
      }
      await both([[focus.key, focus.style(final)]])
      await expect.poll(async () => (await history())[0].style).toBe(focus.style(final))
      report.lastSaveMs = round(performance.now() - lastWrite)
    })
    const recorded = await history()
    const attempted = Array.from({ length: final + 1 }, (_, i) => focus.style(i))
    const saved = recorded.filter(row => !row.imported).map(row => row.style)
    assert.equal(new Set(attempted).size, attempted.length)
    assert.deepEqual(saved, attempted.filter(style => saved.includes(style)).reverse())
    report.burst = { written: burst, recorded: saved.length - 2 }
    const browse = action('Browse history · ' + recorded.length + ' versions')
    await expect(browse).toBeVisible()
    const target = values.git ? recorded.at(-1) : recorded[1]
    if (values.git) {
      const lookup = performance.now()
      await browse.click()
      const search = page.getByLabel('Search history')
      await expect(search).toBeVisible()
      report.openMs = round(performance.now() - lookup)
      const filter = performance.now()
      await search.fill(target.git.hash.slice(0, 12))
      const result = page.getByRole('button', { name:/^Preview version 1,/ })
      await expect(result).toBeVisible()
      report.searchMs = round(performance.now() - filter)
      const rewind = performance.now()
      await result.click()
      await expect(action(focus.label)).toHaveClass(target.style)
      await expect(tabs[1].getByRole('button', { name:focus.label, exact:true })).toHaveClass(focus.style(final))
      report.rewindMs = round(performance.now() - rewind)
    } else await page.keyboard.press('ArrowLeft')
    await action('Review restore').click()
    if (values.git) await expect(page.getByRole('region', { name:'Restore preview' })).toContainText(target.git.hash.slice(0, 8))
    const before = app.read(focus.file)
    assert.equal(before, focus.update(final))
    const restore = performance.now()
    await action('Confirm restore').click()
    await both([[focus.key, target.style]])
    assert.equal(app.read(focus.file), before.replace(focus.style(final), target.style))
    report.restoreMs = round(performance.now() - restore)
    await expect(action('Undo restore')).toBeVisible()
    report.disk.restored = storage(folder)
    assert.ok(report.disk.restored.recoveryBytes > 0)
    const undo = performance.now()
    await action('Undo restore').click()
    await both([[focus.key, focus.style(final)]])
    assert.equal(app.read(focus.file), before)
    report.undoMs = round(performance.now() - undo)
    await expect(action('Undo restore')).toBeHidden()
    await page.keyboard.press('Escape')
    await delay(1000)
    await run('settled', () => delay(8000))
    report.disk.settled = storage(folder)
    assert.equal(report.disk.settled.recoveryBytes, 0)
    assert.equal(report.disk.settled.versions, 2 * count + imported + report.burst.recorded + 2)
    assert.equal(report.disk.settled.imageBytes, 0)
    assert.deepEqual(errors, [])
    await Promise.all(tabs.map(tab => tab.close()))
    const stop = performance.now()
    await send('stop', id)
    await assert.rejects(fetch(url), error => error.cause?.code === 'ECONNREFUSED')
    report.stopMs = round(performance.now() - stop)
    report.disk.stopped = storage(folder)
    assert.equal(report.disk.stopped.versions, report.disk.settled.versions)
    if (values.git) {
      // The formerly current commit now matches a live baseline on each
      // timeline. A refresh must link those IDs, even in long timelines
      // with repeated styles. Subsequent scans must find nothing pending.
      const existing = (await history()).map(row => row.id)
      const { scope, head } = await send('git-scan', id)
      assert.equal(scope.pending, count)
      const linked = { head, branch:'main', imported, linked:count }
      assert.deepEqual(await send('git-import', id, { head }), linked)
      report.disk.refreshed = storage(folder)
      assert.equal(report.disk.refreshed.versions, report.disk.stopped.versions)
      const times = []
      await run('repeats', async () => {
        for (let i = 0; i < 8; i++) {
          const start = performance.now()
          assert.equal((await send('git-scan', id)).scope.pending, 0)
          assert.deepEqual(await send('git-import', id, { head }), linked)
          times.push(performance.now() - start)
        }
      }, 100)
      report.repeatMs = distribution(times)
      report.disk.repeated = storage(folder)
      assert.deepEqual((await history()).map(row => row.id), existing)
      assert.equal(report.disk.repeated.bytes, report.disk.refreshed.bytes)
      assert.equal(report.disk.repeated.versions, report.disk.refreshed.versions)
    }
    console.log('Report', JSON.stringify(report))
    if (values.output) {
      mkdirSync(dirname(values.output), { recursive:true })
      writeFileSync(values.output, JSON.stringify(report, null, 2) + '\n')
    }
  } finally {
    await manager.close()
    rmSync(data, { recursive: true, force: true })
  }
})
