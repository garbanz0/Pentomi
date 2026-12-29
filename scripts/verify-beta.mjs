import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { betaBuildDir, releaseInfo } from './mac-ui.mjs'

function plist(input) {
  return JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'], { input }))
}

// Inspect the app that will actually reach the user, including the nested
// executables. A valid ad hoc signature alone is insufficient for a download.
export function verifyBeta(app, notarised = true) {
  const contents = join(realpathSync(app), 'Contents')
  const dir = join(contents, 'Frameworks')
  const resources = join(contents, 'Resources')
  assert.deepEqual(readFileSync(join(resources, 'Pentomi-LICENSE')), readFileSync('LICENSE'))
  assert.deepEqual(readFileSync(join(resources, 'Pentomi-SOURCE.md')), readFileSync('NOTICE.md'))
  const release = JSON.parse(readFileSync(join(resources, 'runtime/apps/mac/release.json')))
  assert.deepEqual(release, { channel: 'beta' })
  const version = releaseInfo(join(contents, 'Info.plist'))
  assert.deepEqual(version, releaseInfo(), 'The packaged version and checkout differ.')
  const node = join(contents, 'MacOS/node')
  const nodeEntitlements = plist(readFileSync('apps/mac/node.entitlements'))
  const signatures = [app, node, join(contents,'MacOS/pentomi-engine')]
  const bindings = new Set()
  for (const file of readdirSync(contents, { recursive: true })) {
    const path = join(contents, file)
    assert.ok(!/(^|\/)(commerce|\.env(\..*)?|\.git|\.pentomi|.*\.(p8|p12|pem|key|sqlite3?|mobileprovision))($|\/)/.test(file),
      'Unexpected private file in app: ' + file)
    const info = lstatSync(path)
    assert.ok(!info.isSymbolicLink(), 'Unexpected link: ' + file)
    if (file.endsWith('/pentomi-native.cjs')) {
      const loader = readFileSync(path, 'utf8').match(/^module.exports = require\("([.\w/-]+)"\)\n$/)
      assert.ok(loader && loader[1].startsWith('../'))
      const resolved = realpathSync(resolve(dirname(path), loader[1]))
      assert.ok(resolved.startsWith(dir + '/') && resolved.endsWith('.node'))
      bindings.add(resolved)
    } else if (info.isFile()) {
      if (file.endsWith('.node')) {
        assert.ok(file.startsWith('Frameworks/'))
        signatures.push(path)
      }
      assert.ok(!readFileSync(path).includes(homedir() + '/'), 'Build machine home path in ' + file)
    }
  }
  assert.equal(bindings.size, 4, 'Review the packaged native dependencies.')
  assert.deepEqual(new Set(signatures.slice(3)), bindings)
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  let team = process.env.PENTOMI_TEAM_ID
  let publisher
  for (const path of signatures) {
    const signature = spawnSync('/usr/bin/codesign', ['-dvvvv', path], { encoding: 'utf8' })
    assert.equal(signature.status, 0)
    const details = signature.stderr
    const issuer = details.match(/^TeamIdentifier=([A-Z0-9]{10})$/m)?.[1]
    assert.ok(issuer && details.includes('Authority=Developer ID Application: '), 'Missing Developer ID on ' + path)
    team ??= issuer
    publisher ??= details.match(/^Authority=Developer ID Application: (.+) \([A-Z0-9]{10}\)$/m)?.[1]
    assert.ok(publisher, 'Expected a Developer ID publisher')
    assert.equal(issuer, team, 'Unexpected signing team')
    assert.match(details, /^Timestamp=/m)
    assert.match(details, /flags=.*\(runtime\)/)
    const entitlements = execFileSync('/usr/bin/codesign', ['-d', '--entitlements', '-', '--xml', path],
      { stdio: ['ignore', 'pipe', 'pipe'] })
    assert.deepEqual(entitlements.length ? plist(entitlements) : {}, path === node ? nodeEntitlements : {},
      'Unexpected entitlements on ' + path)
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', path])
  }
  if (notarised) {
    execFileSync('xcrun', ['stapler', 'validate', app])
    execFileSync('/usr/bin/syspolicy_check', ['distribution', app], { stdio: 'inherit' })
    execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', app])
  }
  console.log('Verified the free beta, four native bindings and seven hardened Developer ID signatures.')
  return { ...version, publisher }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const before = process.argv.includes('--before-submission')
  verifyBeta(join(betaBuildDir(), before ? 'cloud-export' : 'notarised', 'Pentomi.app'), !before)
}
