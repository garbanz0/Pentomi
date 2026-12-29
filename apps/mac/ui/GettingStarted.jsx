import { Check, FolderOpen, MousePointer2, Play, Undo2, X } from 'lucide-react'

// Browser-only gestures stay in the inspector. Confirmed demo writes are
// shared with the Mac so returning to the window resumes at the right action.
export function GettingStarted({ guide, project, live, hasHistory, report, connected, finish, dismiss, add, busy }) {
  let icon, title, text, action
  const vanilla = project.kind === 'vanilla'
  if (live && connected) {
    icon = <Check/>
    title = 'Project connected'
    text = vanilla ? 'Save a style change and reload, or try an imported design. Click Inspect, pick an element and choose Rewind. Confirm restores here.' :
      'Save a style change, then use Inspect in your browser to rewind it.'
    action = <button onClick={finish}>Done</button>
  } else if (!guide?.enabled) return null
  else if (!project.demo) {
    if (live || !report) return null
    icon = report.ready ? <Play/> : <FolderOpen/>
    title = report.ready ? 'Connect your project' : 'One more check'
    if (!report.ready) text = 'Resolve the setup issues below, then choose Check again.'
    else if (!vanilla) text = 'Choose Start preview to run this folder’s Vite config. Only start projects you trust.'
    else if (!hasHistory && report.git?.status === 'ready') text = 'Choose Start preview to record styles or scan Git history first for earlier designs.'
    else text = 'Choose Start preview to open the site and record its styles.'
  } else if (guide.stage === 'undone') {
    icon = <Check/>
    title = 'Restore undone'
    text = 'Choose a folder with your React app’s package.json or your website’s index.html.'
    action = <button disabled={busy} onClick={add}><FolderOpen/>Open project</button>
  } else if (!live) return null
  else if (guide.stage === 'restored') {
    icon = <Undo2/>
    title = 'Design restored'
    text = 'In Sonora, choose Undo restore on the dial to get the previous design back.'
  } else {
    icon = <MousePointer2/>
    title = 'In your browser'
    text = 'Click Inspect, select the play button and turn the ring to rewind.'
  }
  return <section className="coach" aria-label="Getting started">
    {icon}
    <div role="status" aria-atomic="true"><b>{title}</b> <span>{text}</span></div>
    {action}
    {!connected && <button className="plain square" disabled={busy} onClick={dismiss}
      title="Dismiss walkthrough" aria-label="Dismiss walkthrough"><X/></button>}
  </section>
}
