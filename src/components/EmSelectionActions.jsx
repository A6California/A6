import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Reply, StickyNote } from 'lucide-react'
import { modifierLabel } from '../canvas-engine/shortcuts.js'
import { cleanQuote } from '../services/emQuote.js'

const GAP = 8
const EDGE = 8

/** The picked text, if the selection sits inside one of Em's replies in this panel. */
export function pickedInEmReply(selection, root) {
  if (!selection || selection.isCollapsed || !selection.rangeCount || !root) return null
  const range = selection.getRangeAt(0)
  const reply = (node) => (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.('[data-testid="em-message-assistant"]')
  const start = reply(range.startContainer)
  if (!start || start !== reply(range.endContainer) || !root.contains(start)) return null
  const text = cleanQuote(selection.toString())
  return text ? { text, range } : null
}

/** Where the pill goes: above the first picked line, or below the last when there is no room above. */
export function pillPosition({ rects, pill, bounds }) {
  const first = rects[0]
  const last = rects[rects.length - 1]
  let top = first.top - pill.height - GAP
  if (top < bounds.top + EDGE) top = last.bottom + GAP
  const left = Math.min(Math.max(first.left, bounds.left + EDGE), bounds.right - pill.width - EDGE)
  return { top: Math.round(top), left: Math.round(left) }
}

/**
 * A small pill over text picked in Em's reply: Put on board, or Reply.
 * ⌘B and ⌘L do the same while the text is picked. Copy stays ⌘C.
 */
export function EmSelectionActions({ rootRef, onPutOnBoard, onReply }) {
  const [picked, setPicked] = useState(null)
  const [pos, setPos] = useState(null)
  const pressing = useRef(false)
  const pillRef = useRef(null)
  const mod = modifierLabel()

  const read = useCallback(() => {
    if (pressing.current) return
    setPicked(pickedInEmReply(window.getSelection?.(), rootRef.current))
  }, [rootRef])

  useEffect(() => {
    const root = rootRef.current
    const down = (e) => { if (!pillRef.current?.contains(e.target)) { pressing.current = true; setPicked(null) } }
    const up = () => { if (!pressing.current) return; pressing.current = false; requestAnimationFrame(read) }
    document.addEventListener('selectionchange', read)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('pointerup', up, true)
    root?.addEventListener('scroll', read, { passive: true })
    window.addEventListener('resize', read)
    return () => {
      document.removeEventListener('selectionchange', read)
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('pointerup', up, true)
      root?.removeEventListener('scroll', read)
      window.removeEventListener('resize', read)
    }
  }, [read, rootRef])

  useLayoutEffect(() => {
    const pill = pillRef.current
    const root = rootRef.current
    if (!picked || !pill || !root) { setPos(null); return }
    const rects = [...picked.range.getClientRects()].filter((r) => r.width > 0)
    const bounds = root.getBoundingClientRect()
    if (!rects.length || rects[rects.length - 1].bottom < bounds.top || rects[0].top > bounds.bottom) { setPos(null); return }
    setPos(pillPosition({ rects, pill: pill.getBoundingClientRect(), bounds }))
  }, [picked, rootRef])

  const act = useCallback((run) => {
    if (!picked) return
    const { text } = picked
    window.getSelection?.()?.removeAllRanges()
    setPicked(null)
    run(text)
  }, [picked])

  useEffect(() => {
    if (!picked) return undefined
    const onKey = (e) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return
      const key = e.key.toLowerCase()
      if (key !== 'b' && key !== 'l') return
      e.preventDefault()
      e.stopPropagation()
      act(key === 'b' ? onPutOnBoard : onReply)
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [picked, act, onPutOnBoard, onReply])

  if (!picked) return null
  return createPortal(
    <div
      ref={pillRef}
      className="em-pick-actions"
      data-testid="em-pick-actions"
      role="toolbar"
      aria-label="Picked text"
      style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden', top: 0, left: 0 }}
      onPointerDown={(e) => e.preventDefault()}
    >
      <button type="button" className="em-pick-actions__button" data-testid="em-pick-board" title={`Put on board (${mod}B)`} onClick={() => act(onPutOnBoard)}>
        <StickyNote size={14} strokeWidth={1.65} aria-hidden="true" />
        <span>Put on board</span>
      </button>
      <span className="em-pick-actions__rule" aria-hidden="true" />
      <button type="button" className="em-pick-actions__button" data-testid="em-pick-reply" title={`Reply (${mod}L)`} onClick={() => act(onReply)}>
        <Reply size={14} strokeWidth={1.65} aria-hidden="true" />
        <span>Reply</span>
      </button>
    </div>,
    document.body,
  )
}
