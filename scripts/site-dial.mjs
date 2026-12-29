// Rebuild the static example from the same artwork and turn handling as the inspector.
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'

const result = await build({
  stdin: {
    contents: 'export {engrave} from "./packages/vite-plugin/src/client/engraving.ts"; export {startTurn,STEP} from "./packages/vite-plugin/src/client/turn.ts"',
    resolveDir: process.cwd(),
  },
  format: 'iife', bundle: true, globalName: 'PentomiDial', write: false,
})
const code = result.outputFiles[0].text
if (process.argv.includes('--check')) {
  assert.equal(readFileSync('site/dial.js', 'utf8'), code, 'Rebuild the site dial with node scripts/site-dial.mjs')
} else {
  writeFileSync('site/dial.js', code)
}
