export class DictationApiError extends Error {
  constructor(message, status, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

async function call(method, path, body, headers) {
  const res = await fetch(`/api/dictation${path}`, { method, body, headers })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new DictationApiError(data.error || `Dictation failed (HTTP ${res.status}).`, res.status, data.code)
  return data
}

const json = (body) => [JSON.stringify(body), { 'content-type': 'application/json' }]

export const dictationApi = {
  status: () => call('GET', '/status'),
  saveSettings: (patch) => call('POST', '/settings', ...json(patch)),
  download: () => call('POST', '/model'),
  cancelDownload: () => call('POST', '/model/cancel'),
  removeModel: () => call('DELETE', '/model'),
  start: () => call('POST', '/sessions'),
  push: (id, pcm) => call('POST', `/sessions/${id}/audio`, pcm, { 'content-type': 'application/octet-stream' }),
  stop: (id) => call('POST', `/sessions/${id}/stop`),
  cancel: (id) => call('DELETE', `/sessions/${id}`).catch(() => {}),
  cleanup: (text) => call('POST', '/cleanup', ...json({ text })),
}

export function formatMegabytes(bytes) {
  return `${Math.round((bytes || 0) / 1_000_000)} MB`
}
