/**
 * Pure narrow-window side-pane collapse rules for AppLayout.
 *
 * Below NARROW_PANE_BREAKPOINT, at most one side pane (sidebar, Notes, or Em)
 * stays open at a time so the canvas remains usable and no pane clips off-screen.
 */

export const NARROW_PANE_BREAKPOINT = 1024

const FALLBACK_PRIORITY = ['em', 'notes', 'sidebar']

/** Return which single pane just transitioned from closed -> open, if any. */
export function newlyOpenedPane(prev, curr) {
  if (!prev.sidebar && curr.sidebar) return 'sidebar'
  if (!prev.em && curr.em) return 'em'
  if (!prev.notes && curr.notes) return 'notes'
  return null
}

/** Pick the single pane to keep open when multiple panes are open on a narrow window. */
function paneToKeep(prev, curr, lastOpened) {
  const opened = newlyOpenedPane(prev, curr)
  if (opened) return opened
  if (lastOpened && curr[lastOpened]) return lastOpened
  return FALLBACK_PRIORITY.find((pane) => curr[pane]) || null
}

/**
 * Decide which side panes to close while the viewport is narrow.
 * Returns all-false when 0 or 1 pane is open.
 */
export function planNarrowPaneCollapse(prev, curr, lastOpened = null) {
  const openCount = Number(curr.sidebar) + Number(curr.em) + Number(curr.notes)
  if (openCount <= 1) {
    return { closeSidebar: false, closeEm: false, closeNotes: false }
  }
  const keep = paneToKeep(prev, curr, lastOpened)
  return {
    closeSidebar: Boolean(curr.sidebar && keep !== 'sidebar'),
    closeEm: Boolean(curr.em && keep !== 'em'),
    closeNotes: Boolean(curr.notes && keep !== 'notes'),
  }
}
