/**
 * Apply pointer intent to a TipTap editor after mount (caret or word on double-click).
 * Retries across animation frames until posAtCoords succeeds — layout may lag one frame.
 */
import { selectWordAtProseMirrorPos } from './selectWordAtProseMirrorPos'

function clamp(n, lo, hi) {
  return Math.min(Math.max(n, lo), hi)
}

/**
 * Single attempt: map screen coords to doc position and set selection.
 * @returns {boolean} true if coords resolved to a position inside the editor
 */
export function tryApplyTipTapEditingIntentOnce(editor, intent) {
  if (!editor?.view?.dom?.isConnected) return false

  if (intent == null || intent.clientX == null || intent.clientY == null) {
    try {
      editor.chain().focus('end').run()
    } catch (_) { /* ignore */ }
    return true
  }

  const dom = editor.view.dom
  const r = dom.getBoundingClientRect()
  const lx = clamp(intent.clientX, r.left + 2, r.right - 2)
  const ly = clamp(intent.clientY, r.top + 2, r.bottom - 2)

  const pos =
    editor.view.posAtCoords({ left: lx, top: ly }) ??
    editor.view.posAtCoords({ left: intent.clientX, top: intent.clientY })

  if (pos == null) return false

  try {
    if (intent.isDoubleClick) {
      selectWordAtProseMirrorPos(editor, pos.pos)
    } else {
      editor.chain().setTextSelection(pos.pos).focus().run()
    }
  } catch (_) {
    return false
  }
  return true
}

/**
 * Retry placement over several rAF ticks so ProseMirror layout is ready.
 *
 * @returns {() => void} cancel function
 */
export function scheduleApplyTipTapEditingIntent(editor, intent, opts = {}) {
  const maxFrames = opts.maxFrames ?? 12
  const sessionRef = opts.sessionRef
  const session = opts.session
  let cancelled = false
  let frame = 0
  let rafId = null

  const tick = () => {
    if (cancelled) return
    if (sessionRef != null && session != null && sessionRef.current !== session) return
    if (!editor?.view?.dom?.isConnected) return

    const ok = tryApplyTipTapEditingIntentOnce(editor, intent)
    if (ok) return

    frame += 1
    if (frame >= maxFrames) {
      try {
        editor.chain().focus('end').run()
      } catch (_) { /* ignore */ }
      return
    }
    rafId = requestAnimationFrame(tick)
  }

  rafId = requestAnimationFrame(() => {
    rafId = requestAnimationFrame(tick)
  })

  return () => {
    cancelled = true
    if (rafId != null) cancelAnimationFrame(rafId)
  }
}
