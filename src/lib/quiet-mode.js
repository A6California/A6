/**
 * Pure Quiet mode helpers for AppLayout.
 *
 * Quiet mode hides the left sidebar, Em panel, and Notes pane so the canvas
 * fills the window. Leaving Quiet mode restores the exact panes that were open
 * (including the Notes target), or opens Em alone when there is no saved state.
 */

function normalizePanes(panes = {}) {
  const notes = Boolean(panes?.notes)
  return {
    sidebar: Boolean(panes?.sidebar),
    em: Boolean(panes?.em),
    notes,
    notesTarget: notes ? (panes?.notesTarget || 'journal') : null,
  }
}

/** True when the left sidebar, Em panel, and Notes pane are all hidden. */
export function isQuietMode(panes = {}) {
  return !panes?.sidebar && !panes?.em && !panes?.notes
}

/**
 * Compute the next pane visibility state and saved snapshot for a Quiet mode toggle.
 */
export function planQuietModeToggle(current = {}, saved = null) {
  const snapshot = normalizePanes(current)
  if (!isQuietMode(snapshot)) {
    return {
      next: { sidebar: false, em: false, notes: false, notesTarget: null },
      saved: snapshot,
    }
  }
  const previous = normalizePanes(saved)
  if (!isQuietMode(previous)) {
    return { next: previous, saved: null }
  }
  return {
    next: { sidebar: false, em: true, notes: false, notesTarget: null },
    saved: null,
  }
}

/** True for ⌘\ / Ctrl+\ (and shifted ⇧⌘\ / Shift+Ctrl+\), excluding Alt chords. */
export function isBackslashShortcut(event) {
  if (!event || !(event.metaKey || event.ctrlKey) || event.altKey) return false
  return event.code === 'Backslash' || event.key === '\\' || event.key === '|'
}
