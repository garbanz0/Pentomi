import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from '@playwright/test'

export function releaseInfo(plist = 'apps/mac/Info.plist') {
  const source = readFileSync(plist, 'utf8')
  const version = source.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([\d.]+)<\/string>/)?.[1]
  const build = source.match(/<key>CFBundleVersion<\/key>\s*<string>(\d+)<\/string>/)?.[1]
  if (!version || !build) throw Error('Missing Mac version or build number.')
  return { version, build }
}

// A previous notarised build can still be running while the next one is prepared.
export function betaBuildDir() {
  return resolve('dist', 'beta-build-' + releaseInfo().build)
}

export async function buildUI(dest) {
  mkdirSync(dest, { recursive: true })
  for (const item of ['app.css', 'index.html']) cpSync(join('apps/mac/ui', item), join(dest, item))
  for (const [name, font] of [['dm', 'dm-sans'], ['news', 'newsreader']]) {
    const dir = join('node_modules/@fontsource-variable', font)
    cpSync(join(dir, 'files', font + '-latin-wght-normal.woff2'), join(dest, name + '.woff2'))
  }
  await build({ entryPoints: ['apps/mac/ui/app.jsx'], bundle: true, minify: true, jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"', PENTOMI_RELEASE: JSON.stringify(releaseInfo()) },
    target: 'safari17', outfile: join(dest, 'app.js') })
}

// Draw the five tiles of Pentomi's P between two graduated clock rings.
export async function icon(dir) {
  mkdirSync(dir, { recursive: true })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const tiles = [[0,0],[1,0],[0,1],[1,1],[0,2]].map(([x,y], i) =>
      '<rect rx="26" x="' + x*158 + '" y="' + y*158 + '" width="139" height="139" opacity="' + [1,.62,.75,1,.55][i] + '"/>').join('')
    const marks = Array.from({length:60}, (_, i) =>
      '<path stroke-width="' + (i%5 ? 4 : 8) + '" transform="rotate(' + i*6 + ')" d="M0 -362 v' + (i%5 ? 12 : 32) + '"/>').join('')
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="100%" height="100%">' +
      '<defs><linearGradient x2=".5" y2="1" id="bg"><stop stop-color="#285740"/><stop offset="1" stop-color="#0b1916"/></linearGradient></defs>' +
      '<rect x="52" y="52" width="920" height="920" rx="216" fill="url(#bg)" stroke="#36674f" stroke-width="5"/>' +
      '<g transform="translate(512 512)" fill="none" stroke="#87fbb8"><circle r="393" stroke-width="7"/><circle r="381" stroke-width="2"/>' +
      marks + '</g><g fill="#a1ffca" transform="translate(407 283) skewX(-11)">' + tiles + '</g></svg>'
    await page.setContent('<style>body{margin:0}</style>' + svg)
    for (const n of [16,32,128,256,512]) for (const scale of [1,2]) {
      await page.setViewportSize({width:n*scale,height:n*scale})
      const file = 'icon_' + n + 'x' + n + (scale === 2 ? '@2x' : '') + '.png'
      writeFileSync(join(dir, file), await page.screenshot({omitBackground:true}))
    }
  } finally { await browser.close() }
}
