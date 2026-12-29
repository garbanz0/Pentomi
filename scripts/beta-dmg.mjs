import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { betaGuide } from './beta-guide.mjs'
import { betaBuildDir } from './mac-ui.mjs'
import { verifyBeta } from './verify-beta.mjs'

// The disk image carries the stapled application unchanged. Only the app
// is Developer ID signed when Xcode manages the signing key in the cloud.
const app = join(betaBuildDir(), 'notarised/Pentomi.app')
const release = verifyBeta(app)
const name = 'Pentomi-' + release.version + '-beta.' + release.build + '-arm64.dmg'
const output = resolve('dist/release')
mkdirSync(output, { recursive: true })
if (existsSync(join(output, name)) || existsSync(join(output, name + '.sha256'))) {
  throw Error('A disk image or receipt already exists for this build. Preserve it before repackaging.')
}
const stage = mkdtempSync(join(betaBuildDir(), 'disk-'))
try {
  const disk = join(stage, 'contents')
  mkdirSync(disk)
  execFileSync('/bin/cp', ['-cR', app, join(disk,'Pentomi.app')])
  symlinkSync('/Applications', join(disk, 'Applications'))
  copyFileSync('scripts/beta-layout.dsstore', join(disk, '.DS_Store'))
  const guide = betaGuide({ ...release, developerID: true })
  writeFileSync(join(disk, 'Start Here.html'), guide)
  const image = join(stage, name)
  execFileSync('/usr/bin/hdiutil', ['create', '-srcfolder', disk, '-fs', 'HFS+', '-format', 'UDZO',
    '-volname', 'Pentomi Beta', image], { stdio: 'inherit' })
  execFileSync('/usr/bin/hdiutil', ['verify', '-quiet', image])
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(image)) hash.update(chunk)
  const receipt = hash.digest('hex') + '  ' + name + '\n'
  renameSync(image, join(output, name))
  writeFileSync(join(output, name + '.sha256'), receipt)
  writeFileSync(join(output, 'Start Here.html'), guide)
  console.log(receipt.trimEnd())
} finally {
  rmSync(stage, { recursive: true, force: true })
}
