import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

test('the built player ships without the Pentomi client, styles or source markers', () => {
  const dist = 'apps/playground/dist'
  const files = readdirSync(dist, { recursive: true }).filter(file => /\.(html|css|m?js|map)$/.test(file))
  assert.ok(files.includes('index.html') && files.some(file => file.endsWith('.js')))
  for (const file of files) {
    assert.doesNotMatch(readFileSync(join(dist, file), 'utf8'), /pentomi|src\/Player\.tsx/i, file)
  }
})
