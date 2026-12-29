import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ArrowUpRight, ChevronRight, CircleHelp, Folder, FolderOpen, FolderX, History, LayoutDashboard, Info, MessageSquareText, MousePointer2, Play, Plus, RotateCcw, Search, Square } from 'lucide-react'
import { engrave } from '../../../packages/vite-plugin/src/client/engraving'

function Logo() {
  return <svg width="26" height="29" viewBox="0 0 26 29" aria-hidden="true">
    <g transform="translate(5 1) skewX(-11)" fill="currentColor">
      {[[0,0],[10,0],[0,10],[10,10],[0,20]].map(([x,y], i) =>
        <rect key={i} x={x} y={y} width="8.5" height="8.5" rx="1.9" opacity={[1,.55,.7,1,.46][i]}/>)}
    </g></svg>
}
export function Dial({ project = false, start, busy }) {
  const holder = useRef(null)
  useEffect(() => {
    const plates = engrave(154, 70, 380, 760)
    holder.current.replaceChildren(...Object.values(plates))
  }, [])
  return <div className={project ? 'dial tracing' : 'dial'}>
    <div ref={holder}/>
    {project ? <span><Logo/></span> : start ?
      <button disabled={busy} aria-label="Start Sonora demo" title="Try Sonora" onClick={start}>
        <Play fill="currentColor" strokeWidth={1}/>
      </button> : <span><Play fill="currentColor" strokeWidth={1}/></span>}
    <i/><i/><i/>
  </div>
}
// Arrow keys move focus without starting a preview or changing the selection.
export function moveFocus(event) {
  const { key, currentTarget, target } = event
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key) ||
      event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return
  const buttons = [...currentTarget.querySelectorAll('button:not(:disabled)')]
  if (!buttons.length) return
  const i = buttons.indexOf(target)
  if (i === -1 && (key === 'Home' || key === 'End')) return
  event.preventDefault()
  const next = key === 'Home' ? 0 : key === 'End' ? buttons.length - 1 :
    key === 'ArrowDown' ? (i + 1) % buttons.length : (i < 1 ? buttons.length : i) - 1
  buttons[next].focus()
}

export function Sidebar({ state, selected, select, active, add, popup, busy }) {
  const projects = state.projects?.filter(p => !p.demo) ?? []
  return <nav aria-label="Pentomi">
    <div className="brand"><Logo/>Pentomi</div>
    {state.projects && <>
      <div className="shortcuts" onKeyDown={moveFocus}>
        <button disabled={busy} aria-current={!selected} onClick={() => select(undefined)}>
          <LayoutDashboard/>Dashboard
        </button>
        <button disabled={busy} aria-label="Sonora" aria-current={selected === 'demo'} onClick={() => select('demo')}>
          <Play/>Sonora<small>Demo</small>
        </button>
      </div>
      <div className="line"><span className="label">Projects</span>
        {!!projects.length && <button aria-label="Add project" title="Add project (⌘O)" className="plain square" disabled={busy} onClick={add}><Plus/></button>}
      </div>
      <div className="projects" onKeyDown={moveFocus}>
        {projects.map(p => <button key={p.id} title={p.root} aria-label={p.name} aria-description={p.root}
          aria-current={selected === p.id} disabled={busy} onClick={() => select(p.id)}>
          {p.missing ? <FolderX className="warning"/> : <Folder/>}<span>{p.name}</span>
          {p.missing && <small>Missing</small>}
        </button>)}
        {!projects.length && <button aria-label="Add project" onClick={add} disabled={busy} className="first-project">
          <FolderOpen/>Add a folder<kbd>⌘O</kbd>
        </button>}
      </div>
    </>}
    <div className="bottom">
      {active && <button className="session" disabled={busy} onClick={() => select(active.id)}
        title={'Show ' + active.name}>
        <i className="live"/><span><span className="label">Recording</span><b>{active.name}</b></span><ChevronRight/>
      </button>}
      <button onClick={() => popup('help')}><CircleHelp/>How it works</button>
      {state.projects && <button onClick={() => popup('feedback')}><MessageSquareText/>Beta feedback</button>}
      {state.projects && <button onClick={() => popup('about')}><Info/>Beta {PENTOMI_RELEASE.version}</button>}
    </div>
  </nav>
}

function Welcome({ start, add, busy }) {
  return <div className="welcome">
    <div className="intro">
      <div className="lead">
        <span className="label accent">Component history</span>
        <h1>Rewind<br/>a <em>design.</em></h1>
        <p>Try three designs in Sonora or open your own React app or HTML site.</p>
        <div className="row">
          <button className="primary large" disabled={busy} onClick={start}>Try Sonora <ArrowRight/></button>
          <button className="plain large" disabled={busy} onClick={add} title="Open a React project or a website with index.html"><FolderOpen/>Open project</button>
        </div>
      </div>
      <Dial start={start} busy={busy}/>
    </div>
    <div className="steps">
      <div><MousePointer2/><b>Pick a component</b><p>Click Inspect in your browser, then select the play button.</p></div>
      <div><History/><b>Turn the dial</b><p>Drag the ring to rewind. Hold Space to compare with the latest save.</p></div>
      <div><RotateCcw/><b>Review and restore</b><p>Check the code change first. In Sonora, you can undo it on the dial.</p></div>
    </div>
  </div>
}

const day = new Intl.DateTimeFormat(undefined, { day:'numeric', month:'short', year:'numeric' })
const clock = new Intl.DateTimeFormat(undefined, { hour:'numeric', minute:'2-digit' })
function opened(ms) {
  if (!Number.isSafeInteger(ms) || ms < 1 || ms > 8.64e15) return null
  const date = new Date(ms)
  const today = day.format(date) === day.format(new Date())
  return <time dateTime={date.toISOString()} title={date.toLocaleString()}>
    {today ? 'Today, ' + clock.format(date) : day.format(date)}
  </time>
}

function Recents({ projects, select, active, busy }) {
  const [query, search] = useState('')
  const matches = projects.filter(p => p.root.toLowerCase().includes(query.trim().toLowerCase()))
  return <section className="recents" aria-label="Recent projects" onKeyDown={moveFocus}>
    <div className="line">
      <h2>Recent projects</h2>
      {(projects.length > 5 || query) ? <label className="search">
        <Search/><input type="search" placeholder="Find project" aria-label="Find project" value={query}
          onChange={e => search(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') search('') }}/>
      </label> : projects.length > 0 && <small>Last opened</small>}
    </div>
    {!projects.length && <p>Open a React project or a website with index.html to record styles.</p>}
    {!!projects.length && !matches.length && <p>No matching project. Try another name or folder.</p>}
    {matches.map(project => <button key={project.id} className="recent" onClick={() => select(project.id)}
      disabled={busy} aria-label={project.name} aria-description={project.root} title={project.root}>
      <span className="folder">{project.missing ? <FolderX className="warning"/> : <Folder/>}</span>
      <span className="identity"><b>{project.name}</b><span className="path">{project.root}</span></span>
      {project.missing ? <span className="warning">Folder missing</span> :
        active?.id === project.id ? <span className="accent">Recording</span> : opened(project.lastOpened)}
      <ChevronRight/>
    </button>)}
  </section>
}

export function Dashboard({ projects, select, active, url, busy, run, add }) {
  const recent = projects.filter(p => !p.demo)
  const start = () => run('start', 'demo')
  if (!active && !recent.length) return <Welcome start={start} add={add} busy={busy}/>
  // A saved port means this folder has already launched successfully. A
  // resumed preview still needs an explicit start and the usual project checks.
  const featured = active || recent.find(p => p.port && !p.missing)
  const vanilla = featured?.kind === 'vanilla'
  return <div className="dashboard">
    <div className="line">
      <h1>Dashboard</h1>
      <button className="primary" aria-label="Open project" disabled={busy} onClick={add}><FolderOpen/>Open project<kbd>⌘O</kbd></button>
    </div>
    <section className={'feature' + (featured ? ' resume' : '')}>
      {featured ? <>
        <Dial project/>
        <span className="label accent" role="status">{active ? <><i className="live"/>Recording</> : 'Resume project'}</span>
        <h2 title={featured.name}>{featured.name}</h2>
        <p className="path" title={featured.root}>{url || featured.root}</p>
        <div className="row">
          <button disabled={busy} onClick={() => select(featured.id)}>
            <History/>View history
          </button>
          {active ? <>
            <button disabled={busy} onClick={() => run('open', active.id)}>Open preview<ArrowUpRight/></button>
            <button disabled={busy} onClick={() => run('stop', active.id)}
              title={active.demo ? 'Stopping clears Sonora’s temporary history.' : 'Stop recording'}><Square/>Stop</button>
          </> : <button disabled={busy} onClick={() => run('start', featured.id)}
            title={vanilla ? 'Record styles and run site scripts in the browser' : 'Start with this project’s Vite configuration'}><Play/>Start preview</button>}
        </div>
      </> : <>
        <Dial start={start} busy={busy}/>
        <span className="label accent">Sonora demo</span>
        <h2>Rewind a <em>design.</em></h2>
        <p>Explore three saves in a temporary React player.</p>
        <button disabled={busy} onClick={start}>Try Sonora<ArrowRight/></button>
      </>}
    </section>
    <Recents projects={recent} select={select} active={active} busy={busy}/>
  </div>
}
