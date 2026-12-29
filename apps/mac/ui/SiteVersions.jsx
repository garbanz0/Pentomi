import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react'
import { CommitDetails, commitTime } from './CommitDetails'

const savedAt = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
})
const sources = { inline: 'Inline', embedded: 'Embedded', linked: 'Linked' }

// Only a literal hex colour can reach style. Historical URLs and all other
// saved CSS stay inert, even if the website has since changed or disappeared.
function Rule({ rule }) {
  return <article className="style site-rule">
    <div className="line">
      <b>{rule.selector}</b>
      <span className="label">{sources[rule.kind]}</span>
    </div>
    <div className="path">{rule.file}:{rule.line}:{rule.column}</div>
    {rule.conditions.map(({ type, query }, index) =>
      <div className="site-condition" key={index}>@{type} {query}</div>)}
    <code>{rule.declarations.map(({ property, value, important }, index) =>
      <span key={index}><span className="property">{property}</span>: {value}{important && ' !important'}
        {/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value) &&
          <i aria-hidden="true" style={{ backgroundColor:value }}/>}
      </span>)}</code>
  </article>
}

export function SiteVersions({ item, id, ask, live }) {
  const [versions, setVersions] = useState()
  const [selected, select] = useState()
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let stale = false
    fail('')
    ask('versions', id, { file:item.file, key:item.key }).then(rows => {
      if (!stale) setVersions(rows)
    }).catch(e => { if (!stale) fail(e.message) })
    return () => { stale = true }
  }, [id, item.file, item.key, item.latest, item.count, item.gitLinks, attempt, ask])

  if (error) return <div className="versions">
    <p role="alert">{error}</p>
    <button onClick={() => retry(n => n + 1)}><RotateCcw/>Try again</button>
  </div>
  if (!versions) return <p role="status">Loading versions…</p>
  if (!versions.length) return <p>No saved styles for this element.</p>

  // Follow new saves while viewing the latest version. Keep an older
  // selection by ID as the recorder inserts newer versions ahead of it.
  const index = Math.max(0, versions.findIndex(v => v.id === selected))
  const version = versions[index]
  const choose = i => select(i > 0 ? versions[i].id : undefined)
  return <div className="versions site-versions">
    <div className="line site-controls">
      <div role="status">
        <b>{versions.length} {versions.length === 1 ? 'version' : 'versions'}</b>
        {!index && <span className="accent">Latest</span>}
        <time title={new Date(version.saved).toLocaleString()}>{version.git ?
          (version.imported ? 'Committed ' : 'Saved ') + commitTime.format(version.saved) : savedAt.format(version.saved)}</time>
      </div>
      <div className="row">
        <button className="square" aria-label="Older version" title="Older version" disabled={index === versions.length - 1}
          onClick={() => choose(index + 1)}><ChevronLeft/></button>
        <select value={index} aria-label="Saved version" onChange={e => choose(Number(e.target.value))}>
          {versions.map((v, i) => <option key={v.id} value={i}>
            Version {versions.length - i}{v.git && ' · Git'}
          </option>)}
        </select>
        <button className="square" aria-label="Newer version" title="Newer version" disabled={!index}
          onClick={() => choose(index - 1)}><ChevronRight/></button>
      </div>
    </div>
    {version.git && <CommitDetails version={version}/>}
    {version.rules.map((rule, i) => <Rule key={i} rule={rule}/>)}
    <p className="sub">{versions.length > 1 ? <>
      {live ? 'Reload the website' : 'Start the preview'}, click Inspect, select the element and choose Rewind.
      To change one declaration, choose Review restore on the dial and return to Pentomi.
    </> : <>
      {!live && 'Start the preview. '}Save a style change to record a second version. Reload the website to try Rewind.
    </>}</p>
  </div>
}
