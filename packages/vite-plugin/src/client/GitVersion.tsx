import { GitCommitHorizontal } from 'lucide-react'
import type { Version } from '../timeline'

export const commitDay = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

export function origin(version: Version) {
  return version.imported ? 'Git' : version.git ? 'Saved + Git' : 'Saved'
}

// Keep Git text in React text nodes and plain tooltips. In particular, a
// subject can contain markup, URLs or the same words as a recorder control.
export function commitTitle(version: Version) {
  const { git } = version
  if (!git) return ''
  return [origin(version) + ' · ' + git.hash, git.subject, git.author, new Date(git.date).toLocaleString()]
    .filter(Boolean).join('\n')
}

export function GitVersion({ version, review = false }: { version: Version; review?: boolean }) {
  const { git } = version
  if (!git) return null
  return <div className="commit-info" title={commitTitle(version)}>
    <GitCommitHorizontal size={18} aria-hidden />
    <div>
      <bdi>{git.subject || 'No commit subject'}</bdi>
      <div>
        {review && <span>{origin(version)} · {git.hash.slice(0, 8)}</span>}
        <bdi>{git.author || 'Unknown author'}</bdi>
        <time dateTime={new Date(git.date).toISOString()}>{commitDay.format(git.date)}</time>
      </div>
    </div>
  </div>
}
