/**
 * The sentence Em should repeat when a board edit does not land.
 * Prefers the client's own error over "not confirmed".
 */

export function specificBoardRefusal(result) {
  if (!result || typeof result !== 'object') return ''
  const parts = []
  if (typeof result.error === 'string') parts.push(result.error)
  if (Array.isArray(result.errors)) {
    for (const item of result.errors) {
      if (typeof item === 'string') parts.push(item)
      else if (item && typeof item.error === 'string') parts.push(item.error)
      else if (item && typeof item.message === 'string') parts.push(item.message)
    }
  }
  if (
    typeof result.reason === 'string'
    && result.reason.length > 12
    && result.success !== true
    && result.confirmed !== true
  ) parts.push(result.reason)
  const raw = [...new Set(parts.map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean))].join('; ')
  if (!raw) return ''
  if (/rev mismatch|stale revision|rejected as stale|\b409\b/i.test(raw)) {
    return `The board is on a newer revision, so this write was rejected as stale. ${raw}`.slice(0, 320)
  }
  if (/too large|payload|over \d|413|data url|data: src/i.test(raw)) return raw.slice(0, 320)
  return raw.slice(0, 320)
}
