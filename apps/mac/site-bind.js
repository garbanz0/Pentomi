// A classic script blocks the parser just long enough to start observing it.
// Bind the actual elements as they arrive. A page script can then replace a
// button with its clone before DOMContentLoaded without transferring identity.
(() => {
  'use strict'
  const loader = document.currentScript
  const marker = new URL(loader.src).hash.slice(1)
  const data = loader.previousElementSibling
  if (!/^data-pentomi-[a-f0-9]{24}$/.test(marker) || data?.id !== marker) return
  const page = JSON.parse(data.textContent)
  if (page.marker !== marker) return
  const inspector = new URL('./site-inspector.mjs', loader.src).href
  data.remove()
  loader.remove()

  const nodes = new WeakMap()
  const seen = new Map()
  function bind(element) {
    if (!(element instanceof Element)) return
    // A form control named "getAttribute" can shadow its form's method.
    const index = Element.prototype.getAttribute.call(element, marker)
    if (index === null) return
    Element.prototype.removeAttribute.call(element, marker)
    if (!/^(0|[1-9]\d*)$/.test(index)) return
    const record = page.nodes[index]
    if (!record) return
    if (seen.has(index)) {
      nodes.delete(seen.get(index))
      return
    }
    seen.set(index, element)
    if (typeof element.localName === 'string' && element.localName.toLowerCase() === record.tag) nodes.set(element, record)
  }
  function added(records) {
    for (const record of records) for (const node of record.addedNodes) bind(node)
  }
  document.querySelectorAll('[' + marker + ']').forEach(bind)
  const observer = new MutationObserver(added)
  observer.observe(document, { childList: true, subtree: true })
  document.addEventListener('DOMContentLoaded', () => {
    added(observer.takeRecords())
    observer.disconnect()
    seen.clear()
    // Stopping a preview during navigation can close the local server
    // before the inspector finishes loading. Leave the site's handlers alone.
    import(inspector).then(({ mountInspector }) => mountInspector(page, nodes),
      () => console.warn('Pentomi could not load the inspector. Start the preview and reload this page.'))
  }, { capture: true, once: true })
})()
