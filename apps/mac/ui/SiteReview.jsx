import { useState } from 'react'
import { Check, CircleAlert, FileCode2, Layers, LoaderCircle, Undo2, X } from 'lucide-react'
import { Modal } from './Modal'

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const count = n => n === 1 ? '1 match' : n + ' matches'

// Keep project and CSS text inert. Make hidden direction overrides visible
// so a file extension or part of a declaration can't be visually reordered.
function literal(value) {
  return value.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
}

function Scope({ page, option }) {
  if (option.kind === 'inline') return <div className="site-scope">
    <b className="row"><FileCode2/>Inline style</b>
    <p>Only the selected element’s style attribute will change.</p>
  </div>
  const { visible, matches, pages, incomplete } = option
  const current = pages.find(entry => entry.file === page)
  const others = pages.filter(entry => entry.file !== page)
  return <div className="site-scope">
    <b className="row"><Layers/>Shared rule <bdi>{literal(option.selector)}</bdi></b>
    {matches != null && <p>Browser estimate on this page · {count(matches)}
      {visible != null && ' · ' + visible + ' visible'}</p>}
    <p>Saved HTML · {current ? count(current.count) : 'No known matches'} on this page
      {!others.length && ' · No other known pages'}</p>
    {!!others.length && <details open={others.length <= 3}>
      <summary>{others.length === 1 ? '1 other known page' : others.length + ' other known pages'}</summary>
      <dl>{others.map(({ file, count: n }) => <div className="line" key={file}>
        <dt className="path"><bdi>{literal(file)}</bdi></dt><dd>{count(n)}</dd>
      </div>)}</dl>
    </details>}
    <p className={incomplete ? 'warning' : ''}>{incomplete && 'Some pages could not be checked. '}
      Scripts, conditions and future uses can change which elements match.</p>
  </div>
}

// Remount for each supervisor token. A newly requested change must never
// inherit the declaration or the shared-rule acknowledgement from another.
export function SiteReview({ project, review, run, busy, error }) {
  const [index, choose] = useState(0)
  const [accepted, acknowledge] = useState(false)
  const { token, action, page, label, saved, options } = review
  const undo = action === 'undo'
  const option = options[index]
  const shared = option.kind !== 'inline'
  const cancel = () => run('site-cancel', project.id, { token })
  const confirm = () => run('site-confirm', project.id, { token, index, shared: shared && accepted })
  return <Modal className="site-review" title={undo ? 'Review undo' : 'Review restore'} close={busy ? undefined : cancel}>
    <div className="site-summary">
      <div><bdi>{literal(project.name)}</bdi> · <bdi>{literal(label)}</bdi> · <bdi>{literal(page)}</bdi></div>
      <div className="path"><bdi>{literal(project.root)}</bdi></div>
    </div>
    <div className="line site-choice">
      {options.length > 1 ? <>
        <label htmlFor="site-declaration">Choose one declaration</label>
        <select id="site-declaration" aria-label="Declaration" value={index} disabled={busy}
          onChange={event => { choose(Number(event.target.value)); acknowledge(false) }}>
          {options.map((item, i) => <option value={i} key={i}>{item.property}
            {options.some(other => other !== item && other.property === item.property) &&
              ' · ' + literal(item.file) + ':' + item.line + ':' + item.column}
          </option>)}
        </select>
      </> : <b>{undo ? 'Undo the last restore' : 'One declaration'}</b>}
      {!undo && saved != null && <time>{review.git ? 'Git' : 'Saved'} {date.format(saved)}</time>}
    </div>
    <div key={index} aria-live="polite">
      <div className="site-diff">
        <div className="line">
          <bdi>{literal(option.file)}:{option.line}:{option.column}</bdi>
          <span className="label">{{ linked: 'Linked CSS', embedded: 'Embedded CSS', inline: 'Inline' }[option.kind]}</span>
        </div>
        {option.conditions.map(({ type, query }, i) => <div className="site-condition" key={i}>@{type} {literal(query)}</div>)}
        <code><span aria-hidden="true">−</span><bdi>{literal(option.from)}</bdi></code>
        <code><span aria-hidden="true">+</span><bdi>{literal(option.to)}</bdi></code>
      </div>
      <Scope page={page} option={option}/>
    </div>
    <div className="site-decision">
      {shared && <label><input type="checkbox" checked={accepted} disabled={busy}
        onChange={event => acknowledge(event.target.checked)}/>Apply to all matches</label>}
      <p>Save open edits in your editor first.</p>
      {error && <p role="alert">{error}</p>}
      <div className="row">
        <button disabled={busy} onClick={cancel}>Cancel</button>
        <button className="primary" disabled={busy || (shared && !accepted)} onClick={confirm}>
          {busy && <LoaderCircle className="spinner"/>}{undo ? 'Confirm undo' : 'Confirm restore'}
        </button>
      </div>
    </div>
  </Modal>
}

export function SiteRecovery({ undo, result, dismiss, open, busy }) {
  if (!undo && !result) return null
  const stale = undo && !undo.available
  return <section className={'coach site-recovery' + (stale ? ' stale' : '')} aria-label="Website changes">
    {stale ? <CircleAlert/> : result ? <Check/> : <Undo2/>}
    <div role="status">
      {result && <div><b>{result === 'undo' ? 'Restore undone' : 'Style restored'}</b> Reload the website to see the change.</div>}
      {stale && <div><b>Undo paused</b> The file changed or is unavailable.</div>}
      {undo && <div className="path">{!stale && 'Last restore · '}<bdi>{literal(undo.file)}</bdi></div>}
    </div>
    {undo && <button disabled={busy || stale} onClick={open}><Undo2/>Undo restore</button>}
    {result && <button className="plain square" aria-label="Dismiss result" onClick={dismiss}><X/></button>}
  </section>
}
