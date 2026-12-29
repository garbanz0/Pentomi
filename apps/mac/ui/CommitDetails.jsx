import { GitBranch } from 'lucide-react'

export const commitTime = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
})
export const origin = v => v.imported ? 'Git' : v.git ? 'Saved + Git' : 'Saved'
export const hash = git => git.hash.slice(0, 8)

export function CommitDetails({ version }) {
  const { git, imported } = version
  return <div className="commit">
    <div className="row">
      <GitBranch/><b>{origin(version)}</b>
      <span className="path" title={git.hash}>{hash(git)}</span>
      {!imported && <time>Committed {commitTime.format(git.date)}</time>}
    </div>
    <div className="commit-text" tabIndex={git.author?.length + git.subject?.length > 100 ? 0 : undefined}>
      <bdi>{git.author || 'Unknown author'}</bdi> · <bdi>{git.subject || 'Untitled commit'}</bdi>
    </div>
  </div>
}
