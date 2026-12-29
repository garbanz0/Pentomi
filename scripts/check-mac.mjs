import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { parseArgs } from 'node:util'
import assert from 'node:assert/strict'

const { values: { archive } } = parseArgs({ options: {
  archive: { type: 'string' },
} })
const edition = { channel: 'beta' }
const zip = resolve(archive ?? 'dist/Pentomi-' + edition.channel + '-arm64.zip')
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'Pentomi archive ')))
const app = join(temp, 'Pentomi.app')
const verify = () => execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
try {
  execFileSync('/usr/bin/ditto', ['-x', '-k', zip, temp])
  verify()
  const resources = join(app, 'Contents/Resources')
  const files = readdirSync(resources, { recursive:true })
  for (const [source, name] of [['LICENSE', 'Pentomi-LICENSE'], ['NOTICE.md', 'Pentomi-SOURCE.md']]) {
    assert.deepEqual(readFileSync(join(resources, name)), readFileSync(source))
  }
  const notices = readFileSync(join(resources, 'Pentomi-Notices.txt'), 'utf8')
  assert.match(notices, /github.com\/parcel-bundler\/lightningcss\/tree\/v[\d.]+/)
  assert.doesNotMatch(readFileSync(join(resources, 'ui/app.js'), 'utf8'), /Buy a licence|Unlock Pentomi/)
  assert.ok(!files.some(f => /(^|\/)(commerce|\.env(\..*)?|\.git|\.pentomi|.*\.(pem|sqlite3))($|\/)/.test(f)))
  assert.deepEqual(JSON.parse(readFileSync(join(resources,'runtime/apps/mac/release.json'))), edition)
  const launch = execFileSync(join(app, 'Contents/MacOS/Pentomi'), ['--verify-launch'], {
    env: { ...process.env, PENTOMI_DATA_DIR:join(temp, 'empty library') }, encoding:'utf8', timeout:20000,
  })
  assert.match(launch, /Pentomi native interface ready/)
  execFileSync(process.execPath, ['tests/mac-menu.mjs', app], { stdio: 'inherit' })
  const desktop = readdirSync('tests').filter(name => /^desktop.*\.test\.mjs$/.test(name))
    .sort().map(name => join('tests', name))
  execFileSync(process.execPath, ['--test', '--test-concurrency=1', ...desktop,
    'tests/mac-ui.test.mjs', 'tests/shared-safety.test.mjs', 'tests/beta-guide.test.mjs'], {
    stdio:'inherit', env:{...process.env, PENTOMI_TEST_BUNDLE:app},
  })
  verify()
  console.log('The extracted Mac ' + edition.channel + ' build passed. Its signature still verifies.')
} finally {
  rmSync(temp, {recursive:true, force:true})
}
