import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, ArrowUpRight, Check, ChevronLeft, ChevronRight, ChevronsLeftRight, CircleAlert, Columns2, Copy, FolderOpen, GitBranch, Globe, ImageOff, Layers, LoaderCircle, Pencil, Pin, Play, RotateCcw, Search, Settings2, Square, SquareSplitHorizontal, Trash2, X } from 'lucide-react'
import { Dashboard, Dial, Sidebar, moveFocus } from './Dashboard'
import { CommitDetails, commitTime, hash, origin } from './CommitDetails'
import { GettingStarted } from './GettingStarted'
import { GitHistory, GitReview } from './GitHistory'
import { Modal } from './Modal'
import { SiteRecovery, SiteReview } from './SiteReview'
import { SiteVersions } from './SiteVersions'

const pending = new Map()
let sequence = 0
window.pentomiReceive = ({ request, result, error }) => {
  const job = pending.get(request)
  if (!job) return
  pending.delete(request)
  if (error) job.reject(Error(error))
  else job.resolve(result)
}
function ask(action, id, value) {
  const request = ++sequence
  return new Promise((resolve, reject) => {
    pending.set(request, { resolve, reject })
    window.webkit.messageHandlers.pentomi.postMessage({ request, action, id: id ?? null, value: value ?? null })
  })
}
const time = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })
const release = PENTOMI_RELEASE.version + ' (' + PENTOMI_RELEASE.build + ')'

function Feedback({ close }) {
  const [copied, copy] = useState(false)
  // This is all the data copied, including when a project is active or a startup error is showing.
  const template = [
    'Pentomi for Mac ' + release,
    'macOS and browser — ',
    'Sonora, React project or static site (stack versions only) — ',
    'What I tried — ',
    'What I expected — ',
    'First unexpected step — ',
    'Did your style saves appear in history? ',
    'If you tried Git, did you find an earlier design? ',
    'Did restore and undo work? ',
    'What would make this useful again? ',
  ].join('\n')
  return <Modal title="Beta feedback" close={close}>
    <p>Use these prompts for a public issue at github.com/garbanz0/Pentomi. Report security concerns privately. Leave out paths, code, commit details, logs and keys.</p>
    <pre className="feedback">{template}</pre>
    <div className="line">
      <button className="primary" onClick={async () => {
        await ask('copy', null, template)
        copy(true)
      }}><Copy/>Copy feedback template</button>
      <span className="sub" role="status">{copied ? 'Copied' : 'Nothing sent'}</span>
    </div>
  </Modal>
}

const siteNote = 'Pentomi records supported HTML and CSS styles locally. Rewind previews one element without editing files. To change a file, choose Review restore on the dial and confirm one declaration here.'

function Setup({ report, revision, recheck, project, review }) {
  const needsWork = report && !report.ready
  const vanilla = project.kind === 'vanilla'
  const setupNote = vanilla ?
    'Choose only the site’s public folder. Your browser runs its JavaScript, which can make network requests. ' + siteNote :
    'Start preview runs this project’s Vite config. Use a trusted copy. Save your edits before restoring a style to all matching uses.'
  return <section className="setup" aria-label="Project checks">
    <div className="line">
      <h2>{!report ? 'Checking project…' : needsWork ? 'Check your setup' : 'Ready to record'}</h2>
      <button className="plain" disabled={!report} onClick={recheck}><RotateCcw/>Check again</button>
    </div>
    {report && <>
      <ul>{report.checks.map(row => <li key={row.label} data-status={row.status}>
        {row.status === 'ok' ? <Check aria-label="Passed"/> : <CircleAlert aria-label={row.status === 'warn' ? 'Warning' : 'Fix required'}/>}
        <b>{row.label}</b><span>{row.detail}</span>
      </li>)}</ul>
      <p>{needsWork ? <>Resolve the highlighted issue, then check again.
        {!vanilla && ' Use Project settings to change the stylesheet.'}</> : setupNote}</p>
      {report.git && <GitHistory key={revision} repository={report.git} project={project} ask={ask} review={review}/>}
    </>}
  </section>
}

function CopyPreview({ url }) {
  const [done, set] = useState(false)
  return <button className="square" aria-label="Copy preview link" title={done ? 'Link copied' : 'Copy link to open in another browser'}
    onClick={async () => {
      await ask('copy', null, url)
      set(true)
      setTimeout(() => set(false), 1800)
    }}>{done ? <Check/> : <Copy/>}</button>
}
function variant(key) {
  const [,test,bit,helper] = key.split('#')
  if (!test) return ''
  const [prop, option] = test.split(/!?=/)
  const condition = option ? prop + ((bit === '1') !== test.includes('!=') ? ' = ' : ' ≠ ') + option
    : prop + (bit === '1' ? ' on' : ' off')
  return condition + (helper ? ' · ' + helper.split('.')[0] : '')
}

const commitDay = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

function searchText(version) {
  const { git, saved, style } = version
  const values = [style, origin(version), git?.hash, git?.author, git?.subject]
  for (const ms of new Set([saved, git?.date])) {
    if (ms == null) continue
    const date = new Date(ms)
    const local = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0')].join('-')
    values.push(local, commitTime.format(date), date.toLocaleDateString())
  }
  return values.join(' ').toLowerCase()
}

function Style({ title, version, other, side }) {
  const [copied, copy] = useState(false)
  const shared = new Set(other?.style.split(/\s+/))
  return <section className={'style ' + side}>
    <div className="line"><b>{title}</b>
      <time>{version.git ? (version.imported ? 'Committed ' : 'Saved ') + commitTime.format(version.saved) : time.format(version.saved)}</time>
      <button className="plain square" title="Copy classes" aria-label={'Copy ' + title} onClick={async () => {
        await ask('copy', null, version.style)
        copy(true)
        setTimeout(() => copy(false), 1600)
      }}>{copied ? <Check/> : <Copy/>}</button></div>
    {version.git && <CommitDetails version={version}/>}
    <code>{version.style ? version.style.split(/(\s+)/).map((token, i) => !other || !token.trim() || shared.has(token)
      ? token : <mark key={i}>{token}</mark>) : '(empty)'}</code>
  </section>
}

const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const pageSize = 3

function VersionSummary({ version, name }) {
  const { git, number, saved, style } = version
  const date = git?.date ?? saved
  return <span className="version-summary">
    <span className="row">
      <b>{name ? 'V' + number + ' · ' + name : 'Version ' + number}</b>
      <span className={git && 'accent'}>{origin(version)}</span>
      {git && <span className="path" title={git.hash}>{hash(git)}</span>}
      <time title={commitTime.format(date)}>{commitDay.format(date)}</time>
    </span>
    {git ? <span className="version-text">
      <bdi>{git.author || 'Unknown author'}</bdi> · <bdi>{git.subject || 'Untitled commit'}</bdi>
    </span> : <span className="version-text">{style || '(empty)'}</span>}
  </span>
}

// Decode only the two comparison images and the visible page of thumbnails.
// A corrupt or evicted preview must leave its underlying class history usable.
async function decodePreview({ id, image }) {
  if (!image?.startsWith('data:image/webp;base64,')) return [id, null]
  const img = new Image()
  img.src = image
  try {
    await img.decode()
    return [id, { src: image, width: img.naturalWidth, height: img.naturalHeight }]
  } catch {
    return [id, null]
  }
}

function Comparison({ pair, pictures, info, demo }) {
  const [split, setSplit] = useState(false)
  const [position, setPosition] = useState(50)
  const images = pair.map(v => info[v.id]?.kind && pictures[v.id])
  const ready = images.every(Boolean)
  const dividing = split && ready && pair.length === 2
  const width = Math.max(1, ...images.map(img => img?.width || 0))
  const height = Math.max(1, ...images.map(img => img?.height || 0))
  return <>
    <div className="line">
      <b>{pair.length > 1 ? 'Compare saves' : 'Saved preview'}</b>
      {pair.length > 1 && <div className="view-toggle" role="group" aria-label="Comparison layout">
        <button aria-pressed={!dividing} onClick={() => setSplit(false)}><Columns2/>Side by side</button>
        <button aria-pressed={dividing} disabled={!ready} onClick={() => { setPosition(50); setSplit(true) }}
          title={ready ? 'Drag to compare both saves' : 'Both versions need a preview'}><SquareSplitHorizontal/>Split view</button>
      </div>}
    </div>
    <div className={'comparison' + (dividing ? ' dividing' : '')} style={{'--divider':position + '%'}}>
      {images.some(Boolean) ? pair.map((v, i) => {
        const picture = images[i]
        // Size each image against the same bounding box, so the divider
        // reveals changes in proportions without stretching either image.
        return <div className="frame" key={v.id}>
          {picture ? <img src={picture.src} alt={'Version ' + v.number + ' preview'} draggable={false}
            style={{width:100 * picture.width / width + '%',height:100 * picture.height / height + '%',
              maxWidth:picture.width,maxHeight:picture.height}}/> : <span><ImageOff/>No preview saved</span>}
        </div>
      }) : <div className="empty-frame">
        <ImageOff/>
        <span>{demo ? 'Open Sonora in your browser and bring this component into view to capture a preview.' :
          'No previews saved. Open this component’s history in your browser, enable Save thumbnails and revisit the style with the dial.'}</span>
      </div>}
      {images.some(Boolean) && <div className="captions">{pair.map((v, i) => <span key={v.id}>
        V{v.number} · {!images[i] ? 'Unavailable' : info[v.id]?.kind === 'live' ? 'Live capture' : 'Recreated'}
      </span>)}</div>}
      {dividing && <>
        <div className="divider"><ChevronsLeftRight/></div>
        <input type="range" min="0" max="100" value={position} aria-label="Comparison divider"
          aria-valuetext={position + '% of version ' + pair[0].number + ', ' + (100-position) + '% of version ' + pair[1].number}
          onChange={e => setPosition(e.target.valueAsNumber)}/>
      </>}
    </div>
    {images.some(Boolean) && pair.some(v => info[v.id]?.kind === 'recreated') &&
      <p className="sub">Recreated previews apply earlier styles to a later render.</p>}
  </>
}

function Versions({ item, project, fail }) {
  const [all, setAll] = useState([])
  const [loadError, setLoadError] = useState('')
  const [retry, reload] = useState(0)
  const [from, setFrom] = useState(null)
  const [to, setTo] = useState(null)
  const [info, setInfo] = useState({})
  const [pictures, setPictures] = useState({})
  const [query, search] = useState('')
  const [pinned, setPinned] = useState(false)
  const [page, setPage] = useState(0)
  const [rename, setRename] = useState(null)
  const nameField = useRef(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  function gallery(op) {
    return ask('gallery', project.id, { file: item.file, key: item.key, op })
  }
  useEffect(() => {
    let stale = false
    setLoadError('')
    ask('versions', project.id, item).then(rows => {
      if (!stale) setAll(rows.map((v, i) => ({ ...v, number: rows.length - i })))
    }).catch(e => { if (!stale) setLoadError(e.message) })
    return () => { stale = true }
  }, [item.latest, item.count, item.gitLinks, project.id, retry])
  useEffect(() => {
    let stale = false
    gallery({ type:'list' }).then(rows => {
      if (!stale) setInfo(Object.fromEntries(rows.map(v => [v.id, v])))
    }).catch(e => { if (!stale) fail(e) })
    return () => { stale = true }
  }, [item.latest, item.count, item.revision, project.id])
  const before = all.find(v => v.id === from) || all[1] || all[0]
  const after = all.find(v => v.id === to) || all[0]
  const pair = !after ? [] : before === after ? [after] : [before, after]
  const hasGit = !!item.gitLinks
  const searching = hasGit && !!query.trim()
  const index = useMemo(() => searching ? all.map(searchText) : [], [all, searching])
  const filtered = useMemo(() => {
    if (!searching && !pinned) return all
    const words = searching ? query.trim().toLowerCase().split(/\s+/) : []
    return all.filter((v, i) => (!pinned || info[v.id]?.pinned) && words.every(word =>
      /^#\d+$/.test(word) ? word === '#' + v.number :
        index[i].includes(word) || info[v.id]?.name.toLowerCase().includes(word)))
  }, [all, index, info, pinned, query, searching])
  const last = Math.max(0, Math.ceil(filtered.length / pageSize) - 1)
  const current = Math.min(page, last)
  const start = current * pageSize
  const visible = filtered.slice(start, start + pageSize)
  if (!hasGit) visible.reverse()
  const ids = [...new Set([...pair, ...visible].filter(v => info[v.id]?.kind).map(v => v.id))].sort().join(',')
  useEffect(() => {
    let stale = false
    if (!ids) { setPictures({}); return }
    gallery({ type:'get', ids:ids.split(',').map(Number) }).then(rows => Promise.all(rows.map(decodePreview))).then(rows => {
      if (!stale) setPictures(Object.fromEntries(rows))
    }).catch(e => { if (!stale) { setPictures({}); fail(e) } })
    return () => { stale = true }
  }, [ids, item.revision, project.id])
  if (loadError) return <Problem message={loadError} retry={() => reload(n => n + 1)}/>
  if (!all.length) return <Loading>Loading versions…</Loading>
  async function edit(id, changes) {
    setSaving(true)
    setError('')
    try {
      const [updated] = await gallery({ type:'edit', id, ...changes })
      setInfo(current => ({ ...current, [id]: updated }))
      setRename(null)
    } catch (e) {
      if (rename) setError(e.message)
      else fail(e)
    } finally { setSaving(false) }
  }
  function options() {
    return all.map((v, i) => <option key={v.id} value={v.id}>
      {info[v.id]?.name ? 'V' + v.number + ' · ' + info[v.id].name : 'Version ' + v.number}{i === 0 ? ' · latest' : ''}
    </option>)
  }
  return <div className={'versions' + (hasGit ? ' git-versions' : '')}>
    <Comparison pair={pair} info={info} pictures={pictures} demo={project.demo}/>
    {all.length > 1 && <div className="pick">
      <select aria-label="Earlier version" value={before.id} onChange={e => setFrom(Number(e.target.value))}>{options()}</select>
      <ArrowRight/>
      <select aria-label="Later version" value={after.id} onChange={e => setTo(Number(e.target.value))}>{options()}</select>
    </div>}
    <div className="row strip-header">
      <b>{all.length} {all.length === 1 ? 'version' : 'versions'}</b>
      {hasGit && <label className="search">
        <Search/><input type="search" aria-label="Search versions" placeholder="Search versions"
          title="Search by commit, author, date, name, class or #number"
          value={query} onChange={e => { search(e.target.value); setPage(0) }}
          onKeyDown={e => { if (e.key === 'Escape') { search(''); setPage(0) } }}/>
      </label>}
      <button className="plain" aria-pressed={pinned} onClick={() => { setPinned(!pinned); setPage(0) }}><Pin/>Pinned only</button>
      {last > 0 && <>
        <button className="square" disabled={current === last} aria-label="Older saves"
          onClick={() => setPage(current + 1)}><ChevronLeft/></button>
        <button className="square" disabled={!start} aria-label="Newer saves"
          onClick={() => setPage(current - 1)}><ChevronRight/></button>
      </>}
    </div>
    <div className="strip">
      {visible.map(v => {
        const entry = info[v.id]
        const label = entry?.name || 'Version ' + v.number
        const description = v.git ? [label, origin(v), hash(v.git), commitTime.format(v.git.date),
          v.git.author, v.git.subject].join(' · ') : label
        const image = entry?.kind && pictures[v.id]
        return <div className="save" key={v.id} data-side={v === after ? 'right' : v === before ? 'left' : undefined}>
          <button className="choose" aria-label={'Compare version ' + v.number} aria-description={description}
            title={description + (v === all[0] ? ' · Compare with previous' : ' · Compare with latest')}
            onClick={() => { setFrom(v === all[0] ? null : v.id); setTo(null) }}>
            {image ? <span className="version-image">
              <img alt={entry.kind === 'live' ? 'Live capture' : 'Recreated preview'} draggable={false} src={image.src}/>
              {hasGit && <small>{entry.kind === 'live' ? 'Live' : 'Recreated'}</small>}
            </span> : <ImageOff/>}
            {hasGit ? <VersionSummary version={v} name={entry?.name}/> :
              <><b>{label}</b><time title={new Date(v.saved).toLocaleString()}>{shortDate.format(v.saved)}</time></>}
          </button>
          <button className="flag plain" disabled={saving} aria-label={'Pin version ' + v.number} aria-pressed={!!entry?.pinned}
            title={entry?.pinned ? 'Unpin' : 'Pin'} onClick={() => edit(v.id, { pinned:!entry?.pinned })}><Pin/></button>
          <button className="pencil plain" disabled={saving} aria-label={'Rename version ' + v.number} title="Rename"
            onClick={() => { setError(''); setRename({ ...v, name:entry?.name || '' }) }}><Pencil/></button>
        </div>
      })}
    </div>
    {!visible.length && (searching ? <p role="status">No matching versions. Try another search{pinned && ' or turn off Pinned only'}.</p> :
      <p>No pinned versions. Turn off Pinned only to see all saves.</p>)}
    {rename && <Modal title={'Rename version ' + rename.number} close={() => setRename(null)} nameField={nameField}>
      <form onSubmit={e => {e.preventDefault(); if (!saving) edit(rename.id, { name:rename.name.trim() })}}>
        <label>Version name<input maxLength={80} value={rename.name} ref={nameField}
          onChange={e => setRename({ ...rename, name:e.target.value })}/></label>
        {error ? <p role="alert">{error}</p> : <p>Leave the name blank to return to the version number.</p>}
        <div className="line">
          <button className="plain" type="button" onClick={() => setRename(null)}>Cancel</button>
          <button className="primary" disabled={saving}>Save name</button>
        </div>
      </form>
    </Modal>}
    {before !== after && <Style title={'Version ' + before.number} version={before} other={after} side="past"/>}
    <Style title={'Version ' + after.number} version={after} other={before} side="next"/>
    {all.length === 1 && <p>Save a change to this style to record the next version.</p>}
    {all.length > 1 && before === after && <p>Choose two different versions to compare their designs.</p>}
    {before !== after && before.style === after.style && <p>Both saves have the same classes.</p>}
    <p className="sub">To preview or restore, select this component with Inspect in your browser.</p>
  </div>
}
function Loading({ children }) {
  return <div className="center loading" role="status"><LoaderCircle className="spinner"/>{children}</div>
}

function Problem({ message, retry }) {
  return <section className="center problem">
    <CircleAlert/><h2>Couldn’t load history</h2>
    <p role="alert">{message}</p>
    <button onClick={retry}><RotateCcw/>Try again</button>
  </section>
}

function Library({ project, rows, fail, live }) {
  const vanilla = project.kind === 'vanilla'
  const findLabel = vanilla ? 'Find element' : 'Find component'
  const field = useRef()
  useEffect(() => {
    function find(event) {
      if (!event.metaKey || event.key.toLowerCase() !== 'f' || event.altKey || event.shiftKey ||
          document.querySelector('dialog[open]')) return
      event.preventDefault()
      field.current.focus()
      field.current.select()
    }
    window.addEventListener('keydown', find)
    return () => window.removeEventListener('keydown', find)
  }, [])
  const [query, search] = useState('')
  const key = item => vanilla ? JSON.stringify([item.file, item.key]) : item.file + ':' + item.key
  const name = item => vanilla ? item.label : item.key.split('#')[0]
  const path = item => vanilla ? [item.file, item.line, item.column].join(':') : item.file
  const [selected, choose] = useState(() => project.demo ? 'src/Player.tsx:PlayButton' :
    vanilla ? key(rows[0]) : '')
  const [limit, setLimit] = useState(100)
  const filter = query.trim().toLowerCase()
  const items = rows.filter(c => (vanilla ? name(c) + ' ' + path(c) :
    c.file + ':' + c.key + ' ' + variant(c.key)).toLowerCase().includes(filter))
  const item = items.find(c => key(c) === selected) || items[0]
  // One site-wide rule can add thousands of elements to a poll. Search the
  // full library but mount a small list and keep the selected element visible.
  const visible = vanilla ? items.slice(0, limit) : items
  if (vanilla && item && !visible.includes(item)) visible.push(item)
  const remaining = items.length - visible.length
  return <div className="library">
    <section className="list" aria-label={vanilla ? 'Elements' : 'Components'} onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        search('')
        field.current.focus()
      } else moveFocus(event)
    }}>
      <label className="search"><Search/><input type="search" placeholder={findLabel} aria-label={findLabel}
        ref={field} aria-keyshortcuts="Meta+f" title={findLabel + ' (⌘F)'}
        value={query} onChange={e => search(e.target.value)} /></label>
      {visible.map(c => <button className="entry" key={key(c)} aria-pressed={c===item} onClick={() => choose(key(c))}
        aria-label={vanilla ? name(c) + ' ' + path(c) : undefined}
        aria-description={vanilla ? c.count + (c.count === 1 ? ' version' : ' versions') : undefined}
        title={vanilla ? name(c) + ' · ' + path(c) : undefined}>
        {vanilla ? <Globe/> : <Layers/>}
        <span><b>{name(c)}</b>{vanilla ? <small className="site-location"><bdi dir="ltr">{path(c)}</bdi></small> :
          <small>{variant(c.key) || c.file.split('/').at(-1)}</small>}</span><em>{c.count}</em>
      </button>)}
      {remaining > 0 && <button className="site-more" onClick={() => setLimit(limit + 100)}>
        Show more elements
      </button>}
    </section>
    {!items.length && <section className="center empty">
      <Search/><h2>{vanilla ? 'No matching element' : 'No matching component'}</h2>
      <p>{vanilla ? 'Try another tag, class, ID or file.' : 'Try another name, file or style branch.'}</p>
      <button onClick={() => { search(''); field.current.focus() }}>Clear search<kbd>Esc</kbd></button>
    </section>}
    {item && <section className="detail" key={key(item)} aria-label={vanilla ? 'Style history' : undefined}>
      <h2>{name(item)}</h2>
      <div className="path">{path(item)}</div>
      {vanilla ? <SiteVersions item={item} id={project.id} ask={ask} live={live}/> : <>
        {variant(item.key) && <span className="branch">{variant(item.key)}</span>}
        <Versions item={item} project={project} fail={fail}/>
      </>}
    </section>}
  </div>
}
function App() {
  const [state, set] = useState({})
  const [selected, select] = useState()
  const [notice, show] = useState('')
  const [busy, wait] = useState('')
  const [history, list] = useState({})
  const [connected, showConnected] = useState()
  const [siteResult, setSiteResult] = useState()
  const [refreshKey, refresh] = useState(0)
  const [dismissedFailure, dismiss] = useState('')
  const main = useRef()
  const [modal, popup] = useState('')
  const [scan, setScan] = useState()
  const review = result => { setScan(result); popup('git') }
  const [edit, change] = useState('')
  const initialised = !!state.projects
  const [report, reportSetup] = useState()
  const [revision, refreshSetup] = useState(0)
  const [viewSetup, showSetup] = useState(false)
  useEffect(() => {
    if (initialised) window.webkit.messageHandlers.pentomi.postMessage({ action: 'rendered' })
  }, [initialised])
  const projects = state.projects || []
  const project = projects.find(p => p.id === selected)
  const vanilla = project?.kind === 'vanilla'
  const live = !!project && state.active === selected
  const active = projects.find(p => p.id === state.active)
  // A fresh proposal supersedes any stale-file notice from a previous try.
  const reviewToken = state.siteReview?.token
  useEffect(() => { if (reviewToken) show('') }, [reviewToken])
  const fail = error => show(error.message)
  const navigate = id => {
    showConnected(undefined)
    setSiteResult(undefined)
    show('')
    showSetup(false)
    select(id)
    main.current.focus()
    main.current.scrollTop = 0
  }
  const retry = () => { show(''); refresh(n => n + 1) }
  const close = () => { popup(''); change('') }
  const add = async () => {
    if (busy || document.querySelector('dialog[open]') || !initialised) return
    try {
      const p = await ask('choose')
      if (p) { set(await ask('state')); navigate(p.id); refreshSetup(n => n + 1) }
    } catch (error) { fail(error) }
  }
  useEffect(() => {
    window.pentomiChoose = add
    return () => { window.pentomiChoose = null }
  })
  // A native stop can happen while WebKit is hidden. Refresh when notified
  // and on visibility changes. Never overlap library polls or reuse demo rows.
  const historyKey = project?.demo ? (live ? state.url : undefined) : selected
  const current = historyKey && historyKey === history.key ? history : null
  const rows = current?.rows ?? []
  useEffect(() => {
    if (busy) return
    let stale = false
    let timer
    const update = () => refresh(n => n + 1)
    const visible = () => { if (!document.hidden) update() }
    async function poll() {
      try {
        const next = await ask('state')
        if (stale) return
        set(next)
        if (!next.failure) dismiss('')
        if (!next.active) showConnected(undefined)
        if (selected && historyKey &&
            (selected !== 'demo' || next.url === historyKey)) {
          try {
            const data = await ask('library', selected)
            if (!stale) list({ key:historyKey, rows:data })
          } catch (error) {
            if (!stale) list({ key:historyKey, error:error.message })
          }
        }
      } catch (error) { if (!stale) fail(error) }
      if (!stale) timer = setTimeout(() => { if (!document.hidden) poll() }, 2500)
    }
    poll()
    window.addEventListener('pentomi:refresh', update)
    window.addEventListener('focus', visible)
    document.addEventListener('visibilitychange', visible)
    return () => {
      stale = true
      clearTimeout(timer)
      window.removeEventListener('pentomi:refresh', update)
      window.removeEventListener('focus', visible)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [selected, historyKey, busy, refreshKey])
  useEffect(() => {
    reportSetup(undefined)
    if (!project || project.demo || live || !initialised) return
    let stale = false
    ask('check', selected).then(result => {
      if (!stale) reportSetup(result)
    }).catch(error => {
      if (!stale) reportSetup({ ready:false, checks:[{label:'Project', status:'error', detail:error.message}] })
    })
    return () => { stale = true }
  }, [selected, project?.id, project?.kind, project?.theme, project?.missing, live, revision, initialised])
  async function run(action, id = selected, value) {
    if (busy) return
    show('')
    wait(action === 'start' ? 'Starting preview…' : action === 'stop' ? 'Stopping preview…' : 'Working…')
    try {
      const result = await ask(action, id, value)
      if (result?.projects) set(result)
      if (action === 'site-confirm') setSiteResult(state.siteReview.action)
      if (action === 'guide') {
        if (value) navigate('demo')
        else main.current.focus()
      }
      if (action === 'forget') navigate(undefined)
      if (action === 'theme') { refreshSetup(v => v + 1); showSetup(true) }
      if (action === 'start') {
        navigate(id)
        if (state.guide?.enabled && result.guide?.stage === 'complete') showConnected(id)
        await ask('open', id)
      }
      close()
    } catch (error) {
      if (action === 'start') {
        if (id !== selected) navigate(id)
        refreshSetup(v => v + 1)
        showSetup(true)
      }
      fail(error)
    }
    finally { wait('') }
  }
  const start = id => {
    if (active && active.id !== id) popup('switch')
    else run('start', id)
  }
  const guide = state.guide
  const dismissGuide = () => run('guide', null, false)
  const message = notice || (state.failure !== dismissedFailure && state.failure)
  const pendingSite = active?.kind === 'vanilla' && !modal && state.siteReview
  const stoppedProject = project && !project.demo && !live
  const showChecks = stoppedProject && (viewSetup || !rows.length)
  return <>
    <Sidebar state={state} selected={selected} select={navigate} active={active} add={add} popup={popup} busy={!!busy}/>
    <main ref={main} tabIndex={-1} aria-label={project?.name || "Dashboard"}>
      {!initialised && (notice ? <Problem message={notice} retry={retry}/> : <Loading>Opening library…</Loading>)}
      {initialised && (!project ? <Dashboard projects={projects} select={navigate} active={active}
        url={state.url} busy={!!busy} run={run} add={add}/> :
      <div className="workspace" key={selected}>
        <header>
          <div className="line">
            <div><span className={'label' + (live ? ' accent' : '')} role="status">
              {live ? <><i className="live"/>Recording</> : project.demo ? 'Demo project' : project.missing ? 'Folder missing' :
                showChecks ? 'Project setup' : 'Saved history'}
            </span><h2 title={project.name}>{project.name}</h2></div>
            <div className="row">
              {!project.demo && !showChecks && <button disabled={!!busy} onClick={() => review()}><GitBranch/>Git history</button>}
              {stoppedProject && rows.length > 0 && <button onClick={() => showSetup(!viewSetup)}>
                {showChecks ? 'History' : report && !report.ready ? 'Check setup' : 'Setup'}</button>}
              {!project.demo && <button className={showChecks && !rows.length ? 'plain' : 'square plain'} title="Project settings" aria-label="Project settings"
                onClick={() => {show('');change(project.theme || '');popup('settings')}}><Settings2/>{showChecks && !rows.length && 'Project settings'}</button>}
              {live ? <><button disabled={!!busy} onClick={() => run('stop')}><Square/>Stop</button>
                <CopyPreview url={state.url}/>
                <button className="primary" disabled={!!busy} onClick={() => run('open')}>Open preview<ArrowUpRight/></button></>
              : <button className="primary" disabled={!!busy || project.missing || (!project.demo && !report?.ready)} onClick={() => start(project.id)}><Play/>Start preview</button>}
            </div>
          </div>
          <p className="path" title={project.root}>{project.demo ? 'Temporary music player · Stopping discards this demo’s history.' : project.root}</p>
        </header>
        <GettingStarted guide={guide} project={project} live={live} hasHistory={rows.length > 0} report={showChecks || report?.ready ? report : null}
          connected={live && connected === selected} finish={() => { showConnected(undefined); main.current.focus() }}
          dismiss={dismissGuide} add={add} busy={!!busy}/>
        {vanilla && live && state.siteWarning &&
          <div className="site-warning" role="status"><CircleAlert/>{state.siteWarning}</div>}
        {vanilla && live && <SiteRecovery undo={state.siteUndo} result={siteResult} busy={!!busy}
          dismiss={() => setSiteResult(undefined)}
          open={() => run('site-undo-review', selected, { id: state.siteUndo.id })}/>}
        {current?.error ? <Problem message={current.error} retry={retry}/> :
          historyKey && !current ? <Loading>Loading history…</Loading> :
          showChecks ? <Setup report={report} revision={revision} recheck={() => refreshSetup(v => v + 1)}
            project={project} review={review}/> :
          rows.length > 0 ? <Library key={selected} project={project} rows={rows} fail={fail} live={live}/> :
          vanilla ? <section className="center">
            <Globe/>
            <h2>Listening for saved styles</h2>
            <p>Save a style on an HTML element or in a local stylesheet to start its history.</p>
            <p className="sub">Reload the page with <kbd>⌘R</kbd>, then use Inspect to trace a style.</p>
          </section> :
          <section className="center">
          {project.demo ? <Dial/> : <Layers size={34}/>}
          <h2>{project.missing ? 'Folder unavailable' : live ? 'Listening for saved styles' : project.demo ? 'Try your first rewind' : 'Ready to record'}</h2>
          <p>{project.missing ? 'Use Add project to choose its new location.' : project.demo ? 'Start the preview, click Inspect and select the play button. Turn the ring anticlockwise to rewind.' :
            live ? 'Save a TSX component with a literal root className or a supported conditional.' :
            'Starting runs this project’s Vite config. Only open folders you trust. Save editor buffers before confirming a restore.'}</p>
          </section>}
      </div>)}
      {busy && !(pendingSite && live) && <div role="status" className="toast"><LoaderCircle className="spinner"/>{busy}</div>}
      {pendingSite && !live && !busy && !message && <div className="toast" role="status">
        <bdi>{active.name}</bdi>
        <button className="primary" onClick={() => navigate(active.id)}>
          {pendingSite.action === 'undo' ? 'Review undo' : 'Review restore'}
        </button>
      </div>}
      {initialised && !!message && !busy && !modal && !(pendingSite && live) && <div role="alert" className="toast error">
        <CircleAlert/><span>{message}</span>
        <button className="plain square" aria-label="Dismiss" onClick={() => { show(''); dismiss(state.failure) }}><X/></button>
      </div>}
    </main>
    {pendingSite && live && <SiteReview key={pendingSite.token} review={pendingSite} project={project}
      run={run} busy={!!busy} error={message}/>}
    {modal === 'git' && project && <GitReview key={project.id} project={project} initial={scan} live={live}
      ask={ask} stopped={set} close={close} changed={() => { showSetup(false); refresh(n => n + 1) }}/>}
    {modal === 'feedback' && <Feedback close={close}/>}
    {modal === 'help' && <Modal title="How it works" className="help" close={close}>
      <p><b>Open project</b> · Choose a trusted public site folder with index.html or a React 19 app with Vite 8, Tailwind 4 and its dependencies installed.</p>
      <p><b>Find a design</b> · Scan Git history to find styles in local commits. Or choose Start preview, save a style change and reload. Use ⌘F to search.</p>
      <p><b>Rewind</b> · Click Inspect and pick a component. For sites, choose Rewind on the element. Turn the ring or use ← and →. Hold Space to compare. Esc cancels.</p>
      <p><b>Save editor changes first.</b> Choose Review restore and check every match. A newer edit can pause undo.</p>
      <p><b>Static websites</b> · Confirm one CSS declaration in Pentomi. Shared rules affect every match. Choose Undo restore in the Mac app. Reload after each change.</p>
      <p><b>React projects</b> · Restore and undo TSX styles on the dial. Click the version count to search or pin. Enable ⌘P and sounds in the keyboard menu.</p>
      <p>Hide Pentomi with ⌘H to keep recording. Stop from the menu bar or close the window to quit.</p>
      <div className="line">
        {guide && <button disabled={!!busy} onClick={() => run('guide', null, !guide.enabled)}>
          {guide.enabled ? 'Dismiss walkthrough' : 'Show walkthrough'}
        </button>}
        <button disabled={!!busy} className="primary" onClick={() => {close(); navigate('demo')}}>Explore Sonora <ArrowRight/></button>
      </div>
    </Modal>}
    {modal === 'about' && <Modal title="Pentomi" close={close}>
      <p>Open source beta · {release} · Apple silicon</p>
      <p>Source and licence at github.com/garbanz0/Pentomi. See Pentomi-Notices.txt in the app’s Resources folder for credits.</p>
      <p>History stays in ~/.pentomi. React recovery points include the complete source file. Website recovery stores the changed bytes and review details. Removing a project from the list keeps its history.</p>
      <p>Pentomi records styles locally. Connected apps can make their own network requests.</p>
    </Modal>}
    {modal === 'switch' && <Modal title="Switch preview?" close={close}>
      <p>{active ? 'This stops ' + active.name + ' and starts ' + project.name + '.' : 'Start ' + project.name + '?'} {active?.demo && 'Stopping clears the temporary demo and its history.'}</p>
      <div className="line">
        <button className="plain" onClick={close}>Cancel</button>
        <button className="primary" onClick={() => { close(); run('start') }}>Switch preview</button>
      </div>
    </Modal>}
    {modal === 'settings' && <Modal title="Project settings" close={close}>
      <p className="path">{project.root}</p>
      <button onClick={() => run('reveal')}><FolderOpen/>Show in Finder</button>
      {!vanilla && <label>Tailwind stylesheet<input disabled={live} value={edit} onChange={e => change(e.target.value)} placeholder="Automatic · src/styles.css or src/index.css"/></label>}
      <p>{live ? 'Stop the preview to change these settings.' :
        'Removing the project keeps its files and history on this Mac.'}</p>
      {notice && <p role="alert">{notice}</p>}
      <div className="line">
        <button className="plain" disabled={live || !!busy} onClick={() => run('forget')}><Trash2/>Remove from list</button>
        {vanilla ? <button className="primary" onClick={close}>Done</button> :
          <button className="primary" disabled={live || !!busy} onClick={() => run('theme', selected, edit)}>Save settings</button>}
      </div>
    </Modal>}
  </>
}
createRoot(document.getElementById('root')).render(<App/>)
