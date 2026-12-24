/**
 * A6 Canvas Engine — Portal Shape
 *
 * Clickable card that links to another canvas (project, daily, home, or URL).
 * Mirrors PortalShapeUtil.
 */
import { useCallback, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useCanvasStore } from '../core/store'
import { transientKeys } from '../utils/transientKeys'

const PORTAL_DRAG_SLOP_SQ = 16 // 4px screen deadzone before a click becomes a drag

/**
 * Resolves what activating a portal should do:
 * - `{ kind: 'external', url }` for `type === 'url'` with an http(s) URL (case-insensitive)
 * - `{ kind: 'internal', path }` for safe relative A6 routes (no scheme, no `//` host)
 * - `null` when empty or unsafe (`javascript:`, `data:`, `//evil.com`, etc.)
 */
export function resolvePortalAction(href, type = 'url') {
  const target = typeof href === 'string' ? href.trim() : ''
  if (!target) return null
  const isUrlType = typeof type === 'string' && type.toLowerCase() === 'url'
  if (isUrlType && /^https?:\/\//i.test(target)) {
    return { kind: 'external', url: target }
  }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith('//')) {
    // A portal opens a board in A6. An address on another site is not one.
    return { kind: 'internal', path: target }
  }
  return null
}

function canStartPortalPointer(e) {
  if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false
  if (transientKeys.spacePan) return false
  return useCanvasStore.getState().currentTool === 'select'
}

function isMatchingPointer(ev, gesture) {
  return gesture.pointerId == null || ev.pointerId == null || ev.pointerId === gesture.pointerId
}

function isStationaryPortalRelease(ev, gesture) {
  if (gesture.moved) return false
  const dx = ev.clientX - gesture.x
  const dy = ev.clientY - gesture.y
  if (dx * dx + dy * dy >= PORTAL_DRAG_SLOP_SQ) return false
  if (gesture.shapeX != null) {
    const cur = useCanvasStore.getState().shapes[gesture.shapeId]
    if (cur && (cur.x !== gesture.shapeX || cur.y !== gesture.shapeY)) return false
  }
  return true
}

export function PortalShape({ shape }) {
  const navigate = useNavigate()
  const { label = 'Open canvas', href = '', type = 'url' } = shape.props
  const gestureRef = useRef(null)
  const suppressClickRef = useRef(false)
  const suppressTimerRef = useRef(null)

  const activate = useCallback(() => {
    const action = resolvePortalAction(href, type)
    if (!action) return
    if (action.kind === 'external') {
      window.open(action.url, '_blank', 'noopener,noreferrer')
      return
    }
    navigate(action.path)
  }, [href, type, navigate])

  const activateRef = useRef(activate)
  activateRef.current = activate

  const clearClickSuppress = useCallback(() => {
    suppressClickRef.current = false
    if (suppressTimerRef.current !== null) {
      clearTimeout(suppressTimerRef.current)
      suppressTimerRef.current = null
    }
  }, [])

  const armClickSuppress = useCallback(() => {
    clearClickSuppress()
    suppressClickRef.current = true
    suppressTimerRef.current = setTimeout(() => {
      suppressClickRef.current = false
      suppressTimerRef.current = null
    }, 0)
  }, [clearClickSuppress])

  const clearPointerGesture = useCallback(() => {
    const g = gestureRef.current
    if (!g) return
    window.removeEventListener('pointermove', g.onMove)
    window.removeEventListener('pointerup', g.onEnd)
    window.removeEventListener('pointercancel', g.onEnd)
    gestureRef.current = null
  }, [])

  useEffect(() => () => {
    clearPointerGesture()
    clearClickSuppress()
  }, [clearPointerGesture, clearClickSuppress])

  // `.nce-root` captures pointerdown for drag/selection, swallowing the DOM
  // click event on `.nce-portal`. Bubble pointerdown so canvas drag-move still
  // works, and activate on a stationary bubble-phase window pointerup.
  const handlePointerDown = useCallback((e) => {
    clearClickSuppress()
    clearPointerGesture()
    if (!canStartPortalPointer(e)) return
    const cur = useCanvasStore.getState().shapes[shape.id]
    const gesture = {
      shapeId: shape.id,
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      shapeX: cur ? cur.x : null,
      shapeY: cur ? cur.y : null,
      moved: false,
      onMove: null,
      onEnd: null,
    }
    gesture.onMove = (ev) => {
      if (!isMatchingPointer(ev, gesture)) return
      const dx = ev.clientX - gesture.x
      const dy = ev.clientY - gesture.y
      if (dx * dx + dy * dy >= PORTAL_DRAG_SLOP_SQ) gesture.moved = true
    }
    gesture.onEnd = (ev) => {
      if (!isMatchingPointer(ev, gesture)) return
      clearPointerGesture()
      if (ev.type !== 'pointerup') return
      armClickSuppress()
      if (isStationaryPortalRelease(ev, gesture)) activateRef.current()
    }
    gestureRef.current = gesture
    window.addEventListener('pointermove', gesture.onMove)
    window.addEventListener('pointerup', gesture.onEnd)
    window.addEventListener('pointercancel', gesture.onEnd)
  }, [shape.id, armClickSuppress, clearClickSuppress, clearPointerGesture])

  const handleClick = useCallback(() => {
    if (suppressClickRef.current) {
      clearClickSuppress()
      return
    }
    activate()
  }, [activate, clearClickSuppress])

  const handleKeyDown = useCallback((e) => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    e.stopPropagation()
    activate()
  }, [activate])

  return (
    <div
      className="nce-portal"
      onPointerDown={handlePointerDown}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      role="button"
      tabIndex={0}
    >
      <svg className="nce-portal__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        {type === 'project' ? (
          <path d="M3 7h18M3 12h18M3 17h12" />
        ) : type === 'daily' ? (
          <path d="M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" />
        ) : (
          <>
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
            <polyline points="15 3 21 3 21 9" />
            <line x1="10" y1="14" x2="21" y2="3" />
          </>
        )}
      </svg>
      <div className="nce-portal__label">{label}</div>
    </div>
  )
}
