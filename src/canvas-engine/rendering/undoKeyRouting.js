/**
 * A6 Canvas Engine — undo/redo key routing around typing controls.
 *
 * Canvas shortcuts are suppressed while a typing control (Em reply box,
 * sidebar inputs, TipTap) holds focus. Undo/redo is the one exception: after a
 * Em turn the chat input keeps focus with no draft, and Cmd+Z pressed there
 * must still revert Em's canvas mutation (tenet 3 — same undo history as
 * human edits; UXR A6-210 failure 1). The carve-out only applies when the
 * control is EMPTY — a non-empty draft keeps native text undo untouched — and
 * (enforced at the call site via isTypingOutsideCanvas) only to controls
 * OUTSIDE the canvas: in-canvas editors like the mind-node label editor keep
 * their own text undo even when emptied.
 */

/** Cmd/Ctrl+Z (undo, +Shift = redo) or Cmd/Ctrl+Y (redo). */
export function isUndoRedoCombo(e) {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return false
  const key = typeof e.key === 'string' ? e.key.toLowerCase() : e.key
  return key === 'z' || key === 'y'
}

/** True when a typing control has no text a native text-undo could act on. */
export function isEmptyTypingTarget(el) {
  if (!el) return true
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return !el.value
  if (el.isContentEditable) return !(el.textContent || '').trim()
  return true
}
