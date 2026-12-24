/**
 * Times in Em's chat: "2:14 PM" on hover, and a quiet divider ("Today",
 * "Yesterday", "Fri, Oct 3") where the conversation crosses a day.
 */

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** Local calendar day of an epoch-ms time, e.g. "2026-10-04", or '' without one. */
export function dayKeyOf(at) {
  if (!at) return ''
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function formatMessageTime(at, locale) {
  if (!at) return ''
  return new Date(at).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
}

/** Full date and time for the tooltip, e.g. "Saturday, October 4, 2026 at 2:14 PM". */
export function formatMessageMoment(at, locale) {
  if (!at) return ''
  return new Date(at).toLocaleString(locale, { dateStyle: 'full', timeStyle: 'short' })
}

export function formatDayLabel(at, now = new Date(), locale) {
  if (!at) return ''
  const d = new Date(at)
  if (sameDay(d, now)) return 'Today'
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (sameDay(d, yesterday)) return 'Yesterday'
  const sameYear = d.getFullYear() === now.getFullYear()
  return d.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })
}

/**
 * Index → day label for the messages that start a new day. Messages without
 * a time (saved before times existed) never start a day and never break one.
 */
export function dayDividers(messages, now = new Date(), locale) {
  const out = new Map()
  let last = ''
  let untimed = false
  ;(Array.isArray(messages) ? messages : []).forEach((message, index) => {
    const key = dayKeyOf(message?.at)
    if (!key) { untimed = true; return }
    if (key === last) return
    // Older messages saved before times have no day, so the first known day
    // after them would sit mid-chat and mislabel them. Skip that one.
    const first = !last
    last = key
    if (first && untimed) return
    out.set(index, formatDayLabel(message.at, now, locale))
  })
  return out
}
