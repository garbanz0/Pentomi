import { parseArgs } from 'node:util'
import { startProject } from './project.ts'

const usage = `npm run connect -- <app-directory> [--target src/Card.tsx:Card ...] [--theme src/styles.css] [--port 5176]

Start a trusted local React project with its Vite config and Pentomi.
Discover TSX components under src/ or restrict selection with one --target per component.
Uses src/styles.css or src/index.css unless you specify --theme.
Confirming a restore edits the selected project's source. Save editor buffers first.`

async function run() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      target: { type: 'string', multiple: true },
      theme: { type: 'string' },
      port: { type: 'string', default: '5176' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) return console.log(usage)
  if (positionals.length !== 1) throw new Error(usage)
  if (!/^\d+$/.test(values.port) || Number(values.port) > 65535) throw new Error('Choose a port from 0 to 65535.')
  const server = await startProject(positionals[0], values.target ?? [], values.theme, Number(values.port))
  if (!values.target) console.log('[Pentomi] Discovering components under src/.')
  console.log(`[Pentomi] Restores edit shared component definitions in ${server.config.root}`)
  server.printUrls()
}

run().catch(error => {
  console.error('[Pentomi]', error.message)
  process.exitCode = 1
})
