import { useEffect, useRef } from 'react'
import { insertDictation, clearGhost, beginGhost, updateGhost, lastDictation, toggleOriginal, fitText } from './extension.js'

/**
 * Places dictation can write into. A surface registers while it can take
 * text; dictation goes to the one that has focus.
 *
 * - kind 'editor': a TipTap editor with the Dictation extension. Live words
 *   show grey at its caret; the insert is two undo steps (raw, then tidied).
 * - kind 'text': a plain <textarea> (Em's composer). Live words ride in the
 *   pill; the text lands over the selection on stop, as native edits so ⌘Z
 *   steps back through them and React hears them through onChange.
 *
 * `oneParagraph` targets (mind-map nodes) take paragraph breaks as spaces.
 */
const targets = new Map()
const goneListeners = new Set()

export function registerTarget(target) {
  targets.set(target.id, target)
  return () => {
    if (targets.get(target.id) !== target) return
    if (target.kind === 'text') detachSession(target)
    targets.delete(target.id)
    for (const listener of goneListeners) listener(target)
  }
}

export function onTargetGone(listener) {
  goneListeners.add(listener)
  return () => goneListeners.delete(listener)
}

export function targetById(id) {
  return targets.get(id) || null
}

export function targetElement(target) {
  if (!target) return null
  if (target.kind === 'editor') return target.editor && !target.editor.isDestroyed ? target.editor.view.dom : null
  return target.getElement() || null
}

function isWritable(target) {
  if (target.kind === 'editor') return !target.editor.isDestroyed && target.editor.isEditable
  const el = target.getElement()
  return Boolean(el && el.isConnected && !el.disabled && !el.readOnly)
}

/** Still registered and still takes text: safe to commit into. */
export function isLive(target) {
  return Boolean(target) && targets.get(target.id) === target && isWritable(target)
}

/** The registered target that holds focus, or null. */
export function focusedTarget(active = globalThis.document?.activeElement) {
  if (!active) return null
  for (const target of targets.values()) {
    const el = targetElement(target)
    if (el && (el === active || el.contains(active)) && isWritable(target)) return target
  }
  return null
}

export function oneParagraph(text) {
  return String(text).replace(/[\t ]*(?:\r?\n[\t ]*)+/g, ' ')
}

/** Where a text target's live session started and currently tracks its selection. */
const textSessions = new WeakMap()
const textLast = new WeakMap()
const textLastSeenValue = new WeakMap()
const targetChangeListeners = new WeakMap()

export function onTargetChange(target, listener) {
  if (!target) return () => {}
  let listeners = targetChangeListeners.get(target)
  if (!listeners) {
    listeners = new Set()
    targetChangeListeners.set(target, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) targetChangeListeners.delete(target)
  }
}

export function notifyTargetChange(target) {
  if (!target) return
  if (target.kind === 'text') {
    const el = target.getElement()
    if (el) textLastSeenValue.set(target, el.value)
    if (textLast.get(target) && !textOps.last(target)) textLast.delete(target)
  }
  const listeners = targetChangeListeners.get(target)
  if (!listeners) return
  for (const listener of listeners) listener()
}

function syncTextSession(t) {
  const session = textSessions.get(t)
  const el = t.getElement()
  if (!session || !el) return
  session.start = el.selectionStart ?? el.value.length
  session.end = el.selectionEnd ?? el.value.length
}

function detachSession(t) {
  const session = textSessions.get(t)
  if (!session) return
  session.detach?.()
  textSessions.delete(t)
}

/** The text a textarea holds after inserting `text` over [start, end), fitted to the words around it. */
export function spliceText(value, start, end, text) {
  const lineEnd = value.indexOf('\n', end)
  const before = value.slice(value.lastIndexOf('\n', start - 1) + 1, start)
  const fitted = fitText(before, value.slice(end, lineEnd === -1 ? undefined : lineEnd))(text)
  return { value: value.slice(0, start) + fitted + value.slice(end), fitted }
}

const editorOps = {
  begin: (t) => beginGhost(t.editor),
  update: (t, snap) => updateGhost(t.editor, snap),
  clear: (t) => clearGhost(t.editor),
  insert: (t, result) => {
    insertDictation(t.editor, result)
    t.editor.commands.focus()
  },
  last: (t) => (t.editor.isDestroyed ? null : lastDictation(t.editor.state)),
  toggle: (t) => { if (!t.editor.isDestroyed) toggleOriginal(t.editor) },
}

/** Replaces [from, to) the way typing would, so it joins the textarea's own undo. */
function replaceRange(t, from, to, text) {
  const el = t.getElement()
  el.focus()
  el.setSelectionRange(from, to)
  if (globalThis.document.execCommand?.('insertText', false, text)) return
  t.setValue(el.value.slice(0, from) + text + el.value.slice(to))
  requestAnimationFrame(() => {
    const now = t.getElement()
    now?.focus()
    now?.setSelectionRange(from + text.length, from + text.length)
  })
}

const textOps = {
  begin: (t) => {
    detachSession(t)
    const el = t.getElement()
    if (!el) return
    const session = {
      start: el.selectionStart ?? el.value.length,
      end: el.selectionEnd ?? el.value.length,
      detach: null,
    }
    const sync = () => syncTextSession(t)
    const onDocSelection = () => {
      if (globalThis.document?.activeElement === el) sync()
    }
    el.addEventListener('input', sync)
    el.addEventListener('select', sync)
    el.addEventListener('selectionchange', sync)
    globalThis.document?.addEventListener('selectionchange', onDocSelection)
    session.detach = () => {
      el.removeEventListener('input', sync)
      el.removeEventListener('select', sync)
      el.removeEventListener('selectionchange', sync)
      globalThis.document?.removeEventListener('selectionchange', onDocSelection)
    }
    textSessions.set(t, session)
  },
  update: () => {},
  clear: (t) => detachSession(t),
  insert: async (t, { raw, cleaned, via }) => {
    const el = t.getElement()
    const length = el.value.length
    const session = textSessions.get(t) || { start: length, end: length }
    detachSession(t)
    const start = Math.min(session.start, length)
    const end = Math.min(Math.max(session.end, start), length)
    const rawFit = spliceText(el.value, start, end, raw).fitted
    const cleanFit = spliceText(el.value, start, end, cleaned || raw).fitted
    textLast.set(t, null)
    replaceRange(t, start, end, rawFit)
    if (cleanFit === rawFit) {
      notifyTargetChange(t)
      return
    }
    // React re-renders the controlled value between the two edits; a second edit in the same tick can be lost.
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const now = t.getElement()
    if (!now || now.value.slice(start, start + rawFit.length) !== rawFit) {
      notifyTargetChange(t)
      return
    }
    replaceRange(t, start, start + rawFit.length, cleanFit)
    textLast.set(t, { start, raw: rawFit, cleaned: cleanFit, via })
    notifyTargetChange(t)
  },
  last: (t) => {
    const last = textLast.get(t)
    const el = t.getElement()
    if (!last || !el) return null
    const at = (text) => el.value.slice(last.start, last.start + text.length) === text
    if (at(last.cleaned)) return { showing: 'cleaned', via: last.via }
    if (at(last.raw)) return { showing: 'raw', via: last.via }
    return null
  },
  toggle: (t) => {
    const last = textLast.get(t)
    const now = textOps.last(t)
    if (!last || !now) return
    const [from, to] = now.showing === 'cleaned' ? [last.cleaned, last.raw] : [last.raw, last.cleaned]
    replaceRange(t, last.start, last.start + from.length, to)
    notifyTargetChange(t)
  },
}

export function ops(target) {
  return target.kind === 'editor' ? editorOps : textOps
}

const editorIds = new WeakMap()
let nextEditorId = 0
function editorId(editor) {
  if (!editorIds.has(editor)) editorIds.set(editor, `editor:${(nextEditorId += 1)}`)
  return editorIds.get(editor)
}

/**
 * Registers a TipTap editor as a dictation target while it is editable.
 * `label` is what the pill says ("into Sticky note"); pass null to opt out.
 * A changing label (a title as you type) does not re-register.
 */
export function useEditorDictationTarget(editor, label, { id, oneParagraph: single = false } = {}) {
  const labelRef = useRef(label)
  labelRef.current = label
  const enabled = Boolean(label)
  useEffect(() => {
    if (!editor || editor.isDestroyed || !enabled) return undefined
    return registerTarget({
      id: id || editorId(editor),
      kind: 'editor',
      editor,
      get label() { return labelRef.current },
      oneParagraph: single,
    })
  }, [editor, enabled, id, single])
}

/** Registers a <textarea> whose value React owns through `setValue`. */
export function useTextDictationTarget(ref, setValue, { id, label }) {
  const latest = useRef(setValue)
  latest.current = setValue
  const targetRef = useRef(null)
  useEffect(() => {
    if (!id) return undefined
    const target = {
      id,
      kind: 'text',
      label,
      getElement: () => ref.current,
      setValue: (value) => latest.current(value),
    }
    targetRef.current = target
    textLastSeenValue.set(target, ref.current?.value ?? '')
    const unregister = registerTarget(target)
    return () => {
      if (targetRef.current === target) targetRef.current = null
      unregister()
    }
  }, [id, label, ref])
  useEffect(() => {
    const target = targetRef.current
    const el = ref.current
    if (!target || !el) return
    if (el.value === textLastSeenValue.get(target)) return
    textLastSeenValue.set(target, el.value)
    syncTextSession(target)
    notifyTargetChange(target)
  })
}
