/**
 * Expand a document position to a word selection inside its textblock (TipTap).
 * Uses chain API only — no direct prosemirror-state import (resolution varies by install).
 *
 * @param {import('@tiptap/core').Editor} editor
 * @param {number} docPos - absolute position from posAtCoords
 */
export function selectWordAtProseMirrorPos(editor, docPos) {
  const { state } = editor.view
  const $pos = state.doc.resolve(docPos)
  if (!$pos.parent.isTextblock) {
    editor.chain().setTextSelection(docPos).focus().run()
    return
  }
  const parent = $pos.parent
  const text = parent.textBetween(0, parent.content.size, '', '\ufffc')
  const o = Math.max(0, Math.min($pos.parentOffset, text.length))
  let s = o
  let e = o
  const isWordChar = (ch) => /[\w\u00C0-\u024F]/.test(ch)
  while (s > 0 && isWordChar(text[s - 1])) s--
  while (e < text.length && isWordChar(text[e])) e++
  const base = docPos - $pos.parentOffset
  const from = base + s
  const to = base + e
  if (from >= to) {
    editor.chain().setTextSelection(docPos).focus().run()
    return
  }
  editor.chain().setTextSelection({ from, to }).focus().run()
}
