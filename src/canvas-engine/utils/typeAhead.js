/**
 * Type-ahead for a shape that was just opened for editing.
 *
 * A shape opens for typing (a new note, a mind-map node after Tab, a shape just
 * drawn), but its editor only takes focus a few frames later. Letters typed in
 * that gap used to reach the canvas shortcuts instead: "Start" switched tools
 * and the label stayed empty. The canvas now holds those letters here, and the
 * editor takes them as soon as it has focus.
 *
 * Bounded on purpose: only printable keys, only for the shape that just opened,
 * and only for a short window. After that, keys behave as they always did.
 */

/** How long after a shape opens its editor may still be catching up. */
export const TYPE_AHEAD_WINDOW_MS = 700

let armed = null // { id, at, leaving }
let held = ''

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/** A shape just opened for editing: start (or restart) its type-ahead window. */
export function armTypeAhead(id) {
  held = ''
  // The field the person was typing in when the next shape opened (Tab or Enter
  // in a mind map). It is still focused for a moment, but its words are done.
  const leaving = typeof document !== 'undefined' ? document.activeElement : null
  armed = id ? { id, at: now(), leaving } : null
}

/**
 * True when a key typed now should be held for the shape that just opened:
 * focus is nowhere yet, or still on the field the person has just left.
 */
export function shouldHoldTypeAhead(editingId, focusedEl, isTypingControl) {
  if (!typeAheadOpenFor(editingId)) return false
  return !isTypingControl(focusedEl) || focusedEl === armed.leaving
}

/** True when a printable key typed now belongs to the shape that just opened. */
export function typeAheadOpenFor(editingId) {
  return !!armed && armed.id === editingId && now() - armed.at < TYPE_AHEAD_WINDOW_MS
}

/** The key as the person typed it, or '' when it is not plain printable text. */
export function printableKey(e) {
  if (!e || e.metaKey || e.ctrlKey || e.altKey) return ''
  return typeof e.key === 'string' && e.key.length === 1 ? e.key : ''
}

/** Hold one typed letter for the shape. Returns true when it was held. */
export function holdTypeAhead(editingId, text) {
  if (!text || !typeAheadOpenFor(editingId)) return false
  held += text
  return true
}

/** The editor has focus: hand over what was typed before it did, once. */
export function takeTypeAhead(id) {
  if (!armed || armed.id !== id) return ''
  const text = held
  held = ''
  return text
}
