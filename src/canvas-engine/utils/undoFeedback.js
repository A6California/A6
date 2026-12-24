/**
 * Quiet feedback and coalesced disk flushes for canvas undo / redo (A6-651).
 *
 * Keeping history.undo() purely in-memory on the keystroke frame guarantees
 * sub-500ms visual revert even on multi-megabyte boards, while coalescing
 * rapid Cmd+Z bursts into a single disk save so the pre-burst .bak survives.
 */

export const UNDO_FLUSH_COALESCE_MS = 300
export const UNDO_TOAST_DURATION_MS = 2800
export const UNDO_TOAST_REPLACE_KEY = 'canvas-undo'
export const TOAST_DISMISS_EVENT = 'a6:toast-dismiss'

const FRIENDLY_LABELS = new Map([
  ['em turn', 'Em’s changes'],
  ['em job', 'Em’s work'],
  ['update shapes', 'change'],
  ['delete shapes', 'delete'],
  ['duplicate', 'duplicate'],
  ['paste', 'paste'],
  ['group', 'group'],
])

const SHAPE_KIND_WORDS = new Map([
  ['computed', 'computed card'],
  ['primitive', 'shape'],
  ['mindnode', 'mind-map node'],
])

/**
 * Turns a raw history command label into concise, person-facing wording.
 * Returns null for non-undo/redo events.
 */
export function formatUndoFeedback(type, label) {
  if (type !== 'undo' && type !== 'redo') return null
  const verb = type === 'undo' ? 'Undid' : 'Redid'
  const raw = typeof label === 'string' ? label.trim() : ''
  if (!raw) return type === 'undo' ? 'Undid last change' : 'Redid change'

  const lower = raw.toLowerCase()
  const mapped = FRIENDLY_LABELS.get(lower)
  if (mapped) return `${verb} ${mapped}`

  const addMatch = /^add\s+(.+)$/i.exec(raw)
  if (addMatch) {
    const kind = addMatch[1].trim().toLowerCase()
    return `${verb} add ${SHAPE_KIND_WORDS.get(kind) || kind}`
  }

  return `${verb} ${raw}`
}

/** Builds the quiet single-slot toast detail for an undo/redo event. */
export function buildUndoToast({ type, label, history }) {
  const title = formatUndoFeedback(type, label)
  if (!title) return null
  const isUndo = type === 'undo'
  return {
    replaceKey: UNDO_TOAST_REPLACE_KEY,
    variant: 'info',
    title,
    duration: UNDO_TOAST_DURATION_MS,
    actionTone: 'quiet',
    action: history ? {
      label: isUndo ? 'Redo' : 'Undo',
      testId: isUndo ? 'undo-toast-redo' : 'undo-toast-undo',
      onClick: () => (isUndo ? history.redo() : history.undo()),
    } : undefined,
  }
}

/** Dismisses any visible undo/redo notice on the app's unified toast bus. */
export function dismissUndoFeedback() {
  if (typeof window === 'undefined') return false
  window.dispatchEvent(new CustomEvent(TOAST_DISMISS_EVENT, {
    detail: { replaceKey: UNDO_TOAST_REPLACE_KEY },
  }))
  return true
}

/** Dispatches the quiet undo/redo notice via the app's unified toast bus. */
export function dispatchUndoFeedback({ type, label, history }) {
  if (typeof window === 'undefined') return null
  if (type === 'clear') {
    dismissUndoFeedback()
    return null
  }
  const detail = buildUndoToast({ type, label, history })
  if (!detail) return null
  window.dispatchEvent(new CustomEvent('a6:toast', { detail }))
  return detail
}

/**
 * Trailing coalescing scheduler for undo/redo persistence flushes.
 * Rapid Cmd+Z presses reset the short timer so only one snapshot/save lands
 * once the burst settles; flushNow() runs immediately before hide/unload.
 */
export function createCoalescedFlush(fn, delayMs = UNDO_FLUSH_COALESCE_MS) {
  let timer = null
  return {
    schedule() {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        fn()
      }, delayMs)
    },
    flushNow() {
      if (timer === null) return false
      clearTimeout(timer)
      timer = null
      fn()
      return true
    },
    cancel() {
      if (timer === null) return
      clearTimeout(timer)
      timer = null
    },
    isPending: () => timer !== null,
  }
}
