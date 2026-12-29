import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { projectTargets } from '../../scripts/project.ts'

test('the connector groups file and component pairs and rejects unknown or unsafe targets', t => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'pentomi-connect-')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'app')
  mkdirSync(root)
  const source = `
    export function Hero() { return <section className="hero" /> }
    export function Details() { return <div className="details" /> }
    export function Button() { return <button className={style} /> }
  `
  writeFileSync(join(root, 'Landing.tsx'), source)
  writeFileSync(join(temp, 'Other.tsx'), source)
  symlinkSync(join(temp, 'Other.tsx'), join(root, 'Linked.tsx'))
  const hero = 'Landing.tsx:Hero'
  assert.deepEqual(projectTargets(root, [hero, './' + hero, 'Landing.tsx:Details']), {
    'Landing.tsx': ['Hero', 'Details'],
  })
  assert.equal(projectTargets(root, []), undefined)
  for (const spec of ['Landing.tsx', 'Landing.tsx:a', hero + ':Other', '../Other.tsx:Hero', '/Other.tsx:Hero']) {
    assert.throws(() => projectTargets(root, [hero, spec]), /Invalid target/)
  }
  for (const spec of ['Linked.tsx:Hero', 'Missing.tsx:Hero']) {
    assert.throws(() => projectTargets(root, [spec]), /existing/)
  }
  for (const spec of ['Landing.tsx:Button', 'Landing.tsx:Unknown']) {
    assert.throws(() => projectTargets(root, [spec]), /literal className/)
  }
})
