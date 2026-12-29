// Generate separate modules, not 300 instances of one component. Every source
// passes through discovery, Vite's module graph and React Fast Refresh.
function station(index) {
  const id = String(index + 1).padStart(3, '0')
  const key = 'Station' + id
  const label = 'Station ' + id
  const file = 'src/components/' + key + '.tsx'
  const names = ['Harbour', 'Ridge', 'Highland', 'Meadow', 'Estuary', 'Woodland']
  const temperature = 9 + (index * 7) % 15
  const points = Array.from({ length: 16 }, (_, i) =>
    i * 8 + ',' + Math.round(19 + 9 * Math.sin(index + i / 2) + 6 * Math.cos(index - i * 1.9))).join(' ')
  function color(revision, scheme) {
    if (index !== 0 && revision === 0) return scheme === 'dark' ? '#202b32' : '#ffffff'
    const light = ['#b7ebda', '#ffd3a8', '#c9d8ff', '#f9c3cc']
    const dark = ['#154941', '#553418', '#253d69', '#583044']
    return (scheme === 'dark' ? dark : light)[revision % light.length]
  }
  function style(revision) {
    if (index !== 0 && revision === 0) return 'station bg-white dark:bg-[#202b32] rounded-2xl'
    return 'station bg-[' + color(revision, 'light') + '] dark:bg-[' + color(revision, 'dark') + '] ' +
      (revision % 2 ? 'rounded-md' : 'rounded-2xl') + ' gap-[' + (8 + revision % 17) + 'px]'
  }
  function update(revision) {
    return `export function ${key}({ select }: { select: (id: string) => void }) {
  return <button className="${style(revision)}" aria-label="${label}" onClick={() => select('${label}')}>
    <small>${label} · ${names[index % names.length]}</small>
    <span>${temperature}°<svg aria-hidden="true" viewBox="0 0 120 40"><polyline points="${points}" /></svg></span>
    <small>Humidity ${45 + index % 43}%</small>
  </button>
}
`
  }
  return { key, label, file, style, color, update, source: update(0) }
}

export function populate(app, count = 300) {
  const stations = Array.from({ length: count }, (_, index) => station(index))
  app.save('package.json', JSON.stringify({ type: 'module', dependencies: { react: '19', vite: '8' } }))
  for (const entry of stations) app.save(entry.file, entry.source)
  app.save('src/index.css', `@import "tailwindcss";
    body { color: #162b35; background: #edf1f3; font: 500 14px system-ui }
    @media (prefers-color-scheme: dark) { body { color: #edf5f3; background: #10181d } }
    main { width: min(1120px, 92%); margin: auto; padding: 88px 0 40px }
    header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; margin-bottom: 28px; gap: 8px }
    h1 { font-size: 28px; font-weight: 640; letter-spacing: -0.04em }
    section { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(238px,100%),1fr)); gap: 18px }
    .station { padding: 21px; display: grid; text-align: left; cursor: pointer }
    small { font: 12px ui-monospace, monospace; opacity: .85 }
    span { display: flex; align-items: center; justify-content: space-between; font-size: 34px; letter-spacing: -1px }
    svg { width: 52%; stroke: currentColor; fill: none; stroke-width: 2 }
  `)
  app.save('src/main.tsx', `import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import './index.css'
${stations.map(({ key }) => "import { " + key + " } from './components/" + key + "'").join('\n')}
function Weather() {
  const [selected, select] = useState('All stations')
  return <main>
    <header><h1>Weather stations</h1><output>{selected} · ${count} online</output></header>
    <section>${stations.map(({ key }) => '<' + key + ' select={select}/>').join('\n')}</section>
  </main>
}
createRoot(document.getElementById('app')!).render(<Weather/>)
`)
  return { ...stations[0], stations }
}
