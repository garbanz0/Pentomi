import type { GalleryItem, GalleryOp } from '../gallery'
import type { TimelineReply } from '../timeline'

export type StyleKey = { file: string; key: string }
type Change = StyleKey & { settings: boolean }
type Settings = { demo: boolean; enabled: StyleKey[] }
type Operation = GalleryOp | { type: 'enable'; value: boolean }

export function identity({ file, key }: StyleKey) { return JSON.stringify([file, key]) }

// Vite may be shared by multiple tabs. Match responses to this one request
// and release listeners when a server restart interrupts a capture.
function request<T>(event: string, reply: string, payload: object) {
  return new Promise<T>((resolve, reject) => {
    const hot = import.meta.hot
    if (!hot) return reject(Error('Preview unavailable.'))
    const requestId = crypto.randomUUID()
    const timeout = setTimeout(() => {
      cleanup()
      reject(Error('Visual history timed out.'))
    }, 12000)
    function cleanup() {
      clearTimeout(timeout)
      hot!.off(reply, receive)
    }
    function receive(value: T & { requestId: string; error?: string }) {
      if (requestId !== value.requestId) return
      cleanup()
      if (value.error) reject(Error(value.error))
      else resolve(value)
    }
    hot.on(reply, receive)
    hot.send(event, { requestId, ...payload })
  })
}

export async function visuals({ file, key }: StyleKey, op: Operation) {
  const { items } = await request<{ items: GalleryItem[] }>('pentomi:gallery-request', 'pentomi:gallery', { file, key, op })
  return items
}

export function settings() {
  return request<Settings>('pentomi:gallery-request', 'pentomi:gallery', { op: { type: 'settings' } })
}

export function readStyles({ file, key }: StyleKey) {
  return request<Extract<TimelineReply, { versions: unknown }>>('pentomi:request-versions', 'pentomi:versions', { file, name: key })
}

export function watchGallery(listener: (event: Change) => void) {
  import.meta.hot?.on('pentomi:gallery-changed', listener)
  return () => { import.meta.hot?.off('pentomi:gallery-changed', listener) }
}
