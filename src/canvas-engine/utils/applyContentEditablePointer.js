/**
 * Place caret (and optionally select a word) in a contenteditable after it mounts.
 * Used when edit mode was opened via ShapeWrapper double-click — the real editor
 * did not exist at native dblclick time, so we replay placement with caretRangeFromPoint.
 *
 * @param {HTMLElement} el - contenteditable element
 * @param {{ clientX: number, clientY: number, isDoubleClick?: boolean } | null} intent
 */
export function applyContentEditablePointer(el, intent) {
  if (!el?.isConnected) return

  el.focus()

  if (intent == null || intent.clientX == null || intent.clientY == null) {
    const sel = window.getSelection()
    sel.removeAllRanges()
    const r = document.createRange()
    r.selectNodeContents(el)
    r.collapse(false)
    sel.addRange(r)
    return
  }

  // Clamp to element box: double-click coords come from the display div; padding /
  // one-frame layout can leave the point outside the contenteditable, so Chrome
  // returns offset 0 or the wrong node.
  const rect = el.getBoundingClientRect()
  const px = Math.min(Math.max(intent.clientX, rect.left + 2), rect.right - 2)
  const py = Math.min(Math.max(intent.clientY, rect.top + 2), rect.bottom - 2)

  let hit = document.caretRangeFromPoint?.(px, py)
  if (!hit || !el.contains(hit.startContainer)) {
    hit = document.caretRangeFromPoint?.(intent.clientX, intent.clientY)
  }
  const sel = window.getSelection()
  sel.removeAllRanges()

  if (!hit) {
    const r = document.createRange()
    r.selectNodeContents(el)
    r.collapse(false)
    sel.addRange(r)
    return
  }

  let container = hit.startContainer
  let offset = hit.startOffset

  if (container.nodeType === Node.ELEMENT_NODE && container === el) {
    const first = el.firstChild
    if (first?.nodeType === Node.TEXT_NODE) {
      container = first
      offset = Math.min(offset, first.textContent.length)
    } else {
      const r = document.createRange()
      r.selectNodeContents(el)
      r.collapse(false)
      sel.addRange(r)
      return
    }
  }

  if (container.nodeType !== Node.TEXT_NODE) {
    const r = document.createRange()
    r.selectNodeContents(el)
    r.collapse(false)
    sel.addRange(r)
    return
  }

  const text = container.textContent ?? ''
  const safeOff = Math.max(0, Math.min(offset, text.length))
  const caret = document.createRange()
  caret.setStart(container, safeOff)
  caret.collapse(true)

  if (!intent.isDoubleClick) {
    sel.addRange(caret)
    return
  }

  // Double-click: select word at caret (native dblclick never fired on this element).
  // 1) Chrome: Selection.modify with 'word'
  try {
    if (typeof sel.modify === 'function') {
      sel.addRange(caret)
      sel.modify('extend', 'backward', 'word')
      sel.modify('extend', 'forward', 'word')
      const t = sel.toString()
      if (t.length > 0 && /\S/.test(t)) return
    }
  } catch (_) { /* ignore */ }

  // 2) Fallback: Unicode letter run (includes most accented letters)
  sel.removeAllRanges()
  let s = safeOff
  let e = safeOff
  const isWordChar = (ch) => /[\w\u00C0-\u024F]/.test(ch)
  while (s > 0 && isWordChar(text[s - 1])) s--
  while (e < text.length && isWordChar(text[e])) e++
  if (s < e) {
    const wordRange = document.createRange()
    wordRange.setStart(container, s)
    wordRange.setEnd(container, e)
    sel.addRange(wordRange)
  } else {
    sel.addRange(caret)
  }
}
