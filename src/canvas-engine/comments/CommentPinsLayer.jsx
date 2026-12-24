/**
 * Comment pins on the canvas, in screen space: a small marker at each pin's
 * anchor (same size at any zoom, above shapes), the first line on hover, a dot
 * when Em replied and the thread is unread, drag-to-move with shape re-attach
 * and Cmd+Z undo, the composer for a new pin, and the on-board reply card.
 *
 * A click with the Comment tool (C) starts a comment (useInteraction.js). Clicking a pin opens its on-board reply
 * card; dragging past a small dead zone moves the pin.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { pinHasUnread, pinPosition, shapeLabel } from '../../../shared/commentPins.js'
import { KIND_WORDS } from '../../../shared/boardGlance.js'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import { CommentPinCard } from './CommentPinCard.jsx'
import {
  PIN_DRAG_THRESHOLD,
  buildPinMovePatch,
  capturePinAnchor,
  isSamePinAnchor,
  placeCommentComposer,
  placePinPreview,
} from './commentPinCardPlacement.js'
import { useCommentPins } from './commentPinsStore.js'
import './comments.css'

const SETTLE_MS = 700
const KEEP_OPEN_SELECTORS = '.nce-comment-card, .nce-comment-pin, .nce-comment-composer, .nce-comment-resolved-toggle'

function firstLine(text) {
  const line = String(text || '').split('\n').find((l) => l.trim()) || ''
  return line.length > 90 ? `${line.slice(0, 89).trimEnd()}…` : line
}

function toScreen(point, camera) {
  return { left: (point.x + camera.x) * camera.z, top: (point.y + camera.y) * camera.z }
}

function stop(e) {
  e.stopPropagation()
}

function dropTargetLabel(shape) {
  if (!shape) return 'Detached from shape'
  const text = shapeLabel(shape) || KIND_WORDS[shape.type] || 'shape'
  return `Attach to “${text}”`
}

/** Close an open comment card or sidebar pin thread on outside canvas click. */
function useCloseCommentOnOutsideClick(activePinId, activeSurface) {
  useEffect(() => {
    if (!activePinId) return undefined
    const onPointerDown = (e) => {
      if (e.button !== 0) return
      const target = e.target
      if (target?.closest?.(KEEP_OPEN_SELECTORS)) return
      if (activeSurface === 'sidebar' && !target?.closest?.('.nce-root')) return
      useCommentPins.getState().closeThread()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [activePinId, activeSurface])
}

/**
 * Drag a comment pin past PIN_DRAG_THRESHOLD to move it; a still click opens or
 * toggles its on-board card. Dropping on a shape re-attaches; empty canvas detaches.
 * Pushes an undo/redo step onto the canvas history stack.
 */
function usePinDrag({ camera, viewportRef, hitTest, onDropMoved }) {
  const [dragging, setDragging] = useState(null)
  const cameraRef = useRef(camera)
  cameraRef.current = camera
  const hitTestRef = useRef(hitTest)
  hitTestRef.current = hitTest
  const cleanupRef = useRef(null)

  useEffect(() => () => cleanupRef.current?.(), [])

  const hitShapeAtBoardPoint = useCallback((boardX, boardY) => {
    const fn = hitTestRef.current
    const rect = viewportRef?.current?.getBoundingClientRect()
    if (!fn || !rect) return null
    const cam = cameraRef.current ?? useCanvasStore.getState().camera
    const clientX = rect.left + (boardX + cam.x) * cam.z
    const clientY = rect.top + (boardY + cam.y) * cam.z
    return fn(clientX, clientY)
  }, [viewportRef])

  const startPinPointer = useCallback((pin, startPos, e) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    cleanupRef.current?.()

    const before = capturePinAnchor(pin, startPos)
    const startClientX = e.clientX
    const startClientY = e.clientY
    let moved = false
    let latest = { x: startPos.x, y: startPos.y, targetShape: null }

    const onMove = (ev) => {
      const dxScreen = ev.clientX - startClientX
      const dyScreen = ev.clientY - startClientY
      if (!moved && Math.hypot(dxScreen, dyScreen) < PIN_DRAG_THRESHOLD) return
      if (!moved) {
        moved = true
        const state = useCommentPins.getState()
        if (state.activeSurface === 'card' && state.activePinId === pin.id) state.closeThread()
      }
      const z = (cameraRef.current ?? useCanvasStore.getState().camera).z || 1
      const x = Math.round(startPos.x + dxScreen / z)
      const y = Math.round(startPos.y + dyScreen / z)
      const targetShape = hitShapeAtBoardPoint(x, y)
      latest = { x, y, targetShape }
      setDragging({ pinId: pin.id, x, y, targetShape })
    }

    const finish = (cancelled) => {
      cleanup()
      setDragging(null)
      if (cancelled) return
      const store = useCommentPins.getState()
      if (!moved) {
        if (store.activePinId === pin.id && store.activeSurface === 'card') store.closeThread()
        else store.openPin(pin.id)
        return
      }
      const after = buildPinMovePatch({ x: latest.x, y: latest.y }, latest.targetShape)
      if (isSamePinAnchor(before, after)) return
      onDropMoved?.(pin.id)
      store.movePin(pin.id, after)
      history.push({
        label: 'Move comment pin',
        apply() { useCommentPins.getState().movePin(pin.id, after) },
        revert() { useCommentPins.getState().movePin(pin.id, before) },
      })
    }

    const onUp = () => finish(false)
    const onCancel = () => finish(true)
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onCancel, true)
      cleanupRef.current = null
    }
    cleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onCancel, true)
  }, [hitShapeAtBoardPoint, onDropMoved])

  return { dragging, startPinPointer }
}

function useElementBoxSize(ref, resetKey) {
  const [size, setSize] = useState(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return undefined

    const measure = () => {
      const w = el.offsetWidth
      const h = el.offsetHeight
      if (!(w > 0 && h > 0)) return
      setSize((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }))
    }

    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref, resetKey])

  return size
}

function resolveLayerViewport(cardEl, viewportW, viewportH) {
  if (viewportW > 0 && viewportH > 0) return { w: viewportW, h: viewportH }
  const rect = cardEl?.closest?.('.nce-comment-layer')?.getBoundingClientRect?.()
  if (rect && rect.width > 0 && rect.height > 0) return { w: rect.width, h: rect.height }
  return { w: viewportW, h: viewportH }
}

function CommentComposer({ composer, camera, viewportW = 0, viewportH = 0 }) {
  const submitComment = useCommentPins((s) => s.submitComment)
  const cancelComment = useCommentPins((s) => s.cancelComment)
  const [text, setText] = useState('')
  const ref = useRef(null)
  const cardRef = useRef(null)
  const measured = useElementBoxSize(cardRef, composer)
  const at = toScreen(composer, camera)
  const vp = resolveLayerViewport(cardRef.current, viewportW, viewportH)
  const pos = placeCommentComposer({
    pinLeft: at.left,
    pinTop: at.top,
    viewportW: vp.w,
    viewportH: vp.h,
    ...(measured ? { composerW: measured.w, composerH: measured.h } : {}),
  })

  useEffect(() => {
    setText('')
    const id = requestAnimationFrame(() => ref.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(id)
  }, [composer])

  // A click elsewhere with nothing typed closes the composer (no pin is left behind).
  useEffect(() => {
    const onDown = (e) => {
      if (cardRef.current?.contains(e.target)) return
      if (!ref.current?.value.trim()) cancelComment()
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [cancelComment])

  return (
    <>
      <div className="nce-comment-pin nce-comment-pin--draft" style={at} aria-hidden="true" />
      <form
        ref={cardRef}
        className="nce-comment-composer"
        data-testid="comment-composer"
        style={{ left: pos.left, top: pos.top, marginLeft: 0, maxWidth: 'calc(100% - 24px)' }}
        onPointerDown={stop}
        onPointerUp={stop}
        onClick={stop}
        onDoubleClick={stop}
        onSubmit={(e) => {
          e.preventDefault()
          submitComment(text)
        }}
      >
        {composer.label && (
          <span className="nce-comment-composer__on" data-testid="comment-composer-on">On “{composer.label}”</span>
        )}
        <textarea
          ref={ref}
          data-testid="comment-composer-input"
          aria-label="Comment for Em"
          placeholder="Ask Em about this…"
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              cancelComment()
              return
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              e.stopPropagation()
              submitComment(text)
            }
          }}
        />
        <span className="nce-comment-composer__hint">Enter to send · Esc to cancel</span>
      </form>
    </>
  )
}

/** Where the hover preview should open for this pin, measured against the canvas edges. */
function measurePinPreview(button) {
  const preview = button?.querySelector('.nce-comment-pin__card')
  const layer = button?.closest('.nce-comment-layer')
  if (!preview || !layer) return null
  const pinRect = button.getBoundingClientRect()
  const layerRect = layer.getBoundingClientRect()
  return placePinPreview({
    pinLeft: pinRect.left - layerRect.left,
    pinTop: pinRect.bottom - layerRect.top,
    previewW: preview.offsetWidth,
    previewH: preview.offsetHeight,
    viewportW: layerRect.width,
  })
}

function usePinPreviewPlacement() {
  const [placement, setPlacement] = useState({ side: 'right', below: false })
  const place = useCallback((e) => {
    const next = measurePinPreview(e.currentTarget)
    if (next) setPlacement(next)
  }, [])
  const className = [
    'nce-comment-pin__card',
    placement.side === 'left' && 'nce-comment-pin__card--left',
    placement.below && 'nce-comment-pin__card--below',
  ].filter(Boolean).join(' ')
  return { place, className }
}

function CommentPinButton({ pin, n, at, isActive, isDragging, dragTargetShape, camera, onPointerDown }) {
  const unread = pinHasUnread(pin)
  const line = firstLine(pin.text)
  const showDragBadge = isDragging && (Boolean(dragTargetShape) || Boolean(pin.shapeId))
  const preview = usePinPreviewPlacement()

  return (
    <button
      type="button"
      className={[
        'nce-comment-pin',
        isActive && 'is-active',
        pin.resolved && 'is-resolved',
        isDragging && 'is-dragging',
      ].filter(Boolean).join(' ')}
      data-testid="comment-pin"
      data-pin-id={pin.id}
      data-active={isActive ? 'true' : 'false'}
      data-dragging={isDragging ? 'true' : 'false'}
      style={toScreen(at, camera)}
      aria-label={`Comment ${n}: ${line}`}
      onPointerEnter={preview.place}
      onFocus={preview.place}
      onPointerDown={(e) => onPointerDown(pin, at, e)}
      onPointerUp={stop}
      onDoubleClick={stop}
      onClick={(e) => {
        e.stopPropagation()
        // Pointer clicks are handled in pointerup (after dead-zone check); keyboard Enter/Space has detail === 0.
        if (e.detail !== 0) return
        const store = useCommentPins.getState()
        if (store.activePinId === pin.id && store.activeSurface === 'card') store.closeThread()
        else store.openPin(pin.id)
      }}
    >
      <span className="nce-comment-pin__n">{n}</span>
      {unread && <span className="nce-comment-pin__dot" data-testid="comment-pin-unread" />}
      {!isDragging && !isActive && line && <span className={preview.className} role="tooltip">{line}</span>}
      {showDragBadge && (
        <span className="nce-comment-pin__drag-badge" data-testid="comment-pin-drag-badge">
          {dropTargetLabel(dragTargetShape)}
        </span>
      )}
    </button>
  )
}

function filterShownPins(placed, showResolved, currentPageId) {
  return placed.filter(({ pin }) => (showResolved || !pin.resolved)
    && (!pin.pageId || !currentPageId || pin.pageId === currentPageId))
}

function findActivePinEntry(placed, activeSurface, activePinId, dragging) {
  if (activeSurface !== 'card' || !activePinId) return null
  return placed.find(({ pin }) => pin.id === activePinId && dragging?.pinId !== pin.id)
}

function CommentPinsCameraContent({
  camera: cameraProp,
  boardId,
  placed,
  showResolved,
  currentPageId,
  activePinId,
  activeSurface,
  dragging,
  startPinPointer,
  composer,
  viewportW,
  viewportH,
  shapesMap,
}) {
  const storeCamera = useCanvasStore((s) => (cameraProp ? null : s.camera))
  const camera = cameraProp ?? storeCamera
  const shown = filterShownPins(placed, showResolved, currentPageId)
  const activeEntry = findActivePinEntry(placed, activeSurface, activePinId, dragging)

  return (
    <>
      {shown.map(({ pin, n, at }) => {
        const isDragging = dragging?.pinId === pin.id
        const renderAt = isDragging ? { x: dragging.x, y: dragging.y } : at
        return (
          <CommentPinButton
            key={pin.id}
            pin={pin}
            n={n}
            at={renderAt}
            isActive={pin.id === activePinId}
            isDragging={isDragging}
            dragTargetShape={isDragging ? dragging.targetShape : null}
            camera={camera}
            onPointerDown={startPinPointer}
          />
        )
      })}
      {activeEntry && (
        <CommentPinCard
          boardId={boardId}
          pin={activeEntry.pin}
          pinNumber={activeEntry.n}
          position={activeEntry.at}
          camera={camera}
          viewportW={viewportW}
          viewportH={viewportH}
          shapesMap={shapesMap}
        />
      )}
      {composer && (
        <CommentComposer
          composer={composer}
          camera={camera}
          viewportW={viewportW}
          viewportH={viewportH}
        />
      )}
    </>
  )
}

export function CommentPinsLayer({
  boardId,
  camera,
  shapesMap,
  currentPageId,
  viewportRef,
  viewportW = 0,
  viewportH = 0,
  hitTest = null,
}) {
  const pins = useCommentPins((s) => s.pins)
  const board = useCommentPins((s) => s.board)
  const activePinId = useCommentPins((s) => s.activePinId)
  const activeSurface = useCommentPins((s) => s.activeSurface)
  const showResolved = useCommentPins((s) => s.showResolved)
  const composer = useCommentPins((s) => s.composer)
  const load = useCommentPins((s) => s.load)
  const setShowResolved = useCommentPins((s) => s.setShowResolved)
  const updatePin = useCommentPins((s) => s.updatePin)
  const settle = useCommentPins((s) => s.settle)
  const lastLive = useRef(new Map())

  useEffect(() => {
    if (boardId) load(boardId)
  }, [boardId, load])

  useCloseCommentOnOutsideClick(board === boardId ? activePinId : null, activeSurface)

  const handleDropMoved = useCallback((pinId) => {
    lastLive.current.delete(pinId)
  }, [])
  const { dragging, startPinPointer } = usePinDrag({
    camera,
    viewportRef,
    hitTest,
    onDropMoved: handleDropMoved,
  })

  const ours = board === boardId ? pins : []
  const placed = useMemo(() => ours.map((pin, index) => ({
    pin,
    n: index + 1,
    at: pinPosition(pin, shapesMap),
  })), [ours, shapesMap])

  // Remember where each shape-anchored pin last was. When its shape goes away,
  // save that spot so the pin stays where the user last saw it.
  useEffect(() => {
    for (const { pin, at } of placed) {
      if (at.live) {
        lastLive.current.set(pin.id, at)
        continue
      }
      const last = lastLive.current.get(pin.id)
      if (!last) continue
      lastLive.current.delete(pin.id)
      if (last.x !== pin.x || last.y !== pin.y) updatePin(pin.id, { x: last.x, y: last.y })
    }
  }, [placed, updatePin])

  // After a shape moves, write the pin's new spot (debounced; pins only, never the board).
  useEffect(() => {
    if (!ours.some((pin) => pin.shapeId)) return undefined
    const timer = setTimeout(() => settle(shapesMap), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [shapesMap, ours, settle])

  const resolvedCount = ours.filter((pin) => pin.resolved).length
  const hasPinsOrComposer = ours.length > 0 || Boolean(composer)

  return (
    <div className="nce-comment-layer" data-testid="comment-pins-layer">
      {hasPinsOrComposer && (
        <CommentPinsCameraContent
          camera={camera}
          boardId={boardId}
          placed={placed}
          showResolved={showResolved}
          currentPageId={currentPageId}
          activePinId={activePinId}
          activeSurface={activeSurface}
          dragging={dragging}
          startPinPointer={startPinPointer}
          composer={composer}
          viewportW={viewportW}
          viewportH={viewportH}
          shapesMap={shapesMap}
        />
      )}
      {resolvedCount > 0 && (
        <button
          type="button"
          className="nce-comment-resolved-toggle"
          data-testid="comment-pins-show-resolved"
          aria-pressed={showResolved}
          onPointerDown={stop}
          onPointerUp={stop}
          onClick={(e) => {
            e.stopPropagation()
            setShowResolved(!showResolved)
          }}
        >
          {showResolved ? 'Hide resolved comments' : `Show resolved comments (${resolvedCount})`}
        </button>
      )}
    </div>
  )
}
