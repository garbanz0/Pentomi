import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, ChevronRight, GitBranch, HardDrive, LoaderCircle, RotateCcw, Search, Trash2 } from 'lucide-react'
import { Modal } from './Modal'

const missing = {
  none: 'No Git repository found.',
  empty: 'No commits on this branch yet.',
  unavailable: 'Git history is unavailable.',
}
const componentReasons = {
  paths: 'Renamed, deleted or linked files',
  gaps: 'Revisions before a gap in file or component history',
  unreadable: 'Current files Pentomi couldn’t read',
  invalid: 'Files with invalid TSX',
  unsupported: 'Unsupported component styles',
  ambiguous: 'Components with ambiguous references',
  changed: 'Components, tags, conditions or class helpers that no longer match',
  unsafe: 'Styles that conflict with the current conditional branches',
  duplicate: 'Consecutive repeats, including matches with the current style',
}
const siteReasons = {
  paths: componentReasons.paths,
  gaps: 'Gaps in page, stylesheet or element history',
  unreadable: 'Pages or stylesheets unreadable or missing from Git',
  invalid: 'Incomplete or invalid HTML or CSS',
  unsupported: 'Pages without supported direct styles',
  ambiguous: 'Elements that can’t be identified reliably across edits',
  changed: 'Element paths, tags or labels that no longer match',
  duplicate: componentReasons.duplicate,
}
const date = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
})
const count = (n, label) => n + ' ' + label + (n === 1 ? '' : 's')

function ScanDetails({ result, vanilla }) {
  const [open, show] = useState('')
  const details = useRef()
  const reasons = vanilla ? siteReasons : componentReasons
  const skipped = Object.keys(reasons).filter(key => result.exclusions[key] > 0)
  useEffect(() => {
    if (open) details.current.scrollIntoView({ block: 'nearest' })
  }, [open])
  const toggle = (id, label) => <button aria-controls={id} aria-expanded={open === id}
    onClick={() => show(open === id ? '' : id)}><ChevronRight/>{label}</button>
  return <div className="git-details" ref={details}>
    {skipped.length > 0 && toggle('git-skipped', 'What was skipped')}
    {result.recent.length > 0 && toggle('git-recent', 'Recent changes')}
    <dl id="git-skipped" hidden={open !== 'git-skipped'}>
      {skipped.map(key => <div key={key}>
        <dt>{reasons[key]}</dt><dd>{result.exclusions[key]}</dd>
      </div>)}
    </dl>
    <ol id="git-recent" role="list" hidden={open !== 'git-recent'}>
      {result.recent.map(commit => <li key={commit.hash}>
        <span className="path" title={commit.hash}>{commit.hash.slice(0, 8)}</span>
        <time dateTime={new Date(commit.date).toISOString()}>{date.format(commit.date)}</time>
        <span>{count(commit.files, vanilla ? 'site file' : 'TSX file')}</span>
      </li>)}
    </ol>
  </div>
}

const phases = {
  scanning: 'Scanning local commits…',
  stopping: 'Stopping preview…',
  checking: 'Checking the branch and your saved files…',
  cancelling: 'Cancelling…',
  saving: 'Saving designs on this Mac…',
  removing: 'Removing imported designs…',
}

// A cancellation request races the end of the read-only phase. Only
// the original operation tells us whether it was cancelled or committed.
function useGitTask(ask, id) {
  const [phase, setPhase] = useState('')
  const [error, fail] = useState('')
  const current = useRef()
  const cancellable = phase === 'scanning' || phase === 'checking'
  useEffect(() => {
    const task = current.current
    if (phase !== 'checking') return
    let timer
    let stale = false
    async function poll() {
      const step = await ask('git-progress', id).catch(() => null)
      if (stale || task !== current.current) return
      if (step === 'saving') setPhase(step)
      else timer = setTimeout(poll, 200)
    }
    timer = setTimeout(poll, 200)
    return () => { stale = true; clearTimeout(timer) }
  }, [phase, id, ask])
  async function run(step, operation) {
    if (current.current) return
    current.current = {}
    setPhase(step)
    fail('')
    try { await operation(setPhase) }
    catch (error) { fail(error.message) }
    finally { current.current = null; setPhase('') }
  }
  async function cancel() {
    if (!cancellable) return
    const task = current.current
    setPhase('cancelling')
    const accepted = await ask('git-cancel', id).catch(() => false)
    if (!accepted && current.current === task && phase === 'checking') setPhase('saving')
  }
  const progress = phase && <div className="line git-progress">
    <span className="row" role="status"><LoaderCircle className="spinner"/>{phases[phase]}</span>
    {cancellable && <button onClick={cancel}>{phase === 'scanning' ? 'Cancel scan' : 'Cancel import'}</button>}
  </div>
  return { run, progress, error, fail }
}

function Reference({ repo }) {
  const name = repo.branch || 'Detached HEAD'
  return <div className="row git-ref">
    <GitBranch className="accent"/><bdi title={name}>{name}</bdi>
    <span className="path" title={repo.head}>{repo.head.slice(0, 8)}</span>
  </div>
}

function Limits({ result }) {
  return <>
    {(result.limited || result.skipped > 0) && <p className="warning">Partial scan
      {result.limited && ' · Scan limit reached'}{result.skipped > 0 && ' · ' + count(result.skipped, 'revision') + ' skipped'}</p>}
    {result.shallow && <p>Shallow clone · Only locally available commits are included.</p>}
  </>
}

function summary(result, vanilla) {
  return result.designs ? count(result.designs, 'recoverable design') + ' across ' + count(result.components, vanilla ? 'element' : 'component')
    : 'No recoverable designs found'
}

export function GitHistory({ repository, project, ask, review }) {
  const { id } = project
  const vanilla = project.kind === 'vanilla'
  const [result, set] = useState()
  const { run, progress, error } = useGitTask(ask, id)
  const area = useRef()
  useEffect(() => {
    if (result || error) area.current.scrollIntoView({ block: 'nearest' })
  }, [result, error])
  if (repository.status !== 'ready') return <section aria-label="Git history" className="git-empty">
    <GitBranch/><p>{missing[repository.status]} Recording new saves works without Git.</p>
  </section>
  const check = () => run('scanning', async () => {
    set(undefined)
    set(await ask('git-scan', id))
  })
  return <section className="git-history" aria-label="Git history" ref={area}>
    <div className="line">
      <div className="row"><b>Git history</b><Reference repo={result || repository}/></div>
      {!progress && <button onClick={check}>
        {result ? <RotateCcw/> : <Search/>}Scan Git history
      </button>}
    </div>
    {progress || <div role="status" aria-atomic="true">
      {error ? <p className="warning">{error}</p> : result ? <>
        <p><b>{summary(result, vanilla)}</b> · No designs are imported until you confirm.</p>
        <p>{result.revisions ? count(result.revisions, 'revision') + ' across ' + count(result.files, vanilla ? 'site file' : 'TSX file')
          : vanilla ? 'No matching HTML or CSS revisions found' : 'No matching TSX revisions found'} · {count(result.commits, 'commit')} scanned</p>
      </> : <p>{vanilla ? 'Find earlier HTML and CSS styles in up to 500 local commits.' :
        'Find earlier styles in local commits.'} Scanning leaves your files and library unchanged.</p>}
      <Limits result={result || repository}/>
    </div>}
    {result && <div className="git-options">
      <ScanDetails result={result} vanilla={vanilla}/>
      {!!result.designs && <button className="primary" onClick={() => { review(result); set(undefined) }}>
        Review import<ArrowRight/></button>}
    </div>}
  </section>
}

function storage(bytes) {
  const mb = bytes >= 1024 * 1024
  return (bytes / (mb ? 1024 * 1024 : 1024)).toLocaleString(undefined, { maximumFractionDigits: 1 }) + (mb ? ' MB' : ' KB')
}

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
function Scope({ result, stored, vanilla }) {
  const { earliest, latest, components, omitted, pending, bytes, compatible } = result.scope
  const first = earliest == null ? null : day.format(earliest)
  const last = latest == null ? null : day.format(latest)
  return <>
    <div className="line git-scope">
      <b>{summary(result, vanilla)}</b>
      {compatible && pending > 0 && <span className="row"><HardDrive/>About {storage(bytes)}</span>}
    </div>
    {result.designs > 0 && <>
      <div className="git-range" aria-label="Design dates">
        <span>{first}</span><i/>{first !== last && <span>{last}</span>}
      </div>
      <dl className="git-components" aria-label={vanilla ? 'Matched elements' : 'Matched components'} tabIndex={components.length > 2 ? 0 : undefined}>
        {components.map(({ name, designs }, index) => <div key={index}>
          <dt><bdi>{name}</bdi></dt><dd>{count(designs, 'design')}</dd>
        </div>)}
        {omitted > 0 && <div><dt>And {count(omitted, vanilla ? 'more element' : 'more component')}</dt></div>}
      </dl>
    </>}
    <Limits result={result}/>
    <ScanDetails result={result} vanilla={vanilla}/>
    {result.scope.gap ? <p role="alert"><b>Gap in element history</b><br/>
      An element may have been replaced. Your previous import is unchanged.
      Review the saved versions before removing the import to start over.</p>
      : !compatible ? <p role="alert"><b>Different Git history</b><br/>
      The previous import came from <bdi>{stored?.branch || 'detached HEAD'}</bdi> at {stored?.head.slice(0, 8)}.
      Use the same branch with that commit in its last 500 commits, or remove the import to start over.</p>
      : !pending ? <p>{stored ? 'No new designs to import. Your previous import is unchanged.' :
        vanilla ? 'Only earlier styles that match current elements can be imported.' :
          'Only earlier changes to supported component styles can be imported.'}</p>
      : <div className="git-note">
        {stored && <p><b>{count(pending, 'new design')}</b> to add or link to existing saves.</p>}
        <p>Pentomi saves styles, commit IDs, dates, author names and subjects on this Mac.
          Matching saves are linked. Your files and Git history stay unchanged.
          {vanilla && ' Site scripts can read saved styles during preview.'}</p>
      </div>}
  </>
}

function Imported({ stored, hideRef }) {
  return <div className="git-stored">
    <p><b>{count(stored.imported, 'imported design')}</b> · {count(stored.linked, 'linked save')}</p>
    {!hideRef && <Reference repo={stored}/>}
  </div>
}

export function GitReview({ project, initial, live, ask, stopped, changed, close }) {
  const { id } = project
  const vanilla = project.kind === 'vanilla'
  const [repo, setRepo] = useState(initial)
  const [result, set] = useState(initial)
  const [stored, save] = useState()
  const [remove, setRemove] = useState(false)
  const [done, finish] = useState('')
  const { run, progress, error, fail } = useGitTask(ask, id)

  useEffect(() => {
    let stale = false
    Promise.all([ask('git-status', id), initial || ask('check', id).then(report => report.git)])
      .then(([status, checkout]) => {
        if (!stale) { save(status); setRepo(checkout) }
      }).catch(error => { if (!stale) fail(error.message) })
    return () => { stale = true }
  }, [id, initial, ask])

  const scan = () => run('scanning', async () => {
    set(undefined)
    const summary = await ask('git-scan', id)
    save(await ask('git-status', id))
    setRepo(summary)
    set(summary)
  })
  const apply = () => run(live ? 'stopping' : remove ? 'removing' : 'checking', async step => {
    const head = remove ? stored.head : result.head
    try {
      if (live) {
        stopped(await ask('stop', id))
        step(remove ? 'removing' : 'checking')
      }
      save(await ask(remove ? 'git-remove' : 'git-import', id, { head }))
      finish(remove ? 'Import removed' : stored ? 'Import refreshed' : 'Designs imported')
      changed()
    } finally {
      // A review is single-use, even after cancellation or a stale checkout.
      set(undefined)
      setRemove(false)
    }
  })
  const ready = repo?.status === 'ready'
  const canImport = result?.scope.compatible && result.scope.pending > 0
  const decision = stored ? 'Refresh Git designs' : 'Import Git designs'
  const label = stored ? (live ? 'Stop and refresh' : 'Refresh import') : (live ? 'Stop and import' : 'Import designs')
  const title = done || (remove ? 'Remove Git import?' : canImport ? decision : 'Git history')
  const panel = content => <Modal className="git-dialog" title={title} close={progress ? undefined : close}>
    <p className="git-project">{project.name}</p>
    {content}
  </Modal>

  if (progress) return panel(progress)
  if (stored === undefined) return panel(error ? <p role="alert">{error}</p> : <p role="status">Checking local history…</p>)
  if (done) return panel(<>
    <div role="status" className="git-result">
      <Check className="accent"/>
      {stored ? <Imported stored={stored}/> : <p>Your recorded saves, restored styles and undo history are intact.</p>}
    </div>
    {stored && <p>{vanilla ? 'Start the preview, click Inspect, select a matched element and choose Rewind.' :
      'Start the preview and use Inspect to rewind a component with the dial.'}</p>}
    <div className="git-actions"><button autoFocus className="primary" onClick={close}>View history<ArrowRight/></button></div>
  </>)
  if (remove) return panel(<>
    <Imported stored={stored}/>
    <p>{vanilla ? 'This deletes designs saved only by the import.' :
      'This deletes designs saved only by the import, including their names, pins and thumbnails.'} It also removes commit details from linked saves.</p>
    <p>Recorded saves, restored styles and undo history stay on this Mac. Project files and Git stay unchanged.</p>
    {live && <p className="warning">Removing the import will stop this preview.</p>}
    <div className="git-actions">
      <button autoFocus onClick={() => setRemove(false)}>Keep import</button>
      <button className="git-danger" onClick={apply}><Trash2/>{live ? 'Stop and remove' : 'Remove designs'}</button>
    </div>
  </>)

  return panel(<>
    {stored && !result && <Imported stored={stored} hideRef={stored.head === repo.head && stored.branch === repo.branch}/>}
    {error && <p role="alert">{error}</p>}
    {ready ? <>
      <div className="line git-checkout">
        <Reference repo={repo}/>
        <button className={result ? 'plain' : 'primary'} onClick={scan}>
          {result ? <RotateCcw/> : <Search/>}Scan Git history
        </button>
      </div>
      {result ? <Scope result={result} stored={stored} vanilla={vanilla}/> : <>
        <p>{vanilla ? 'Find earlier styles for current elements in up to 500 local commits. Pentomi reads HTML and CSS without running old scripts.' :
          'Scan this checkout for earlier component styles.'} You can review the results before saving anything.</p>
        <Limits result={repo}/>
      </>}
    </> : <p>{missing[repo?.status]} Recording new saves works without Git.</p>}
    {live && canImport && <p className="warning">This stops the preview. Start it again after importing.</p>}
    {(stored || canImport) && <div className="git-actions">
      {stored && <button className="plain" onClick={() => setRemove(true)}><Trash2/>Remove import</button>}
      {canImport && <>
        <button onClick={close}>Cancel</button>
        <button className="primary" onClick={apply}>{label}</button>
      </>}
    </div>}
  </>)
}
