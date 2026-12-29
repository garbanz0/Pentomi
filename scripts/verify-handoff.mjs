import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pipeline } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { betaGuide } from './beta-guide.mjs'
import { betaBuildDir } from './mac-ui.mjs'
import { verifyBeta } from './verify-beta.mjs'
import { prepareGitHandoff } from '../tests/handoff-git.mjs'

const [input, expected] = process.argv.slice(2)
if (process.argv.length !== 4 || !/\.(dmg|zip)$/i.test(input) || !/^[a-f\d]{64}$/i.test(expected)) {
  throw Error('Usage: node scripts/verify-handoff.mjs <path.dmg|zip> <hex-sha256>')
}
const source = resolve(input)
const name = basename(source)
const dmg = /\.dmg$/i.test(name)
const bytes = statSync(source).size
assert.ok(bytes > 0 && statSync(source).isFile(), 'Expected a nonempty archive.')
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'Pentomi handoff ')))
const file = join(temp, name)
const volume = join(temp, 'Installer')
const guide = join(volume, 'Start Here.html')
const guideUrl = pathToFileURL(guide).href
const applications = join(temp, 'Applications')
const app = join(applications, 'Pentomi.app')

async function download() {
  const route = '/' + randomUUID()
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== route) return res.writeHead(404).end()
    res.writeHead(200, {
      'Cache-Control': 'no-store', 'Content-Length': bytes, 'Content-Type': 'application/octet-stream',
      'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name),
    })
    pipeline(createReadStream(source), res, error => { if (error) console.error(error.message) })
  })
  let browser
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    browser = await chromium.launch()
    const page = await browser.newPage({ acceptDownloads: true })
    const url = 'http://127.0.0.1:' + server.address().port + route
    await page.setContent('<a href="' + url + '">Download Pentomi</a>')
    const [item] = await Promise.all([page.waitForEvent('download'), page.getByRole('link').click()])
    assert.equal(item.suggestedFilename(), name)
    await item.saveAs(file)
    assert.equal(statSync(file).size, bytes)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk)
    assert.equal(hash.digest('hex'), expected.toLowerCase())
    console.log('Chromium verified', name, bytes, 'bytes, SHA-256', expected)
  } finally {
    server.close()
    server.closeAllConnections()
    await browser?.close()
  }
}

function mounted() {
  const entry = lstatSync(volume, { throwIfNoEntry: false })
  return !!entry && entry.dev !== statSync(temp).dev
}

async function install(page) {
  mkdirSync(volume)
  let html
  try {
    if (dmg) {
      execFileSync('/usr/bin/hdiutil', ['verify', '-quiet', file])
      execFileSync('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', volume, file])
      assert.ok(mounted(), 'The disk image did not mount in the temporary folder.')
    } else {
      execFileSync('/usr/bin/ditto', ['-x', '-k', file, volume])
    }
    const visible = readdirSync(volume).filter(entry => !entry.startsWith('.')).sort()
    const contents = ['Pentomi.app', 'Start Here.html']
    if (dmg || visible.includes('Applications')) {
      assert.equal(readlinkSync(join(volume, 'Applications')), '/Applications')
      contents.unshift('Applications')
    }
    assert.deepEqual(visible, contents)
    assert.ok(lstatSync(guide).isFile())
    html = readFileSync(guide)
    await page.goto(guideUrl)
    await expect(page.getByRole('radio', { name: /version 3$/ })).toBeChecked()
    const bundle = join(volume, 'Pentomi.app')
    assert.ok(lstatSync(bundle).isDirectory())
    mkdirSync(applications)
    execFileSync('/usr/bin/ditto', [bundle, app])
  } finally {
    // Also check for a partial mount after an unsuccessful attach.
    if (dmg && mounted()) execFileSync('/usr/bin/hdiutil', ['detach', volume])
  }
  assert.ok(!mounted(), 'Eject the installer before running the installed copy.')
  return html
}

async function checkInstaller() {
  const browser = await chromium.launch()
  try {
    // Keep the same tab open across the eject, just as the guide instructs.
    const page = await browser.newPage({ offline: true, javaScriptEnabled: false, reducedMotion: 'reduce' })
    const requests = []
    page.on('request', request => requests.push(request.url()))
    const html = await install(page)
    const release = verifyBeta(app)
    if (dmg) {
      assert.equal(name, `Pentomi-${release.version}-beta.${release.build}-arm64.dmg`)
      const accepted = join(betaBuildDir(), 'notarised/Pentomi.app')
      execFileSync('/usr/bin/diff', ['-qr', accepted, app], { stdio: 'inherit' })
      console.log('The installed app matches the accepted export.')
    }
    const expectedGuide = betaGuide({ ...release, developerID: true })
    assert.ok(html.equals(Buffer.from(expectedGuide)), 'The installer guide differs from the reviewed guide for this build.')
    const choice = version => page.getByRole('radio', { name: new RegExp('version ' + version + '$') })
    for (const version of [2, 1]) {
      await choice(version + 1).press('ArrowLeft')
      await expect(choice(version)).toBeChecked()
    }
    const images = await page.locator('img').all()
    assert.ok(images.length >= 3)
    for (const image of images) {
      assert.ok(await image.evaluate(img => img.complete && img.naturalWidth > 0))
    }
    for (const section of ['install', 'sonora', 'website', 'project', 'git', 'feedback']) {
      await page.locator(`nav a[href="#${section}"]`).click()
      await expect(page.locator('#' + section)).toBeInViewport()
    }
    assert.deepEqual(requests, [guideUrl])
    console.log('The shipped guide matches the verified app and works offline after eject.')
  } finally {
    await browser.close()
  }
}

const verify = () => execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
try {
  // The project and its history must exist before the download starts.
  const verifyGitHandoff = prepareGitHandoff(temp)
  await download()
  await checkInstaller()
  const env = { ...process.env, PENTOMI_DATA_DIR: join(temp, 'Fresh library') }
  const result = execFileSync(join(app, 'Contents/MacOS/Pentomi'), ['--verify-launch'], {
    cwd: applications, env: { ...env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, timeout: 20000, encoding: 'utf8',
  })
  assert.match(result, /Pentomi native interface ready/)
  console.log('Installed app launched after eject. Testing the bundled runtime.')
  await verifyGitHandoff(app)
  // The native menu harness instruments a separate copy of this installation.
  execFileSync(process.execPath, ['tests/mac-menu.mjs', app], { stdio: 'inherit' })
  const desktop = readdirSync('tests').filter(path => /^desktop.*\.test\.mjs$/.test(path)).sort()
  assert.ok(desktop.length)
  execFileSync(process.execPath, ['--test', '--test-concurrency=1', ...desktop.map(path => join('tests', path)),
    'tests/mac-ui.test.mjs', 'tests/shared-safety.test.mjs', 'tests/beta-guide.test.mjs'], {
    stdio: 'inherit', env: { ...env, PENTOMI_TEST_BUNDLE: app },
  })
  verify()
  console.log('Installed copy passed. Its signature still verifies.')
} finally {
  if (mounted()) console.error('Installer still mounted. Preserving temporary files at', temp)
  else rmSync(temp, { recursive: true, force: true })
}
