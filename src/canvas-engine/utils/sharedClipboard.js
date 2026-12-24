import { parseA6ShapesPayload } from './a6ClipboardPayload.js'

export const A6_CLIPBOARD_STORAGE_KEY = 'a6:clipboard-shapes'
export const A6_CLIPBOARD_CHANNEL = 'a6-shapes-clipboard'

export function publishSharedClipboard(shapes) {
  const payload = { __a6_shapes__: shapes, at: Date.now() }
  const text = JSON.stringify(payload)
  try {
    localStorage.setItem(A6_CLIPBOARD_STORAGE_KEY, text)
  } catch { /* quota / private mode */ }
  try {
    const ch = new BroadcastChannel(A6_CLIPBOARD_CHANNEL)
    ch.postMessage(payload)
    ch.close()
  } catch { /* unsupported */ }
  return payload
}

export function readSharedClipboardShapes() {
  try {
    const parsed = parseA6ShapesPayload(localStorage.getItem(A6_CLIPBOARD_STORAGE_KEY))
    return parsed?.__a6_shapes__ ?? []
  } catch {
    return []
  }
}

export function subscribeSharedClipboard(onShapes) {
  const fromEvent = (data) => {
    const parsed = data?.__a6_shapes__
      ? data
      : parseA6ShapesPayload(typeof data === 'string' ? data : null)
    if (parsed?.__a6_shapes__?.length) onShapes(parsed.__a6_shapes__)
  }

  let channel = null
  try {
    channel = new BroadcastChannel(A6_CLIPBOARD_CHANNEL)
    channel.onmessage = (event) => fromEvent(event.data)
  } catch { /* unsupported */ }

  const onStorage = (event) => {
    if (event.key !== A6_CLIPBOARD_STORAGE_KEY) return
    fromEvent(event.newValue)
  }
  window.addEventListener('storage', onStorage)

  return () => {
    window.removeEventListener('storage', onStorage)
    try { channel?.close() } catch { /* ignore */ }
  }
}
