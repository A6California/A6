/**
 * Connector pointer interaction — arrow draw, endpoint drag, snap hit-testing.
 * Extracted from useInteraction.js to keep the main hook manageable.
 */
import { addShapeCommand, history } from '../core/history'
import { isHidden, isMindNode } from '../mindmap/graph'
import {
  bindingFromCursor,
  computeConnectorPreview,
  connectorEdgeBandPage,
  connectorSnapPaddingPage,
  interiorAnchorFromPoint,
  isInteriorAnchor,
  pagePointsToLineShape,
  pointFromAnchor,
  resolvePort,
  snapBindingToShape,
} from '../utils/connectorGeometry'

function minDrawLengthPage(camera) {
  const z = Number(camera?.z)
  const effectiveZoom = Number.isFinite(z) && z > 0 ? Math.max(z, 0.25) : 1
  return 8 / effectiveZoom
}

function isConnectSnapTarget(shapes, s) {
  if (!s || !CONNECTOR_SNAP_TYPES.has(s.type)) return false
  return !(isMindNode(s) && isHidden(shapes, s.id))
}

function pointInConnectSnapBounds(s, px, py, pad) {
  const topExtra = s.type === 'document' ? 32 : 0
  const x = s.x - pad
  const y = s.y - pad - topExtra
  const w = s.w + pad * 2
  const h = s.h + pad * 2 + topExtra
  return px >= x && px <= x + w && py >= y && py <= y + h
}

export const LINE_STROKE_WEIGHTS = [1, 2, 4, 8]

export const LINE_STYLE_DEFAULTS = {
  color: '#2A2928',
  strokeWidth: 1,
  dash: 'solid',
}

export const ARROW_STYLE_DEFAULTS = {
  color: '#2A2928',
  strokeWidth: 2,
  dash: 'dashed',
  arrowheadEnd: 'arrow',
  arrowheadStart: 'none',
  routing: 'curved',
}

export const CONNECTOR_SNAP_TYPES = new Set([
  'note', 'text', 'document', 'primitive', 'frame', 'image', 'card', 'computed',
  // Mind-map nodes: an arrow between two nodes of one map is a Flow link.
  'mindnode',
])

export function mergeArrowStyle(arrowStyle = {}) {
  return {
    color: arrowStyle.color ?? ARROW_STYLE_DEFAULTS.color,
    strokeWidth: arrowStyle.strokeWidth ?? ARROW_STYLE_DEFAULTS.strokeWidth,
    dash: arrowStyle.dash ?? ARROW_STYLE_DEFAULTS.dash,
    arrowheadEnd: arrowStyle.arrowheadEnd ?? ARROW_STYLE_DEFAULTS.arrowheadEnd,
    arrowheadStart: arrowStyle.arrowheadStart ?? ARROW_STYLE_DEFAULTS.arrowheadStart,
    routing: arrowStyle.routing ?? ARROW_STYLE_DEFAULTS.routing,
  }
}

export function mergeLineStyle(lineStyle = {}) {
  return {
    color: lineStyle.color ?? LINE_STYLE_DEFAULTS.color,
    strokeWidth: lineStyle.strokeWidth ?? LINE_STYLE_DEFAULTS.strokeWidth,
    dash: lineStyle.dash ?? LINE_STYLE_DEFAULTS.dash,
  }
}

/** Snap `to` to nearest stepDeg multiple from `from`, preserving distance. */
export function snapPointToAngle(from, to, stepDeg = 45) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const len = Math.hypot(dx, dy)
  if (len < 1e-6) return { x: to.x, y: to.y }
  const angle = Math.atan2(dy, dx)
  const snapRad = (stepDeg * Math.PI) / 180
  const snapped = Math.round(angle / snapRad) * snapRad
  return { x: from.x + Math.cos(snapped) * len, y: from.y + Math.sin(snapped) * len }
}

/** Free point for the line tool — angle snap only; lines do not bind to shapes. */
function resolveLineDrawPoint({
  anchorPt,
  clientX,
  clientY,
  screenToPage,
  shiftKey,
}) {
  let pt = screenToPage(clientX, clientY)
  if (shiftKey) pt = snapPointToAngle(anchorPt, pt)
  return { point: pt, snap: null }
}

export function buildLinePreviewPayload(lineStyle, start, end) {
  const style = mergeLineStyle(lineStyle)
  return {
    x1: start.x,
    y1: start.y,
    x2: end.x,
    y2: end.y,
    ...style,
  }
}

export function updateLineDrawPreview({
  dragState,
  clientX,
  clientY,
  shiftKey,
  storeRef,
  screenToPage,
  setLinePreview,
  setConnectorSnap,
}) {
  const lineStyle = mergeLineStyle(storeRef.current.getToolStyle?.('line'))
  const start = { x: dragState.startX, y: dragState.startY }
  const { point: end } = resolveLineDrawPoint({
    anchorPt: start,
    clientX,
    clientY,
    screenToPage,
    shiftKey,
  })
  dragState.curX = end.x
  dragState.curY = end.y
  setLinePreview?.(buildLinePreviewPayload(lineStyle, start, end))
  setConnectorSnap?.(null)
}

export function beginLineDraw({
  clientX,
  clientY,
  storeRef,
  screenToPage,
  setLinePreview,
  setConnectorSnap,
}) {
  const startPt = screenToPage(clientX, clientY)
  const dragState = {
    type: 'line-draw',
    startX: startPt.x,
    startY: startPt.y,
    curX: startPt.x,
    curY: startPt.y,
  }
  updateLineDrawPreview({
    dragState,
    clientX,
    clientY,
    shiftKey: false,
    storeRef,
    screenToPage,
    setLinePreview,
    setConnectorSnap,
  })
  return dragState
}

export function commitLineDraw({
  dragState,
  clientX,
  clientY,
  shiftKey,
  storeRef,
  screenToPage,
  setLinePreview,
  setConnectorSnap,
}) {
  setLinePreview?.(null)
  setConnectorSnap?.(null)

  const lineStyle = mergeLineStyle(storeRef.current.getToolStyle?.('line'))
  const start = { x: dragState.startX, y: dragState.startY }
  const { point: end } = resolveLineDrawPoint({
    anchorPt: start,
    clientX,
    clientY,
    screenToPage,
    shiftKey,
  })
  const dx = end.x - start.x
  const dy = end.y - start.y
  if (Math.hypot(dx, dy) < minDrawLengthPage(storeRef.current.camera)) {
    storeRef.current.setCurrentTool('select')
    return { committed: false }
  }

  const lineData = pagePointsToLineShape([start, end], lineStyle)
  if (!lineData) {
    storeRef.current.setCurrentTool('select')
    return { committed: false }
  }

  const cmd = addShapeCommand(storeRef.current, lineData)
  history.execute(cmd)
  if (cmd.id) storeRef.current.setSelection([cmd.id])
  storeRef.current.setCurrentTool('select')
  return { committed: true, id: cmd.id }
}

export function buildArrowPreviewPayload(arrowStyle, preview) {
  const style = mergeArrowStyle(arrowStyle)
  return {
    pathD: preview.pathD ?? preview.d,
    x1: preview.x1,
    y1: preview.y1,
    x2: preview.x2,
    y2: preview.y2,
    et: preview.et,
    ...style,
  }
}

/** Magnetic snap target for connector endpoints — expanded bbox, excludes connectors and hidden mindnodes. */
export function createConnectSnapHitTest(screenToPage, storeRef) {
  return function hitTestConnectSnap(sx, sy, excludeIds = []) {
    const { shapes, currentPageId, camera } = storeRef.current
    const { x: px, y: py } = screenToPage(sx, sy)
    const pad = connectorSnapPaddingPage(camera.z)
    const exclude = new Set(excludeIds)
    const candidates = []
    const ordered = Object.values(shapes)
    for (let i = 0; i < ordered.length; i++) {
      const s = ordered[i]
      if (s.pageId !== currentPageId || exclude.has(s.id)) continue
      if (!isConnectSnapTarget(shapes, s)) continue
      if (pointInConnectSnapBounds(s, px, py, pad)) {
        candidates.push({ shape: s, order: i })
      }
    }
    candidates.sort((a, b) => (b.shape.zIndex - a.shape.zIndex) || (b.order - a.order))
    return candidates[0]?.shape ?? null
  }
}

function snapChromeFromBindings(startBinding, endBinding, moving = null) {
  const snapFromBinding = (binding, key) => {
    if (moving?.key === key && moving.snapped) {
      return {
        shapeId: moving.snapped.binding.shapeId,
        anchor: moving.snapped.port.anchor,
        whole: moving.snapped.whole,
      }
    }
    return binding?.shapeId && binding?.anchor?.side
      ? { shapeId: binding.shapeId, anchor: binding.anchor }
      : null
  }
  return {
    start: snapFromBinding(startBinding, 'start'),
    end: snapFromBinding(endBinding, 'end'),
  }
}

function resolveDrawEndBinding({
  dragState,
  clientX,
  clientY,
  shapes,
  camera,
  hitTestConnectSnap,
  screenToPage,
}) {
  const startFallback = { x: dragState.startX, y: dragState.startY }
  const { x, y } = screenToPage(clientX, clientY)
  const exclude = [dragState.startBinding?.shapeId].filter(Boolean)
  const endShape = hitTestConnectSnap(clientX, clientY, exclude)
  let endBinding = null
  if (endShape) {
    const startShape = dragState.startBinding?.shapeId ? shapes[dragState.startBinding.shapeId] : null
    const startAnchor = dragState.startBinding?.anchor
    // Pinned start → its actual port, so the end can pull level with it.
    const otherPt = startShape
      ? (startAnchor
        ? pointFromAnchor(startShape, startAnchor)
        : { x: startShape.x + startShape.w / 2, y: startShape.y + startShape.h / 2 })
      : startFallback
    endBinding = snapBindingToShape(endShape, otherPt, { x, y }, camera.z).binding
  }
  return { endBinding, endFallback: { x, y } }
}

export function updateConnectorDrawPreview({
  dragState,
  clientX,
  clientY,
  storeRef,
  hitTestConnectSnap,
  screenToPage,
  setArrowPreview,
  setConnectorSnap,
}) {
  const { shapes, camera } = storeRef.current
  const arrowStyle = mergeArrowStyle(storeRef.current.getToolStyle?.('arrow'))
  const startFallback = { x: dragState.startX, y: dragState.startY }
  const { endBinding, endFallback } = resolveDrawEndBinding({
    dragState,
    clientX,
    clientY,
    shapes,
    camera,
    hitTestConnectSnap,
    screenToPage,
  })

  const preview = computeConnectorPreview({
    startBinding: dragState.startBinding,
    endBinding,
    startFallback,
    endFallback,
    shapesMap: shapes,
    routing: arrowStyle.routing,
    strokeWidth: arrowStyle.strokeWidth,
    zoom: camera.z,
  })

  setArrowPreview?.(buildArrowPreviewPayload(arrowStyle, preview))
  setConnectorSnap?.({
    start: preview.snap.start,
    end: preview.snap.end,
  })
}

export function beginConnectorDraw({
  clientX,
  clientY,
  storeRef,
  hitTestConnectSnap,
  hitTest,
  screenToPage,
  setArrowPreview,
  setConnectorSnap,
}) {
  const startPt = screenToPage(clientX, clientY)
  const { shapes, camera } = storeRef.current
  const rawStartHit = hitTestConnectSnap(clientX, clientY) || hitTest?.(clientX, clientY)
  const startHit = isConnectSnapTarget(shapes, rawStartHit) ? rawStartHit : null
  const startBinding = startHit ? bindingFromCursor(startHit, startPt, camera?.z ?? 1) : null
  const dragState = {
    type: 'arrow-draw',
    startX: startPt.x,
    startY: startPt.y,
    startBinding,
    curX: startPt.x,
    curY: startPt.y,
  }
  updateConnectorDrawPreview({
    dragState,
    clientX,
    clientY,
    storeRef,
    hitTestConnectSnap,
    screenToPage,
    setArrowPreview,
    setConnectorSnap,
  })
  return dragState
}

export function commitConnectorDraw({
  dragState,
  clientX,
  clientY,
  storeRef,
  hitTestConnectSnap,
  screenToPage,
  setArrowPreview,
  setConnectorSnap,
}) {
  setArrowPreview?.(null)
  setConnectorSnap?.(null)

  const { shapes, camera } = storeRef.current
  const releasePt = screenToPage(clientX, clientY)
  const arrowStyle = mergeArrowStyle(storeRef.current.getToolStyle?.('arrow'))
  const startFallback = { x: dragState.startX, y: dragState.startY }
  const { endBinding, endFallback } = resolveDrawEndBinding({
    dragState: { ...dragState, curX: releasePt.x, curY: releasePt.y },
    clientX,
    clientY,
    shapes,
    camera,
    hitTestConnectSnap,
    screenToPage,
  })

  const preview = computeConnectorPreview({
    startBinding: dragState.startBinding,
    endBinding,
    startFallback,
    endFallback,
    shapesMap: shapes,
    routing: arrowStyle.routing,
    strokeWidth: arrowStyle.strokeWidth,
    zoom: camera.z,
  })

  const x1 = preview.x1
  const y1 = preview.y1
  const x2 = preview.x2
  const y2 = preview.y2
  const dx = x2 - x1
  const dy = y2 - y1
  if (Math.hypot(dx, dy) < minDrawLengthPage(camera)) {
    storeRef.current.setCurrentTool('select')
    return { committed: false }
  }

  history.execute(addShapeCommand(storeRef.current, {
    type: 'arrow',
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.max(Math.abs(x2 - x1), 1),
    h: Math.max(Math.abs(y2 - y1), 1),
    props: {
      startX: x1 - Math.min(x1, x2),
      startY: y1 - Math.min(y1, y2),
      endX: x2 - Math.min(x1, x2),
      endY: y2 - Math.min(y1, y2),
      startBinding: dragState.startBinding,
      endBinding,
      color: arrowStyle.color,
      strokeWidth: arrowStyle.strokeWidth,
      dash: arrowStyle.dash,
      arrowheadEnd: arrowStyle.arrowheadEnd,
      arrowheadStart: arrowStyle.arrowheadStart,
      routing: arrowStyle.routing,
      bend: 0,
    },
  }))
  storeRef.current.setCurrentTool('select')
  return { committed: true }
}

function isInsideInteriorBand(shape, pt, zoom) {
  const w = shape.w || 1
  const h = shape.h || 1
  const relX = pt.x - shape.x
  const relY = pt.y - shape.y
  const band = connectorEdgeBandPage(shape, zoom)
  return relX > band && relX < w - band && relY > band && relY < h - band
}

/**
 * When nudging an endpoint that is already pinned inside a shape (`{ rx, ry }`),
 * keep following the cursor smoothly inside that shape so small adjustments (e.g.
 * 10px up) stay sticky without snapping back to the shape's center edge. Dragging
 * near an edge snaps to that edge; dragging outside detaches cleanly.
 */
export function resolveDraggedEndpointSnap(existingBinding, snapShape, otherPt, cursorPt, zoom = 1) {
  if (
    existingBinding?.shapeId === snapShape.id
    && isInteriorAnchor(existingBinding.anchor)
    && isInsideInteriorBand(snapShape, cursorPt, zoom)
  ) {
    const anchor = interiorAnchorFromPoint(snapShape, cursorPt)
    const port = resolvePort(snapShape, anchor, otherPt, zoom)
    return {
      point: port.outer,
      binding: { shapeId: snapShape.id, anchor },
      port,
      whole: false,
    }
  }
  return snapBindingToShape(snapShape, otherPt, cursorPt, zoom)
}

export function moveConnectorEndpoint({
  dragState,
  clientX,
  clientY,
  storeRef,
  hitTestConnectSnap,
  screenToPage,
  setConnectorSnap,
}) {
  const { x, y } = screenToPage(clientX, clientY)
  const shape = storeRef.current.shapes[dragState.arrowId]
  if (!shape) return

  const props = { ...shape.props }
  const bindKey = dragState.endpoint === 'start' ? 'startBinding' : 'endBinding'
  const otherKey = dragState.endpoint === 'start' ? 'endBinding' : 'startBinding'
  const exclude = [dragState.arrowId, props[otherKey]?.shapeId].filter(Boolean)
  const snapShape = hitTestConnectSnap(clientX, clientY, exclude)
  const { camera } = storeRef.current
  const otherPt = { x: dragState.anchorX, y: dragState.anchorY }

  let movX = x
  let movY = y
  let snapped = null
  if (snapShape && snapShape.id !== props[otherKey]?.shapeId) {
    snapped = resolveDraggedEndpointSnap(props[bindKey], snapShape, otherPt, { x, y }, camera.z)
    movX = snapped.point.x
    movY = snapped.point.y
    props[bindKey] = snapped.binding
  } else {
    props[bindKey] = null
  }

  setConnectorSnap?.(snapChromeFromBindings(props.startBinding, props.endBinding, {
    key: dragState.endpoint,
    snapped,
  }))

  const newStartX = dragState.endpoint === 'start' ? movX : dragState.anchorX
  const newStartY = dragState.endpoint === 'start' ? movY : dragState.anchorY
  const newEndX = dragState.endpoint === 'end' ? movX : dragState.anchorX
  const newEndY = dragState.endpoint === 'end' ? movY : dragState.anchorY

  const newX = Math.min(newStartX, newEndX)
  const newY = Math.min(newStartY, newEndY)
  const newW = Math.max(Math.abs(newEndX - newStartX), 4)
  const newH = Math.max(Math.abs(newEndY - newStartY), 4)

  props.startX = newStartX - newX
  props.startY = newStartY - newY
  props.endX = newEndX - newX
  props.endY = newEndY - newY

  storeRef.current.updateShape(dragState.arrowId, { x: newX, y: newY, w: newW, h: newH, props })
}

export function clearConnectorChrome(setArrowPreview, setConnectorSnap, setLinePreview) {
  setArrowPreview?.(null)
  setConnectorSnap?.(null)
  setLinePreview?.(null)
}
