import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Camera, Check, ChevronDown, History, ImageOff, Pencil, Pin, Search, X } from 'lucide-react'
import { GitVersion, commitDay, commitTitle, origin } from './GitVersion'
import type { GalleryItem } from '../gallery'
import { identity, settings, visuals, watchGallery, type StyleKey } from './visuals'
import type { Version } from '../timeline'
import { variantLabel, type Target } from './targets'
import type { Timeline } from './useTimeline'

interface Props {
  target: Target
  timeline: Timeline
}

const stamp = new Intl.DateTimeFormat(undefined, {
  day: 'numeric', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

function dateTerms(ms: number) {
  const date = new Date(ms)
  const iso = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-')
  return [stamp.format(date), iso, date.toLocaleDateString(), commitDay.format(date)]
}

function indexVersion(version: Version, index: number, versions: Version[]) {
  const saved = dateTerms(version.savedAt)
  const { git } = version
  const committed = git && !version.imported ? dateTerms(git.date) : saved
  const tokens = version.className.split(/\s+/).filter(Boolean)
  // Show the distinguishing utilities first, even on a long className.
  const adjacent = versions[index - 1] ?? versions[index + 1]
  const unchanged = new Set(adjacent?.className.split(/\s+/))
  const changed = tokens.filter(token => !unchanged.has(token))
  return {
    key: `${version.id}:${version.savedAt}`,
    index, display: saved[0], committed: committed[0], tokens, changed,
    search: [version.className, ...saved, origin(version), git?.hash, git?.author, git?.subject,
      ...(committed === saved ? [] : committed)].join(' ').toLowerCase(),
  }
}

// Preserve pins created in the original, browser-only history on this origin.
async function migratePins(storageKey: string, target: StyleKey, versions: Version[], entries: GalleryItem[]) {
  let stored
  try {
    stored = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
  } catch { return }
  if (!Array.isArray(stored) || !stored.length) return
  const pins = new Set(stored)
  for (const version of versions) {
    if (pins.has(`${version.id}:${version.savedAt}`) && !entries.some(row => row.id === version.id && row.pinned)) {
      const [item] = await visuals(target, { type: 'edit', id: version.id, pinned: true })
      entries.push(item)
    }
  }
  try { localStorage.removeItem(storageKey) } catch { /* Already saved in the project. */ }
}

function Thumbnail({ target, id, kind }: { target: StyleKey; id: number; kind: GalleryItem['kind'] }) {
  const box = useRef<HTMLSpanElement>(null)
  const [url, setUrl] = useState('')
  const { file, key } = target
  useEffect(() => {
    if (!kind) return
    let ticket = 0
    const observer = new IntersectionObserver(([entry]) => {
      const current = ++ticket
      if (!entry.isIntersecting) return setUrl('')
      visuals({ file, key }, { type: 'get', ids: [id] }).then(([item]) => {
        if (current === ticket) setUrl(item?.image ?? '')
      }).catch(() => {})
    })
    observer.observe(box.current!)
    return () => { ticket++; observer.disconnect() }
  }, [file, key, id, kind])
  return <span className="thumb" ref={box}>
    {url && kind ? <img src={url} alt={kind === 'live' ? 'Live capture' : 'Recreated preview'}
      onError={() => setUrl('')} /> : <ImageOff size={16} aria-label="No image" />}
  </span>
}

function Browser({ target, timeline, storageKey, close }: Props & { storageKey: string; close: () => void }) {
  const panel = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [entries, setEntries] = useState(new Map<number, GalleryItem>())
  const [capture, setCapture] = useState<'demo' | 'on' | 'off'>()
  const [confirm, setConfirm] = useState(false)
  const [editing, edit] = useState<number>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(50)
  const { versions, index, select } = timeline
  const rows = useMemo(() => versions.map(indexVersion).reverse(), [versions])
  const hasGit = useMemo(() => versions.some(v => v.imported || v.git), [versions])
  const words = useMemo(() => query.toLowerCase().trim().split(/\s+/).filter(Boolean), [query])
  const matches = useMemo(() => rows.filter(row => {
    const entry = entries.get(versions[row.index].id)
    return (!pinned || entry?.pinned) && words.every(word =>
      /^#\d+$/.test(word) ? word === `#${row.index + 1}` : row.search.includes(word) || entry?.name.toLowerCase().includes(word))
  }), [rows, versions, pinned, entries, words])
  useLayoutEffect(() => {
    const dialog = panel.current!
    dialog.showModal()
    input.current?.focus()
    return () => dialog.close()
  }, [storageKey])
  useEffect(() => {
    let ticket = 0
    const style = { file: target.file, key: target.key }
    async function refresh(migrate = false) {
      const current = ++ticket
      try {
        const [options, items] = await Promise.all([settings(), visuals(style, { type: 'list' })])
        if (current !== ticket) return
        if (migrate) await migratePins(storageKey, style, versions, items)
        if (current !== ticket) return
        setCapture(options.demo ? 'demo' : options.enabled.some(t => identity(t) === identity(style)) ? 'on' : 'off')
        setEntries(new Map(items.map(item => [item.id, item])))
      } catch { if (current === ticket) setError('Visual history unavailable') }
    }
    void refresh(true)
    const unwatch = watchGallery(event => {
      if (identity(style) === identity(event)) void refresh()
    })
    // Refresh desktop changes when returning to this window.
    function refocus() { void refresh() }
    window.addEventListener('focus', refocus)
    return () => { ticket++; unwatch(); window.removeEventListener('focus', refocus) }
  }, [storageKey, versions, target.file, target.key])
  useLayoutEffect(() => {
    list.current!.scrollTop = 0
    setLimit(50)
  }, [query, pinned])
  async function change(id: number, fields: { pinned?: boolean; name?: string }) {
    setSaving(true)
    setError('')
    try {
      const [updated] = await visuals(target, { type: 'edit', id, ...fields })
      setEntries(current => new Map(current).set(id, updated))
      edit(undefined)
      if ((pinned && fields.pinned === false) || fields.name !== undefined) input.current?.focus()
    } catch { setError('Couldn’t save changes') }
    finally { setSaving(false) }
  }
  async function configure() {
    setSaving(true)
    setError('')
    try {
      await visuals(target, { type: 'enable', value: capture === 'off' })
      setConfirm(false)
      input.current?.focus()
    } catch { setError('Couldn’t change capture settings') }
    finally { setSaving(false) }
  }
  function jump(i: number) {
    select(i)
    close()
  }
  return (
    <dialog className="history" ref={panel} aria-label="Version history" data-pentomi-history=""
      onCancel={event => {
        event.preventDefault()
        if (editing !== undefined || confirm) { edit(undefined); setConfirm(false); input.current?.focus() }
        else close()
      }}
      onClick={event => {
        if (event.target !== event.currentTarget) return
        const box = event.currentTarget.getBoundingClientRect()
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close()
      }}>
      <header>
        <div>
          <b>Version history</b>
          <small>{target.name} · {variantLabel(target.key) || target.file}</small>
        </div>
        <button aria-label="Close history" title="Close history (Esc)" onClick={close}><X size={17} /></button>
      </header>
      <div className="filters">
        <label>
          <Search size={15} aria-hidden />
          <input type="text" aria-label="Search history" placeholder={hasGit ? 'Commit, author, name or class' : 'Name, class, date or #version'}
            title={hasGit ? 'Search by commit, author, date, name, class or #number' : undefined} autoComplete="off"
            ref={input} value={query} spellCheck={false} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Enter' && matches.length) {
                // Closing returns focus to the trigger. Don't activate it again.
                event.preventDefault()
                jump(matches[0].index)
              }
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                list.current?.querySelector('button')?.focus()
              }
            }} />
          {query && <button aria-label="Clear search" onClick={() => { setQuery(''); input.current?.focus() }}><X size={14} /></button>}
        </label>
        <button aria-pressed={pinned} aria-label="Pinned only" title="Pinned only" onClick={() => setPinned(!pinned)}>
          <Pin size={14} aria-hidden /><span>Pinned</span>
        </button>
      </div>
      <div className="saves" ref={list}>
        {matches.slice(0, limit).map(row => {
          const version = versions[row.index]
          const { id, git } = version
          const entry = entries.get(id)
          const saved = !!entry?.pinned
          const number = row.index + 1
          const found = words.length ? row.tokens.filter(token => words.some(word => token.toLowerCase().includes(word))) : []
          const excerpt = found.length ? found : row.changed.length ? row.changed : row.tokens
          const source = origin(version)
          const image = entry?.kind === 'recreated' ? 'Recreated' : entry?.kind ? 'Live capture' : 'No image'
          const attribution = git && [source, git.hash.slice(0, 8), git.subject, git.author, row.committed].filter(Boolean).join(', ')
          if (editing === id) return (
            <form className="rename" key={row.key} onSubmit={event => {
              event.preventDefault()
              const name = String(new FormData(event.currentTarget).get('name') ?? '')
              void change(id, { name })
            }}>
              <label><b>#{number}</b><input name="name" aria-label="Version name" defaultValue={entry?.name}
                maxLength={80} placeholder="Name this design" autoComplete="off" autoFocus /></label>
              <button disabled={saving} aria-label="Save name"><Check size={16} /></button>
              <button type="button" aria-label="Cancel rename" onClick={() => { edit(undefined); input.current?.focus() }}><X size={16} /></button>
            </form>
          )
          return (
            <div className="save" key={row.key}>
              <button aria-current={index === row.index} aria-label={[`Preview version ${number}`, entry?.name,
                attribution || row.display, image].filter(Boolean).join(', ')}
                title={[commitTitle(version), version.className].filter(Boolean).join('\n')} onClick={() => jump(row.index)}>
                <span className="save-image">
                  <Thumbnail target={target} id={id} kind={entry?.kind ?? null} />
                  {hasGit && <span data-kind={entry?.kind}>{entry?.kind === 'live' ? 'Live' : image}</span>}
                </span>
                <span className="save-copy">
                  <span className="save-heading">
                    <b>#{number} {entry?.name}</b>
                    {number === versions.length ? <strong>Current</strong> : hasGit &&
                      <span className={git ? 'git-id' : undefined}>{source}{git && ' ' + git.hash.slice(0, 8)}</span>}
                  </span>
                  {git && <>
                    <bdi className="commit-subject">{git.subject || 'No commit subject'}</bdi>
                    <small className="commit-author">
                      <bdi>{git.author || 'Unknown author'}</bdi>
                      <time dateTime={new Date(git.date).toISOString()} title={row.committed}>{commitDay.format(git.date)}</time>
                    </small>
                  </>}
                  {!version.imported && <small>{git && 'Saved '}{row.display}{!hasGit && ' · ' + image}</small>}
                  <code>{excerpt.join(' ') || 'Empty className'}</code>
                </span>
              </button>
              <button aria-label={`Rename version ${number}`} title="Rename version" onClick={() => edit(id)}><Pencil size={14} /></button>
              <button aria-pressed={saved} aria-label={`Pin version ${number}`} title={saved ? 'Unpin version' : 'Pin version'}
                disabled={saving} onClick={() => change(id, { pinned: !saved })}><Pin size={15} fill={saved ? 'currentColor' : 'none'} /></button>
            </div>
          )
        })}
        {matches.length > limit && <button className="more" onClick={() => setLimit(limit + 50)}>Show more</button>}
        {!matches.length && <p>{pinned && !query ? 'Pin a version to find it here.' : 'No matching versions'}</p>}
      </div>
      {confirm && <div className="privacy">
        {capture === 'off' ? 'Save local images of this component and its previews, including visible text and pictures. The first visible match represents each style. Use only with non-sensitive content.' :
          'Stop capturing this component and delete its thumbnails? Styles, names and pins will stay on this Mac.'}
        <div><button disabled={saving} onClick={() => setConfirm(false)}>Cancel</button>
          <button className="review" disabled={saving} onClick={configure}>{capture === 'off' ? 'Enable capture' : 'Stop and clear'}</button>
        </div>
      </div>}
      <footer>
        <span role="status">{matches.length} of {versions.length} {hasGit ? 'versions' : 'saves'}</span>
        {error && <span role="alert">{error}</span>}
        {capture === 'demo' ? 'Temporary demo' : capture && <button disabled={saving} aria-expanded={confirm}
          onClick={() => setConfirm(!confirm)}><Camera size={14} />{capture === 'off' ? 'Save thumbnails' : 'Thumbnails on'}</button>}
      </footer>
    </dialog>
  )
}

export function VersionHistory({ target, timeline }: Props) {
  const [open, setOpen] = useState(false)
  const { versions, projectId } = timeline
  const count = versions.length
  if (!count || !timeline.targetId) {
    return <span className="versions" role="status" title={timeline.error}><History size={14} aria-hidden />
      {timeline.error ? 'Offline' : 'Connecting…'}</span>
  }
  const label = count === 1 ? '1 version' : `${count} versions`
  // Prepending Git history must not hide legacy browser pins.
  const first = versions.find(version => !version.imported) ?? versions[0]
  const storageKey = 'pentomi:pins:' + JSON.stringify([projectId, target.file, target.key, first.id, first.savedAt])
  return (
    <>
      <button className="versions" title="Browse version history" aria-label={`Browse history · ${label}`}
        disabled={timeline.writing} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <History size={14} aria-hidden /><span role="status">{label}</span><ChevronDown size={12} aria-hidden />
      </button>
      {!open && !timeline.comparing && !timeline.writing && !timeline.notice && target.box.top > 160 &&
        <GitVersion version={versions[timeline.index]}/>}
      {open && <Browser key={storageKey} storageKey={storageKey} target={target} timeline={timeline} close={() => setOpen(false)} />}
    </>
  )
}
