import { createRoot } from 'react-dom/client'
import { Inspector } from './Inspector'
import styles from './inspector.css?inline'
import { observeCaptures } from './captures'

// The overlay has its own React tree and style boundary. It never wraps the host app.
const host = document.createElement('pentomi-inspector')
const shadow = host.attachShadow({ mode: 'open' })
document.body.prepend(host)
const root = createRoot(shadow)
root.render(<><style>{styles}</style><Inspector host={host} /></>)
const stopCaptures = observeCaptures()

import.meta.hot?.dispose(() => {
  stopCaptures()
  root.unmount()
  host.remove()
})
