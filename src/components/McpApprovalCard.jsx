import { useLayoutEffect, useState } from 'react'
import { EmInlineApproval } from './MuseTaskChecklist.jsx'
import { answerMcpApproval, useMcpApproval } from '../services/mcpApproval.js'
import { useNotesPane } from '../services/notesPane.js'
import { useShell } from './ShellContext.js'
import { CANVAS_FRAME_MOVED_EVENT } from '../lib/canvas-frame.js'
import './muse-panel.css'
import './mcp-approval.css'

const CARD_MAX_WIDTH = 360
const CARD_GUTTER = 24

function isUsableRect(rect) {
  return Boolean(rect && rect.width >= 1 && rect.height >= 1)
}

function visibleRect(el) {
  if (!el) return null
  if (typeof getComputedStyle === 'function' && getComputedStyle(el).visibility === 'hidden') return null
  const rect = el.getBoundingClientRect()
  return isUsableRect(rect) ? rect : null
}

function sameAnchor(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  return a.x === b.x && a.top === b.top && a.maxWidth === b.maxWidth
}

/** Center + max-width for the approval card over the visible canvas box. */
export function computeApprovalAnchor(canvasRect, fallbackRect) {
  const rect = isUsableRect(canvasRect) ? canvasRect : isUsableRect(fallbackRect) ? fallbackRect : null
  if (!rect) return null
  return {
    x: Math.round(rect.left + rect.width / 2),
    top: Math.round(rect.top),
    maxWidth: Math.max(0, Math.min(CARD_MAX_WIDTH, Math.round(rect.width) - CARD_GUTTER)),
  }
}

function observeApprovalLayout(measure) {
  const canvasView = document.querySelector('.canvas-view')
  const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
  const observed = new Set()
  const syncObserved = () => {
    const targets = [
      document.querySelector('.nce-view'),
      document.querySelector('.nce-root'),
      document.querySelector('.canvas-view'),
    ].filter(Boolean)
    for (const el of targets) {
      if (observed.has(el)) continue
      resize?.observe(el)
      observed.add(el)
    }
  }
  const onChange = () => {
    syncObserved()
    measure()
  }
  syncObserved()
  const mutation = canvasView && typeof MutationObserver !== 'undefined'
    ? new MutationObserver(onChange)
    : null
  mutation?.observe(canvasView, { childList: true, attributes: true, attributeFilter: ['class', 'style'] })
  window.addEventListener('resize', onChange)
  window.addEventListener(CANVAS_FRAME_MOVED_EVENT, onChange)
  return () => {
    resize?.disconnect()
    mutation?.disconnect()
    window.removeEventListener('resize', onChange)
    window.removeEventListener(CANVAS_FRAME_MOVED_EVENT, onChange)
  }
}

function useApprovalAnchor(active, notesOpen, notesSide, notesFocus, emOpen) {
  const [anchor, setAnchor] = useState(null)
  useLayoutEffect(() => {
    if (!active || typeof document === 'undefined') {
      setAnchor(null)
      return undefined
    }
    const measure = () => {
      const primary = visibleRect(document.querySelector('.nce-view')) || visibleRect(document.querySelector('.nce-root'))
      const fallback = visibleRect(document.querySelector('.canvas-view'))
      const next = computeApprovalAnchor(primary, fallback)
      setAnchor((prev) => (sameAnchor(prev, next) ? prev : next))
    }
    measure()
    return observeApprovalLayout(measure)
  }, [active, notesOpen, notesSide, notesFocus, emOpen])
  return anchor
}

/** An outside agent's bulk change waits here, over the visible canvas, with Em's panel open or closed. */
export function McpApprovalCard({ surfaceId }) {
  const approval = useMcpApproval((s) => s.approval)
  const notesOpen = useNotesPane((s) => s.open)
  const notesSide = useNotesPane((s) => s.side)
  const notesFocus = useNotesPane((s) => s.focus)
  const emOpen = useShell()?.emOpen ?? false
  const active = Boolean(approval && approval.surfaceId === surfaceId)
  const anchor = useApprovalAnchor(active, notesOpen, notesSide, notesFocus, emOpen)
  if (!active) return null
  const style = anchor
    ? {
        left: `${anchor.x}px`,
        top: `calc(${anchor.top}px + var(--app-chrome-height, 44px) + var(--space-3, 12px))`,
        maxWidth: `${anchor.maxWidth}px`,
      }
    : undefined
  return (
    <div
      className="mcp-approval"
      style={style}
      data-testid="mcp-approval"
      role="dialog"
      aria-label="An outside agent asks first"
    >
      <p className="mcp-approval__who">{approval.agent || 'An outside agent'} asks first</p>
      <EmInlineApproval approval={approval} onAnswer={answerMcpApproval} />
    </div>
  )
}
