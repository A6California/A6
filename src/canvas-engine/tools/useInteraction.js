/**
 * A6 Canvas Engine — useInteraction hook
 *
 * Handles all pointer interaction for the canvas:
 *  - Select tool: click, box-select, drag-move (edge auto-pan), resize
 *  - Pan tool: space+drag or middle mouse
 *  - Scroll-to-zoom
 *  - Tool-specific placement (note, text, etc.)
 *  - Draw/Highlight: freehand SVG stroke rendering
 *  - Eraser: pixel erase on draw strokes or object erase (whole shapes)
 *
 * Returns event handlers to attach to the canvas root div.
 */
import { useRef, useCallback, useMemo, useEffect } from 'react'
import { useCanvasStore, boxesIntersect, pointInBox } from '../core/store'
import { transientKeys } from '../utils/transientKeys'
import { history, addShapeCommand } from '../core/history'
import { asPersonsCopy } from '../core/ownership.js'
import { ASPECT_LOCKED_GEOS, defaultPrimitiveSize, normalizePrimitiveGeo } from '../utils/primitiveGeo'
import { createMap, isMindNode, NODE_W, NODE_H, pin, setPinned, mm, isMapLayoutLocked, lockMapLayout, unlockMapLayout } from '../mindmap/graph'
import { withHistory as withMindmapHistory } from '../mindmap/history'
import { remapPastedMindNodes } from '../mindmap/paste'
import {
  canPromoteToNode,
  dropExcludeIds,
  findMindDropTarget,
  performPromoteDrop,
  performReparentDrop,
} from '../mindmap/reparent'
import {
  layoutFromShape,
  pageDeltaToShapeLocal,
  clamp,
  hasImageWorldAnchor,
  imageViewportPx,
  legacyPropsFromImageWorld,
  framingPropsForEnter,
} from '../utils/imageFill'
import { computeResizeBbox, computeRotatedResizeBbox, isNonZeroRotation } from '../utils/resizeMath'
import { SNAP_GUTTER, SNAP_SCREEN_PX, snapResizeBox } from '../utils/resizeSnap'
import {
  pagePointsToLineShape,
  unbindArrowInPlace,
} from '../utils/connectorGeometry'
import { connectorHitSlopOverBody, hitConnectorStroke } from '../utils/connectorHit'
import {
  drawShapesInEraserBounds,
  pixelEraseDrawShape,
} from '../utils/strokeEraser'
import {
  appendDrawSamples,
  appendFinalDrawPoint,
  finalizeDrawPoints,
  resolveStylusPressure,
  setDrawingStroke,
} from '../utils/drawStroke'
import { scheduleInkRegionSummary } from '../services/inkRegionSummaryQueue'
import { hrefFromPress, isLinkPress } from '../utils/documentLinkActivation'
import { useCommentPins } from '../comments/commentPinsStore.js'
import { CARD_PAPER, noteSizeDefault, PLAIN_BOX_SIZE_DEFAULTS } from '../utils/noteSizeDefaults'
import { SHAPE_LABEL_MAX_FONT_SIZE } from '../utils/labelFit'
import { revealPlacedShape } from '../utils/revealPlaced'
import {
  beginConnectorDraw,
  beginLineDraw,
  clearConnectorChrome,
  commitConnectorDraw,
  commitLineDraw,
  createConnectSnapHitTest,
  moveConnectorEndpoint,
  snapPointToAngle,
  updateConnectorDrawPreview,
  updateLineDrawPreview,
} from './connectorInteraction'
import { parentsAfterDrop } from '../core/boardRules.js'
import { getContainerDescendants, isContainer, isGroup } from '../core/groups'
import {
  buildGroupResizeSnapshot,
  computeGroupResizeBox,
  currentGroupState,
  deepSelectTarget,
  drillInTarget,
  resolveGroupHit,
  resolveMarqueeIds,
  restoreGroupSnapshot,
  restoreShapeProps,
  scaleGroupSnapshot,
  scaleShapePropsForResize,
  snapshotShapeProps,
} from '../utils/groupResize'

// Snap distance for resize handles (in screen px)
const HANDLE_HIT_RADIUS = 8

/** Double-click → edit at the pointer (caret / word). Frames and primitives
 *  use a separate label-edit path and are not in this set. */
const POINTER_TEXT_EDITABLE = new Set(['note', 'text', 'document', 'mindnode'])

/** Shapes never hit by their bounding box: connectors (stroke-picked) and groups (no body). */
const NO_BOX_HIT_TYPES = new Set(['arrow', 'line', 'group'])

/** True when an incoming pointer event belongs to a different pointer than the active draw stroke. */
function isForeignDrawPointer(d, e) {
  return Boolean(d?.type === 'draw' && d.pointerId != null && e?.pointerId != null && e.pointerId !== d.pointerId)
}

/** Build drag state for a new pen/highlighter stroke with cached viewport bounds and tuple buffer. */
function beginDrawDrag(e, currentTool, store, viewportRef) {
  const viewportRect = viewportRef.current?.getBoundingClientRect?.() ?? null
  const { camera } = store
  const relX = viewportRect ? e.clientX - viewportRect.left : e.clientX
  const relY = viewportRect ? e.clientY - viewportRect.top : e.clientY
  const x = relX / camera.z - camera.x
  const y = relY / camera.z - camera.y
  const toolStyle = store.getToolStyle?.(currentTool) ?? {}
  const usesRealPressure = e.pointerType === 'pen'
  const pressure = usesRealPressure ? resolveStylusPressure(e.pressure, 0.5) : 0.5
  const firstPoint = { x, y, pressure }
  const points = [firstPoint]
  const strokeTuples = [[x, y, pressure]]
  const liveStroke = {
    tool: currentTool,
    points,
    strokeTuples,
    color: toolStyle.color,
    size: toolStyle.size,
    opacity: toolStyle.opacity,
    usesRealPressure,
    simulatePressure: false,
  }
  return {
    type: 'draw',
    pointerId: e.pointerId ?? null,
    tool: currentTool,
    color: toolStyle.color,
    size: toolStyle.size,
    opacity: toolStyle.opacity,
    usesRealPressure,
    viewportRect,
    lastClientX: e.clientX,
    lastClientY: e.clientY,
    lastTimeStamp: e.timeStamp || 0,
    lastPressure: pressure,
    points,
    strokeTuples,
    liveStroke,
  }
}

/**
 * Commit an active draw stroke to the store (compact local points + single undo step).
 * A stationary pen tap (`allowTapDot`) commits a centered dot; cancels only commit
 * strokes with movement so rejected palm touches never leave stray dots.
 */
function commitDrawStroke(d, store, { endEvent = null, allowTapDot = false } = {}) {
  if (d?.type !== 'draw') return
  if (endEvent) appendFinalDrawPoint(d, endEvent, store.camera)
  const minPoints = allowTapDot && d.tool === 'draw' ? 1 : 2
  if (d.points.length < minPoints) return
  const finalized = finalizeDrawPoints(d.points, d.size)
  if (!finalized || finalized.points.length < minPoints) return
  history.execute(addShapeCommand(store, {
    type: 'draw',
    x: finalized.x,
    y: finalized.y,
    w: finalized.w,
    h: finalized.h,
    props: {
      points: finalized.points,
      tool: d.tool,
      color: d.color ?? (d.tool === 'highlight' ? '#FFD600' : '#1a1a1a'),
      size: d.size,
      opacity: d.opacity,
      simulatePressure: false,
    },
  }))
  scheduleInkRegionSummary()
}

/** Compute the union bounding box of an array of shapes. */
function unionBbox(shapes) {
  const minX = Math.min(...shapes.map(s => s.x))
  const minY = Math.min(...shapes.map(s => s.y))
  const maxX = Math.max(...shapes.map(s => s.x + s.w))
  const maxY = Math.max(...shapes.map(s => s.y + s.h))
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

/** True when a resize handle changes the selection box height (n/s edges and corners). */
function resizeAnchorAffectsHeight(anchor) {
  return anchor.includes('n') || anchor.includes('s')
}

/**
 * After a height-affecting text/note resize actually moves, lock auto-height so
 * the user's box size sticks. Do NOT call this on pointerdown — a click on a
 * handle without a drag would permanently clamp pasted text to a tiny box (A6-317).
 * Notes: same lock — otherwise typing re-fires grow-box and steals control.
 */
function lockTextShapesForHeightResize(store, shapeIds, anchor) {
  if (!resizeAnchorAffectsHeight(anchor)) return
  for (const id of shapeIds) {
    const s = store.shapes[id]
    if (s?.type !== 'text' && s?.type !== 'note') continue
    if (s.props.fixedHeight === true && s.props._userMinH === s.h) continue
    store.updateShape(id, {
      props: { ...s.props, fixedHeight: true, _userMinH: s.h },
    })
  }
}

/** Only start ramping inside this many px from the viewport edge (late trigger). */
const EDGE_PAN_INNER_PX = 6
/** Gentle pan while still inside the viewport, in the inner band. */
const EDGE_PAN_SPEED_INNER = 0.22
/** Stronger pan once the pointer crosses outside the canvas rect. */
const EDGE_PAN_SPEED_OUTSIDE = 0.32
/** Max page-space pan per edge-pan step (smaller = less drift when many events stack). */
const EDGE_PAN_MAX_PAGE = 24

/**
 * Page-space delta for panCamera so the view follows the drag direction.
 * Raw terms are negated so camera motion matches “reveal more canvas” in that direction.
 *
 * Trigger is **late**: only the inner band (last EDGE_PAN_INNER_PX px) or **outside** rect.
 */
function edgePanDeltaForDrag(e, rect, z) {
  const ex = e.clientX - rect.left
  const ey = e.clientY - rect.top
  const vw = rect.width
  const vh = rect.height
  const m = EDGE_PAN_INNER_PX
  let panDx = 0
  let panDy = 0
  if (ex < 0) panDx = ex * EDGE_PAN_SPEED_OUTSIDE / z
  else if (ex < m) panDx = (ex - m) * EDGE_PAN_SPEED_INNER / z
  else if (ex > vw) panDx = (ex - vw) * EDGE_PAN_SPEED_OUTSIDE / z
  else if (ex > vw - m) panDx = (ex - (vw - m)) * EDGE_PAN_SPEED_INNER / z
  if (ey < 0) panDy = ey * EDGE_PAN_SPEED_OUTSIDE / z
  else if (ey < m) panDy = (ey - m) * EDGE_PAN_SPEED_INNER / z
  else if (ey > vh) panDy = (ey - vh) * EDGE_PAN_SPEED_OUTSIDE / z
  else if (ey > vh - m) panDy = (ey - (vh - m)) * EDGE_PAN_SPEED_INNER / z
  const max = EDGE_PAN_MAX_PAGE / z
  return {
    dx: Math.max(-max, Math.min(max, -panDx)),
    dy: Math.max(-max, Math.min(max, -panDy)),
  }
}

function pickSnapCandidate(candidates) {
  if (!candidates.length) return null
  return candidates.reduce((a, b) => (Math.abs(a.delta) < Math.abs(b.delta) ? a : b))
}

/** Alignment + 20px gutter snap for a tentative page-space box (move drags). */
function computeAlignmentSnap(mbox, staticShapes, cameraZ) {
  const SNAP_TOL = SNAP_SCREEN_PX / cameraZ
  const mcx = mbox.x + mbox.w / 2
  const mcy = mbox.y + mbox.h / 2

  const candX = []
  const candY = []
  const pushX = (delta, guide) => {
    if (Math.abs(delta) < SNAP_TOL) candX.push({ delta, guide })
  }
  const pushY = (delta, guide) => {
    if (Math.abs(delta) < SNAP_TOL) candY.push({ delta, guide })
  }

  for (const s of staticShapes) {
    const scx = s.x + s.w / 2
    const scy = s.y + s.h / 2
    pushX(s.x - mbox.x,                        { type: 'v', x: s.x })
    pushX(s.x + s.w - mbox.x,                  { type: 'v', x: s.x + s.w })
    pushX(s.x - (mbox.x + mbox.w),             { type: 'v', x: s.x })
    pushX(s.x + s.w - (mbox.x + mbox.w),       { type: 'v', x: s.x + s.w })
    pushX(scx - mcx,                            { type: 'v', x: scx })

    pushY(s.y - mbox.y,                         { type: 'h', y: s.y })
    pushY(s.y + s.h - mbox.y,                   { type: 'h', y: s.y + s.h })
    pushY(s.y - (mbox.y + mbox.h),              { type: 'h', y: s.y })
    pushY(s.y + s.h - (mbox.y + mbox.h),        { type: 'h', y: s.y + s.h })
    pushY(scy - mcy,                            { type: 'h', y: scy })

    pushX(s.x - (mbox.x + mbox.w + SNAP_GUTTER), { type: 'v', x: s.x, gutter: true })
    pushX(s.x + s.w + SNAP_GUTTER - mbox.x,      { type: 'v', x: s.x + s.w, gutter: true })
    pushY(s.y - (mbox.y + mbox.h + SNAP_GUTTER), { type: 'h', y: s.y, gutter: true })
    pushY(s.y + s.h + SNAP_GUTTER - mbox.y,      { type: 'h', y: s.y + s.h, gutter: true })
  }

  const snapX = pickSnapCandidate(candX)
  const snapY = pickSnapCandidate(candY)

  const snapDx = snapX ? snapX.delta : 0
  const snapDy = snapY ? snapY.delta : 0
  const guides = []
  if (snapX) guides.push(snapX.guide)
  if (snapY) guides.push(snapY.guide)
  return { snapDx, snapDy, guides }
}

/**
 * Returns true if the selection should resize proportionally by default.
 * Single shape: inherently-proportional geo OR image.
 * Multi-shape: all shapes are aspect-locked.
 */
function selectionDefaultsToProportional(shapes) {
  if (!shapes.length) return false
  return shapes.every(s => {
    if (s.type === 'image') return true
    if (s.type === 'primitive' && ASPECT_LOCKED_GEOS.has(s.props?.geo)) return true
    return false
  })
}

/**
 * A still click with the Comment tool starts a comment for Em at that point:
 * on a shape it anchors to the shape, else to the board point. The same 4px
 * screen dead zone that separates a click from a move decides.
 */
const CLICK_SLOP_PX = 4

function commentClickStill(d, e) {
  return Math.abs(e.clientX - d.commentClick.clientX) < CLICK_SLOP_PX
    && Math.abs(e.clientY - d.commentClick.clientY) < CLICK_SLOP_PX
}

/**
 * Option is down for this pointer event. Some events drop `altKey` (the same
 * reason resize reads `transientKeys.alt`), so the held-key flag counts too.
 */
function pointerAlt(e) {
  return !!(e?.altKey || transientKeys.alt)
}

// ── Groups ───────────────────────────────────────────────────────────────────

/** The ids plus everything a frame or group among them holds (moves carry them all). */
function withContainerDescendants(shapes, ids) {
  const out = new Set(ids)
  for (const id of ids) {
    if (!isContainer(shapes[id])) continue
    for (const child of getContainerDescendants(shapes, id)) out.add(child.id)
  }
  return out
}

/** The ids plus everything the groups among them hold (frames copy alone, as before). */
function withGroupDescendants(shapes, ids) {
  const out = new Set(ids)
  for (const id of ids) {
    if (!isGroup(shapes[id])) continue
    for (const child of getContainerDescendants(shapes, id)) out.add(child.id)
  }
  return out
}

/** Start positions for a move drag: unlocked picked shapes and all unlocked children they contain. */
function originalPositions(shapes, ids) {
  const out = {}
  for (const id of withContainerDescendants(shapes, ids)) {
    const s = shapes[id]
    if (s && !s.locked) out[id] = { x: s.x, y: s.y }
  }
  return out
}

function cloneBinding(binding) {
  if (!binding || typeof binding !== 'object') return binding
  return {
    ...binding,
    ...(binding.anchor && typeof binding.anchor === 'object' ? { anchor: { ...binding.anchor } } : {}),
  }
}

/** Snapshot the connector endpoint/binding keys that unbindArrowInPlace rewrites. */
function connectorBindingProps(props = {}) {
  return {
    startX: props.startX,
    startY: props.startY,
    endX: props.endX,
    endY: props.endY,
    startBinding: cloneBinding(props.startBinding),
    endBinding: cloneBinding(props.endBinding),
  }
}

/** Live shape ids that a bound arrow currently snaps to. */
function boundTargetIds(arrow, shapes) {
  const ids = []
  for (const raw of [arrow.props?.startBinding, arrow.props?.endBinding]) {
    const id = raw?.shapeId || raw?.boundShapeId
    if (id && shapes[id]) ids.push(id)
  }
  return ids
}

/**
 * Unbind dragged arrows in place so body-dragging translates them off their
 * snapped shapes, unless a bound target is moving along with them. Records
 * pre- and post-unbind props on `d` so Move undo/redo restores bindings in one step.
 */
function freeBoundArrowsForMove(store, d, toMove) {
  if (d.type !== 'move' || d.freedConnector) return
  d.freedConnector = true
  for (const id of toMove) {
    const s = store.shapes[id]
    if (s?.type !== 'arrow') continue
    const targets = boundTargetIds(s, store.shapes)
    if (!targets.length || targets.some((tid) => toMove.has(tid))) continue
    const patch = unbindArrowInPlace(s, store.shapes)
    if (!patch) continue
    if (!d.freedConnectorSnapshots) d.freedConnectorSnapshots = {}
    d.freedConnectorSnapshots[id] = {
      before: connectorBindingProps(s.props),
      after: connectorBindingProps(patch.props),
    }
    store.updateShape(id, patch)
  }
}

function cloneMoveUpdate(update) {
  return update.props ? { ...update, props: connectorBindingProps(update.props) } : update
}

function buildMoveHistoryUpdates(shapes, allMovedIds, origPositions, freedSnapshots) {
  const updates = []
  const prevUpdates = []
  for (const id of allMovedIds) {
    const s = shapes[id]
    const orig = origPositions[id]
    const freed = freedSnapshots?.[id]
    if (s) {
      updates.push(freed
        ? { id, x: s.x, y: s.y, props: connectorBindingProps(freed.after) }
        : { id, x: s.x, y: s.y })
    }
    if (orig) {
      prevUpdates.push(freed
        ? { id, ...orig, props: connectorBindingProps(freed.before) }
        : { id, ...orig })
    }
  }
  return { updates, prevUpdates }
}

function collectMindMoveEffects(shapes, allMovedIds) {
  const mindPinIds = []
  const mapsToLock = new Set()
  for (const id of allMovedIds) {
    const s = shapes[id]
    if (!isMindNode(s)) continue
    if (!mm(s).pinned) mindPinIds.push(id)
    mapsToLock.add(mm(s).mapId)
  }
  const newlyLocked = [...mapsToLock].filter((mapId) => !isMapLayoutLocked(shapes, mapId))
  return { mindPinIds, newlyLocked }
}

/** Commit one move drag as a single history step (positions, frames joined or left, freed bindings, mind-map pins). */
function commitMoveDrag(store, d) {
  const allMovedIds = withContainerDescendants(store.shapes, d.shapeIds)
  const { updates, prevUpdates } = buildMoveHistoryUpdates(
    store.shapes,
    allMovedIds,
    d.origPositions,
    d.freedConnectorSnapshots,
  )
  // Joining or leaving a frame is part of the same step. Without it, undo puts
  // an item back in place but leaves it in the frame it was dropped on.
  const joins = parentsAfterDrop(store, d.shapeIds)
  updates.push(...joins)
  prevUpdates.push(...joins.map(({ id }) => ({ id, parentId: store.shapes[id].parentId })))
  // Free-form mind-node drags are spatial intent (tenet 5). Pin so the
  // next add-child tidy cannot snap the user's arrangement back. Reparent
  // drops skip this path (they unpin + relayout under the new parent).
  const { mindPinIds, newlyLocked } = collectMindMoveEffects(store.shapes, allMovedIds)

  history.execute({
    label: 'Move shapes',
    apply: () => {
      useCanvasStore.getState().updateShapes(updates.map(cloneMoveUpdate))
      for (const id of mindPinIds) pin(id)
      for (const mapId of newlyLocked) lockMapLayout(mapId)
    },
    revert: () => {
      useCanvasStore.getState().updateShapes(prevUpdates.map(cloneMoveUpdate))
      for (const id of mindPinIds) setPinned(id, false)
      for (const mapId of newlyLocked) unlockMapLayout(mapId)
    },
  })
}

/** Mac: Ctrl+click is a right-click, so deep-select is Cmd. Elsewhere it is Ctrl. */
const IS_MAC_PLATFORM = typeof navigator !== 'undefined'
  && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '')

function isDeepSelectPress(e) {
  return Boolean(IS_MAC_PLATFORM ? e.metaKey : e.ctrlKey)
}

function setActiveGroup(store, groupId) {
  if ((store.activeGroupId ?? null) === groupId) return
  store.setActiveGroupId?.(groupId)
}

/**
 * The shape a select-tool press acts on. A member of a group stands for its
 * outermost group (below the drilled-in one); Cmd/Ctrl deep-selects the leaf.
 * Empty canvas or a shape outside the drilled-in group leaves it.
 */
function selectTargetFor(store, rawHit, e) {
  if (!rawHit) {
    setActiveGroup(store, null)
    return null
  }
  const pick = isDeepSelectPress(e)
    ? deepSelectTarget(store.shapes, rawHit.id)
    : resolveGroupHit(store.shapes, rawHit.id, store.activeGroupId ?? null)
  setActiveGroup(store, pick.activeGroupId)
  return store.shapes[pick.targetId] ?? rawHit
}

/** Double-click on a group member: drill one level in. True when it did. */
function drillIntoGroup(store, rawHit) {
  const drill = drillInTarget(store.shapes, rawHit.id, store.activeGroupId ?? null)
  if (!drill) return false
  setActiveGroup(store, drill.activeGroupId)
  store.setSelection([drill.targetId])
  return true
}

const RESIZE_MODIFIER_KEYS = new Set(['Alt', 'Shift', 'Meta', 'Control'])

function snapResizeTarget({ store, viewportRef, anchor, origBbox, box, staticIds, proportional }) {
  const { shapes: allShapes, currentPageId, camera } = store
  const others = Object.values(allShapes).filter(s =>
    s.pageId === currentPageId && !staticIds.has(s.id)
  )
  const rect = viewportRef.current?.getBoundingClientRect()
  const viewport = rect
    ? { x: -camera.x, y: -camera.y, w: rect.width / camera.z, h: rect.height / camera.z }
    : null
  return snapResizeBox({
    anchor,
    origBbox,
    box,
    others,
    zoom: camera.z,
    proportional,
    viewport,
  })
}

function buildResizeUpdates(d, box, framingId) {
  const ob = d.origBbox
  const scaleX = ob.w > 1e-6 ? box.w / ob.w : 1
  const scaleY = ob.h > 1e-6 ? box.h / ob.h : 1
  const k = { x: scaleX, y: scaleY }
  return d.shapeIds.map((id) => {
    const orig = d.origShapes[id]
    if (!orig) return null
    const next = {
      id,
      x: box.x + (orig.x - ob.x) * scaleX,
      y: box.y + (orig.y - ob.y) * scaleY,
      w: Math.max(orig.w * scaleX, 1),
      h: Math.max(orig.h * scaleY, 1),
    }
    const props = scaleShapePropsForResize(orig, k, next, { skipImageFill: id === framingId })
    if (props) next.props = props
    return next
  }).filter(Boolean)
}

function mergeResizeProps(shapeProps, lockEntry) {
  if (!shapeProps && !lockEntry) return null
  return {
    ...(shapeProps || {}),
    ...(lockEntry ? {
      fixedHeight: lockEntry.fixedHeight,
      _userMinH: lockEntry._userMinH,
    } : {}),
  }
}

function buildResizeFinalEntry(s, lockEntry) {
  const update = { id: s.id, x: s.x, y: s.y, w: s.w, h: s.h }
  const props = mergeResizeProps(
    restoreShapeProps(snapshotShapeProps(s)),
    lockEntry ? { fixedHeight: s.props.fixedHeight, _userMinH: s.props._userMinH } : null,
  )
  if (props) update.props = props
  return update
}

function buildResizeRevertEntry(id, orig, lockEntry) {
  const update = { id, x: orig.x, y: orig.y, w: orig.w, h: orig.h }
  const props = mergeResizeProps(restoreShapeProps(orig), lockEntry)
  if (props) update.props = props
  return update
}

function cloneResizeUpdate(update) {
  if (!update.props) return update
  const props = update.props.points
    ? { ...update.props, points: update.props.points.map((pt) => ({ ...pt })) }
    : { ...update.props }
  return { ...update, props }
}

function eraseObjectAt(store, d, x, y, hit) {
  const toDelete = Object.values(store.shapes).filter((s) => (
    s.pageId === store.currentPageId
    && !s.locked
    && !d.erasedIds.has(s.id)
    && x >= s.x - hit && x <= s.x + s.w + hit
    && y >= s.y - hit && y <= s.y + s.h + hit
  ))
  if (!toDelete.length) return
  const taken = store.deleteWithContents(toDelete.map((s) => s.id))
  d.taken.push(taken)
  for (const s of taken.shapes) {
    d.deletedShapes.push(s)
    d.erasedIds.add(s.id)
  }
}

function erasePixelAt(store, d, x, y, hit) {
  const candidates = drawShapesInEraserBounds(store.shapes, store.currentPageId, x, y, hit)
  for (const shape of candidates) {
    if (shape.locked) continue
    const result = pixelEraseDrawShape(shape, x, y, hit)
    if (result.unchanged) continue
    if (!d.pixelBefore.has(shape.id) && !d.pixelCreatedIds.has(shape.id)) {
      d.pixelBefore.set(shape.id, {
        ...shape,
        props: { ...shape.props, points: shape.props.points.map((p) => ({ ...p })) },
      })
    }
    store.deleteShape(shape.id)
    d.erasedIds.add(shape.id)
    if (result.delete) continue
    for (const rep of result.replace) {
      const newId = store.addShape(rep)
      if (newId) {
        d.pixelAddedIds.push(newId)
        d.pixelCreatedIds.add(newId)
      }
    }
  }
}

function modifierFlagsFromKey(ev) {
  const down = ev.type === 'keydown'
  return {
    altKey: ev.key === 'Alt' ? down : ev.altKey,
    shiftKey: ev.key === 'Shift' ? down : ev.shiftKey,
    metaKey: ev.key === 'Meta' ? down : ev.metaKey,
    ctrlKey: ev.key === 'Control' ? down : ev.ctrlKey,
  }
}

function modifierRefreshEvent(d, ev) {
  if (!d || !d.moved || ev.repeat) return null
  if (d.type === 'move' || d.type === 'duplicate-move') {
    if (ev.key !== 'Alt') return null
  } else if (d.type === 'resize' || d.type === 'group-resize') {
    if (!RESIZE_MODIFIER_KEYS.has(ev.key)) return null
  } else {
    return null
  }
  return { clientX: d.lastX, clientY: d.lastY, ...modifierFlagsFromKey(ev) }
}

function arrowEndpointChanged(orig, final) {
  if (final.x !== orig.x || final.y !== orig.y || final.w !== orig.w || final.h !== orig.h) return true
  if (final.props.startX !== orig.props.startX || final.props.startY !== orig.props.startY) return true
  if (final.props.endX !== orig.props.endX || final.props.endY !== orig.props.endY) return true
  if (JSON.stringify(final.props.startBinding) !== JSON.stringify(orig.props.startBinding)) return true
  return JSON.stringify(final.props.endBinding) !== JSON.stringify(orig.props.endBinding)
}

function primitiveToolProps(store, normalizedGeo, borderRadius) {
  const isIcon = normalizedGeo === 'icon'
  const style = store.getToolStyle?.(isIcon ? 'icon' : 'primitive') ?? {}
  const iconId = style.icon || store.getToolStyle?.('primitive')?.icon || 'lightbulb'
  return {
    geo: normalizedGeo,
    fill: style.fill ?? (isIcon ? '#2A2928' : '#FAE4E0'),
    stroke: style.stroke ?? 'none',
    strokeWidth: style.strokeWidth ?? 1.5,
    borderRadius: borderRadius ?? 0,
    // A label is body text: it fits down for long words, never up past 18.
    ...(isIcon ? { icon: iconId } : { labelMaxFontSize: SHAPE_LABEL_MAX_FONT_SIZE }),
  }
}

function stillClickCount(d) {
  return d.selectedCount ?? d.shapeIds.length
}

/** A selection holding a group resizes as one proportional unit (corner handles). */
function groupResizeDrag(store, anchor, e) {
  const selected = [...store.selectedIds].map((id) => store.shapes[id]).filter(Boolean)
  const unlocked = selected.filter((s) => !s.locked)
  if (!unlocked.length || !selected.some(isGroup)) return null
  const ids = withContainerDescendants(store.shapes, unlocked.map((s) => s.id))
  const targets = [...ids].map((id) => store.shapes[id]).filter((s) => s && !s.locked)
  if (!targets.length) return null
  const snapshot = buildGroupResizeSnapshot(targets, unionBbox(selected))
  return {
    type: 'group-resize',
    resizeAnchor: anchor,
    startX: e.clientX,
    startY: e.clientY,
    lastX: e.clientX,
    lastY: e.clientY,
    staticIds: new Set(snapshot.shapes.map((s) => s.id)),
    snapshot,
    moved: false,
  }
}

function moveGroupResize({ store, d, e, screenToPage, viewportRef, setSnapGuides }) {
  const z = store.camera.z
  if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return
  d.moved = true
  d.lastX = e.clientX
  d.lastY = e.clientY
  const ob = d.snapshot.origBbox
  const wantProportional = !e.shiftKey
  const fromCenter = pointerAlt(e)
  const { x: pageX, y: pageY } = screenToPage(e.clientX, e.clientY)
  const nextBox = computeGroupResizeBox({
    anchor: d.resizeAnchor,
    origBbox: ob,
    totalDx: (e.clientX - d.startX) / z,
    totalDy: (e.clientY - d.startY) / z,
    pageX,
    pageY,
    proportional: wantProportional,
    fromCenter,
  })
  const skipSnap = e.metaKey || e.ctrlKey || fromCenter
  const snapped = skipSnap
    ? { box: nextBox, guides: [] }
    : snapResizeTarget({
      store,
      viewportRef,
      anchor: d.resizeAnchor,
      origBbox: ob,
      box: nextBox,
      staticIds: d.staticIds,
      proportional: wantProportional,
    })
  store.updateShapes(scaleGroupSnapshot(d.snapshot, snapped.box))
  setSnapGuides?.(snapped.guides)
}

/** One undo step for the whole group resize (applied live while dragging). */
function commitGroupResize(store, d) {
  if (!d.moved) return
  const before = restoreGroupSnapshot(d.snapshot)
  const after = currentGroupState(store.shapes, d.snapshot)
  history.push({
    label: 'Resize group',
    apply() { useCanvasStore.getState().updateShapes(after) },
    revert() { useCanvasStore.getState().updateShapes(before) },
  })
}

/** The selection is the single image being cropped (framing mode). */
function isFramingImage(selectedShapes, framingId) {
  const only = selectedShapes.length === 1 ? selectedShapes[0] : null
  return Boolean(framingId && only?.type === 'image' && only.id === framingId)
}

/**
 * Alt+drag passed the dead zone: make the clones. A group is cloned with
 * everything it holds, re-parented onto the copies (and mind maps inside get
 * fresh map ids), so a duplicated group is never an empty shell.
 */
function cloneForDuplicateMove(store, d) {
  const oldToNew = new Map()
  const sources = withGroupDescendants(store.shapes, d.cloneFrom)
  for (const id of sources) {
    const s = store.shapes[id]
    if (!s || s.locked) continue
    const parentId = oldToNew.get(s.parentId) ?? s.parentId
    const cloneId = store.addShape({ ...asPersonsCopy(s), id: undefined, parentId })
    oldToNew.set(id, cloneId)
    d.cloneIds.push(cloneId)
    d.origPositions[cloneId] = { x: s.x, y: s.y }
  }
  if (sources.size > d.cloneFrom.length) remapPastedMindNodes(oldToNew)
  d.cloneTopIds = d.cloneFrom.map((id) => oldToNew.get(id)).filter(Boolean)
  d.shapeIds = d.cloneIds.slice()
  d.cloneFrom = null
  store.setSelection(d.cloneTopIds)
}

/** Put connectors a move unbound back on their shapes (they stay put for a copy). */
function rebindFreedConnectors(store, d) {
  for (const [id, snap] of Object.entries(d.freedConnectorSnapshots || {})) {
    const s = store.shapes[id]
    if (s) store.updateShape(id, { props: { ...s.props, ...snap.before } })
  }
  d.freedConnector = false
  d.freedConnectorSnapshots = undefined
}

/**
 * Option went down during a move (or at the press): the dragged shapes go back
 * to where they started and copies follow the pointer instead (Figma style).
 * The copies are made once the drag passes the dead zone (see moveShapes).
 * False when nothing in the drag can be copied (all locked).
 */
function enterDuplicateMode(store, d) {
  const cloneFrom = d.shapeIds.filter((id) => store.shapes[id] && !store.shapes[id].locked)
  if (!cloneFrom.length) return false
  rebindFreedConnectors(store, d)
  const back = Object.entries(d.origPositions)
    .filter(([id]) => store.shapes[id])
    .map(([id, p]) => ({ id, x: p.x, y: p.y }))
  if (back.length) store.updateShapes(back)
  d.plainMove = { shapeIds: d.shapeIds, origPositions: d.origPositions, selection: [...store.selectedIds] }
  d.type = 'duplicate-move'
  d.cloneFrom = cloneFrom
  d.cloneIds = []
  d.cloneTopIds = undefined
  d.shapeIds = []
  d.origPositions = {}
  d.mindDropTargetId = null
  return true
}

/** Option came up mid-drag: drop the copies and carry on moving the originals. */
function leaveDuplicateMode(store, d) {
  store.deleteShapes(d.cloneIds)
  d.type = 'move'
  d.shapeIds = d.plainMove.shapeIds
  d.origPositions = d.plainMove.origPositions
  d.cloneIds = []
  d.cloneTopIds = undefined
  d.cloneFrom = null
  store.setSelection(d.plainMove.selection)
}

/** Viewport dblclick on a form control or editable text belongs to that control. */
const NON_TEXT_INPUT_TYPES = new Set(['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'hidden', 'range', 'color', 'image'])

function isOwnedByControl(target) {
  const tag = target?.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') return !NON_TEXT_INPUT_TYPES.has((target.getAttribute('type') || 'text').toLowerCase())
  return Boolean(target?.isContentEditable || target?.closest?.('[contenteditable]'))
}

/** Box around the dragged shapes at their tentative position (before snap); null when none is left. */
function movedSelectionBox(shapes, d, totalDx, totalDy) {
  let bx1 = Infinity, by1 = Infinity, bx2 = -Infinity, by2 = -Infinity
  for (const id of d.shapeIds) {
    const orig = d.origPositions[id]
    const s = shapes[id]
    if (!orig || !s) continue
    const nx = orig.x + totalDx
    const ny = orig.y + totalDy
    bx1 = Math.min(bx1, nx);       by1 = Math.min(by1, ny)
    bx2 = Math.max(bx2, nx + s.w); by2 = Math.max(by2, ny + s.h)
  }
  if (!isFinite(bx1)) return null
  return { x: bx1, y: by1, w: bx2 - bx1, h: by2 - by1 }
}

/** The press landed on a document title or frame label row (they own rename on pointerup). */
function pressOnLabelChrome(e) {
  const topEl = document.elementFromPoint(e.clientX, e.clientY)
  return !!(
    topEl?.closest?.('.nce-document__title-row')
    || topEl?.closest?.('.nce-frame__label-row')
  )
}

/** In framing mode, a press on the photo's pan surface (no Cmd/Ctrl) pans the image fill. */
function pressPansImageFill(hit, e) {
  const topEl = document.elementFromPoint(e.clientX, e.clientY)
  const onPanSurface = topEl?.closest?.('[data-nce-image-pan]')
  const nw = hit.props?.naturalW
  const nh = hit.props?.naturalH
  const modMove = e.metaKey || e.ctrlKey
  return Boolean(nw && nh && onPanSurface && !modMove)
}

function imageFillPanDrag(hit, e) {
  return {
    type: 'image-fill-pan',
    shapeId: hit.id,
    startX: e.clientX,
    startY: e.clientY,
    origPanX: hit.props?.imagePanX ?? 0,
    origPanY: hit.props?.imagePanY ?? 0,
    moved: false,
  }
}

/**
 * Where a press can land on a shape. Document titles and frame labels render
 * above the shape (~24–26px): that strip counts, so a label pointerdown
 * hit-tests the parent shape and starts a move drag (same path as the body).
 * A line primitive gets a zoom-scaled slop above and below its thin box.
 */
function shapeHitBounds(s, camera) {
  if (s.type === 'document' || s.type === 'frame') {
    const LABEL_ABOVE = 32
    return { x: s.x, y: s.y - LABEL_ABOVE, w: s.w, h: s.h + LABEL_ABOVE }
  }
  if (s.type === 'primitive' && s.props?.geo === 'line') {
    const slop = Math.min(28, Math.max(12, 16 / Math.max(camera?.z || 1, 0.2)))
    return { x: s.x, y: s.y - slop, w: s.w, h: Math.max(s.h, 1) + slop * 2 }
  }
  return { x: s.x, y: s.y, w: s.w, h: s.h }
}

/**
 * A press on a connector's stroke: an arrow always wins (arrows paint above
 * every shape); a line yields to any shape stacked over it, a non-frame first.
 */
function pickOverConnector(connector, ordered, allOnPage) {
  if (connector.type === 'arrow') return connector
  const lineOrder = ordered.indexOf(connector)
  const lineZ = connector.zIndex ?? 0
  const above = allOnPage.filter(({ shape, order }) =>
    (shape.zIndex ?? 0) > lineZ || ((shape.zIndex ?? 0) === lineZ && order > lineOrder))
  if (!above.length) return connector
  return (above.find(({ shape }) => shape.type !== 'frame') ?? above[0]).shape
}

function clearNativeTextSelection() {
  if (typeof window === 'undefined') return
  window.getSelection?.()?.removeAllRanges?.()
}

/** The drag state for zooming an image inside its frame from an inner-corner handle. */
function imageFillScaleDrag(s, shapeId, startDist) {
  return {
    type: 'image-fill-scale',
    shapeId,
    startDist,
    useWorld: hasImageWorldAnchor(s.props),
    origScale: s.props?.imageFillScale ?? 1,
    origPanX: s.props?.imagePanX ?? 0,
    origPanY: s.props?.imagePanY ?? 0,
    origWorldW: Number(s.props?.imageWorldW) || 0,
    origWorldH: Number(s.props?.imageWorldH) || 0,
    origWorldCX: Number(s.props?.imageWorldCX) || 0,
    origWorldCY: Number(s.props?.imageWorldCY) || 0,
  }
}

export function useInteraction({ viewportRef, onCursorChange }) {
  // Live getter so callbacks always read current camera/shapes/selection even
  // when CanvasRoot skips re-rendering on camera-only changes.
  const storeRef = useMemo(
    () => ({ get current() { return useCanvasStore.getState() } }),
    [],
  )

  // Interaction state — stored in a ref to avoid re-renders during drag
  const drag = useRef(null)
  /*
   * drag.type: 'pan' | 'move' | 'marquee' | 'resize' | 'none'
   * drag.startX/Y: pointer start in screen coords
   * drag.lastX/Y: last pointer position
   * drag.shapeIds: shapes being moved (for 'move')
   * drag.origPositions: { [id]: {x, y} } for 'move' undo
   * drag.marquee: { x1, y1, x2, y2 } in screen coords
   * drag.resizeAnchor: handle anchor string
   * drag.origBounds: { x, y, w, h } original shape bounds for resize
   */

  const setMarquee = useRef(null)   // Set by CanvasRoot via registerSetMarquee
  const setResizingRef = useRef(null)
  const setSnapGuides = useRef(null) // Set by CanvasRoot — renders alignment lines
  const setDrawStroke = useRef(null) // Set by CanvasRoot — renders live draw stroke
  const setIsDragging = useRef(null) // Set by CanvasRoot — hides handles while moving
  const setArrowPreview = useRef(null)    // Set by CanvasRoot — live arrow preview line
  const setLinePreview = useRef(null)     // Set by CanvasRoot — live line preview segment
  const setConnectorSnap = useRef(null) // Set by CanvasRoot — FigJam snap chrome
  const setPlacementPreview = useRef(null) // Set by CanvasRoot — live shape placement ghost
  const setMindDropPreview = useRef(null) // Set by CanvasRoot — drag-to-reparent preview edge

  /**
   * Edge auto-pan runs **only** while the pointer is stationary in the edge zone (no pointermove).
   * If we also panned on every pointermove, we'd stack pan + shape updates at high event rates and
   * drift the grab; pointermove handles pan while the mouse is moving.
   */
  const edgePanStationaryRafRef = useRef(null)
  const edgePanStationaryTimeoutRef = useRef(null)
  /** Last time we saw a real pointermove (for stationary edge scroll). */
  const lastMoveEventAtRef = useRef(0)

  const stopEdgePanLoop = useCallback(() => {
    if (edgePanStationaryRafRef.current != null) {
      cancelAnimationFrame(edgePanStationaryRafRef.current)
      edgePanStationaryRafRef.current = null
    }
    if (edgePanStationaryTimeoutRef.current != null) {
      clearTimeout(edgePanStationaryTimeoutRef.current)
      edgePanStationaryTimeoutRef.current = null
    }
  }, [])

  /** After ~1 frame without pointermove, keep panning if still in the edge band. */
  const scheduleEdgePanStationaryIfNeeded = useCallback(() => {
    if (edgePanStationaryRafRef.current != null) return
    if (edgePanStationaryTimeoutRef.current != null) clearTimeout(edgePanStationaryTimeoutRef.current)
    edgePanStationaryTimeoutRef.current = setTimeout(() => {
      edgePanStationaryTimeoutRef.current = null
      const now = performance.now()
      if (now - lastMoveEventAtRef.current < 20) return
      const tick = () => {
        const d2 = drag.current
        if (!d2 || d2.type !== 'move') {
          stopEdgePanLoop()
          return
        }
        if (performance.now() - lastMoveEventAtRef.current < 20) {
          stopEdgePanLoop()
          return
        }
        const r = viewportRef.current?.getBoundingClientRect()
        if (!r) {
          stopEdgePanLoop()
          return
        }
        const z2 = storeRef.current.camera.z
        const { dx, dy } = edgePanDeltaForDrag({ clientX: d2.lastX, clientY: d2.lastY }, r, z2)
        if (dx !== 0 || dy !== 0) {
          storeRef.current.panCamera(dx, dy)
          d2.startX += dx * z2
          d2.startY += dy * z2
          edgePanStationaryRafRef.current = requestAnimationFrame(tick)
        } else {
          stopEdgePanLoop()
        }
      }
      edgePanStationaryRafRef.current = requestAnimationFrame(tick)
    }, 24)
  }, [stopEdgePanLoop, viewportRef])

  useEffect(() => () => {
    stopEdgePanLoop()
    setDrawingStroke(false)
  }, [stopEdgePanLoop])

  const GUIDE_TOL = 3  // px — visual alignment guides, no force snap

  /** Register the setMarquee setter from CanvasRoot */
  const registerCallbacks = useCallback((setMarqueeFn, setResizing, setSnapGuidesFn, setDrawStrokeFn, setIsDraggingFn, setArrowPreviewFn, setConnectorSnapFn, setPlacementPreviewFn, setLinePreviewFn, setMindDropPreviewFn) => {
    setMarquee.current = setMarqueeFn
    setResizingRef.current = setResizing
    setSnapGuides.current = setSnapGuidesFn
    setDrawStroke.current = setDrawStrokeFn
    setIsDragging.current = setIsDraggingFn
    setArrowPreview.current = setArrowPreviewFn
    setConnectorSnap.current = setConnectorSnapFn
    setPlacementPreview.current = setPlacementPreviewFn
    setLinePreview.current = setLinePreviewFn
    setMindDropPreview.current = setMindDropPreviewFn
  }, [])

  /**
   * Convert screen coordinates to page coordinates.
   * Uses viewport-relative coords so drawing/hit-testing match the canvas when it is inset (sidebar, panels).
   */
  const screenToPage = useCallback((sx, sy) => {
    const rect = viewportRef.current?.getBoundingClientRect()
    const relX = rect ? sx - rect.left : sx
    const relY = rect ? sy - rect.top : sy
    const { camera } = useCanvasStore.getState()
    return {
      x: relX / camera.z - camera.x,
      y: relY / camera.z - camera.y,
    }
  }, [viewportRef])

  const screenToViewport = useCallback((sx, sy) => {
    const rect = viewportRef.current?.getBoundingClientRect()
    return {
      x: rect ? sx - rect.left : sx,
      y: rect ? sy - rect.top : sy,
    }
  }, [viewportRef])

  const pageBoxToViewportMarquee = useCallback((pageBox) => {
    const { camera } = useCanvasStore.getState()
    return {
      x1: (pageBox.x + camera.x) * camera.z,
      y1: (pageBox.y + camera.y) * camera.z,
      x2: (pageBox.x + pageBox.w + camera.x) * camera.z,
      y2: (pageBox.y + pageBox.h + camera.y) * camera.z,
    }
  }, [])

  const updateMarqueeSelection = useCallback((d, currentPagePoint) => {
    const pageBox = {
      x: Math.min(d.startPageX, currentPagePoint.x),
      y: Math.min(d.startPageY, currentPagePoint.y),
      w: Math.abs(currentPagePoint.x - d.startPageX),
      h: Math.abs(currentPagePoint.y - d.startPageY),
    }

    setMarquee.current?.(pageBoxToViewportMarquee(pageBox))

    const { shapes, currentPageId, activeGroupId } = useCanvasStore.getState()
    const rawHits = Object.values(shapes)
      .filter(s => s.pageId === currentPageId && boxesIntersect(s, pageBox))
      .map(s => s.id)
    // Members stand for their outermost group; group boxes alone never hit.
    const hits = resolveMarqueeIds(shapes, rawHits, activeGroupId)

    const next = d.baseSelection
      ? [...new Set([...d.baseSelection, ...hits])]
      : hits
    storeRef.current.setSelection(next)
  }, [pageBoxToViewportMarquee])

  /**
   * Find shape at screen coordinates (hit test).
   * Priority: children inside a frame > frame itself > other shapes (by zIndex).
   * This allows clicking a child inside a frame without selecting the frame.
   */
  const hitTest = useCallback((sx, sy) => {
    const { shapes, currentPageId, camera } = storeRef.current
    const { x: px, y: py } = screenToPage(sx, sy)
    // Keep insertion order as a deterministic tie-breaker for equal zIndex.
    // Rendering draws equal-z shapes in insertion order (later = visually on top),
    // so hit-testing must reverse that order to pick the visible topmost shape.
    const allOnPage = []
    const ordered = Object.values(shapes)
    for (let i = 0; i < ordered.length; i++) {
      const s = ordered[i]
      if (s.pageId !== currentPageId) continue
      // Connectors are picked on stroke only (ConnectorHitLayer), not bbox.
      // Groups have no body: a press in the gap between members hits canvas.
      if (NO_BOX_HIT_TYPES.has(s.type)) continue
      if (!pointInBox(px, py, shapeHitBounds(s, camera))) continue
      allOnPage.push({ shape: s, order: i })
    }
    allOnPage.sort((a, b) => (b.shape.zIndex - a.shape.zIndex) || (b.order - a.order))

    // Prefer non-frame shapes (children / regular shapes) over frames
    const nonFrame = allOnPage.find(({ shape }) => shape.type !== 'frame')

    // Lines and arrows are grabbed by stroke, not by their thin bounding box.
    // This also catches a miss from the CSS-transformed SVG hit layer. Over a
    // shape's body the press must land on the ink itself: arrows bound to a
    // node end right at its edge, and a wide grab zone there made the node
    // hard to click. Arrows paint above every shape; a line yields to any
    // shape stacked over it.
    const zoom = camera?.z ?? 1
    const connector = hitConnectorStroke(shapes, currentPageId, px, py, zoom,
      nonFrame ? { slop: connectorHitSlopOverBody(zoom) } : undefined)
    if (connector) return pickOverConnector(connector, ordered, allOnPage)

    if (nonFrame) return nonFrame.shape
    return allOnPage[0]?.shape ?? null
  }, [screenToPage])

  const hitTestConnectSnap = useMemo(
    () => createConnectSnapHitTest(screenToPage, storeRef),
    [screenToPage],
  )
  // Hold Cmd/Ctrl while drawing or dragging an arrow end to leave it loose
  // on the canvas, even right next to a shape (same key that turns off
  // resize snapping).
  const connectSnapFor = useCallback(
    (e) => ((e.metaKey || e.ctrlKey) ? () => null : hitTestConnectSnap),
    [hitTestConnectSnap],
  )

  // ── Pointer Down ──────────────────────────────────────────────────────────

  // Double-click tracking — detect two rapid hits on the same shape
  const lastHitId  = useRef(null)
  const lastHitTime = useRef(0)
  const suppressCanvasClickRef = useRef(false)
  // A6-330 / A6-369: first empty click that exits edit or clears selection;
  // a second click in the browser dblclick window must not trigger A6-301 zoom.
  const lastExitEditEmptyAt = useRef(0)
  const DOUBLE_CLICK_MS = 500

  const placeShape = useCallback((tool, point, explicitBox = null) => {
    const clampBox = (fallback) => {
      if (!explicitBox) return fallback
      const minW = fallback.minW ?? 20
      const minH = fallback.minH ?? 20
      const x = Math.min(explicitBox.x1, explicitBox.x2)
      const y = Math.min(explicitBox.y1, explicitBox.y2)
      const w = Math.max(minW, Math.abs(explicitBox.x2 - explicitBox.x1))
      const h = Math.max(minH, Math.abs(explicitBox.y2 - explicitBox.y1))
      return { x, y, w, h }
    }

    // One placer per tool; primitives share one placer for every geo.
    const PLACE_BY_TOOL = {
      note: placeNote,
      sticky: placeSticky,
      text: placeText,
      document: placeDocument,
      mindmap: placeMindmap,
      frame: placeFrame,
    }
    if (Object.hasOwn(PLACE_BY_TOOL, tool)) {
      PLACE_BY_TOOL[tool]()
      return
    }
    if (tool?.startsWith('primitive-')) placePrimitive()

    // Add the shape as one undo step, select it and open it for typing.
    function addAndEdit(cmd) {
      history.execute(cmd)
      if (cmd.id) {
        storeRef.current.setSelection([cmd.id])
        storeRef.current.setEditingId(cmd.id)
      }
      storeRef.current.setCurrentTool('select')
    }

    function placeNote() {
      const style = storeRef.current.getToolStyle?.('note') ?? {}
      const size = noteSizeDefault('card')
      const box = clampBox({
        x: point.x - size.w / 2,
        y: point.y - size.h / 2,
        w: size.w,
        h: size.h,
        minW: 140,
        minH: 90,
      })
      const cmd = addShapeCommand(storeRef.current, {
        type: 'note',
        ...box,
        props: {
          content: '',
          variant: 'card',
          color: style.color ?? CARD_PAPER,
          fontFamily: style.fontFamily ?? 'serif',
          textAlign: style.textAlign ?? 'left',
          fontSize: style.fontSize ?? 18,
          verticalAlign: style.verticalAlign ?? 'top',
          // Flat on the page with a hairline edge: only stickies lift.
          shadow: false,
          hairlineBorder: true,
        },
      })
      addAndEdit(cmd)
    }

    function placeSticky() {
      const style = storeRef.current.getToolStyle?.('sticky') ?? {}
      const size = noteSizeDefault('sticky')
      const box = clampBox({
        x: point.x - size.w / 2,
        y: point.y - size.h / 2,
        w: size.w,
        h: size.h,
        minW: 100,
        minH: 100,
      })
      const cmd = addShapeCommand(storeRef.current, {
        type: 'note',
        ...box,
        props: {
          content: '',
          variant: 'sticky',
          color: style.color ?? '#F5CA49',
          fontFamily: style.fontFamily ?? 'serif',
          textAlign: style.textAlign ?? 'center',
          fontSize: style.fontSize ?? 24,
          verticalAlign: style.verticalAlign ?? 'middle',
        },
      })
      addAndEdit(cmd)
    }

    function placeText() {
      const style = storeRef.current.getToolStyle?.('text') ?? {}
      const { w: textW, h: textH } = PLAIN_BOX_SIZE_DEFAULTS.text
      const box = clampBox({ x: point.x, y: point.y, w: textW, h: textH, minW: 120, minH: 28 })
      const cmd = addShapeCommand(storeRef.current, {
        type: 'text',
        ...box,
        props: {
          content: '',
          fontSize: style.fontSize ?? 32,
          color: style.color ?? 'rgba(0,0,0,0.85)',
          fontFamily: style.fontFamily ?? 'serif',
          textAlign: style.textAlign ?? 'left',
        },
      })
      addAndEdit(cmd)
    }

    function placeDocument() {
      const style = storeRef.current.getToolStyle?.('document') ?? {}
      const { w: docW, h: docH } = PLAIN_BOX_SIZE_DEFAULTS.document
      const box = clampBox({ x: point.x - docW / 2, y: point.y - docH / 2, w: docW, h: docH, minW: 220, minH: 160 })
      const cmd = addShapeCommand(storeRef.current, {
        type: 'document',
        ...box,
        props: {
          content: '',
          tags: [],
          background: style.background ?? '#FFFFFF',
          fontSize: style.fontSize ?? 18,
          fontFamily: style.fontFamily ?? 'serif',
          textAlign: style.textAlign ?? 'left',
          shadow: false,
          hairlineBorder: true,
        },
      })
      addAndEdit(cmd)
    }

    function placeMindmap() {
      // Drop a root node centered on the click, then type immediately. Wrapped
      // as one undoable action (mind-map mutations share the canvas history).
      const rootId = withMindmapHistory('Add mind map', () =>
        createMap({ label: '', x: point.x - NODE_W / 2, y: point.y - NODE_H / 2 }).rootId
      )
      storeRef.current.setSelection([rootId])
      storeRef.current.setEditingId(rootId)
      storeRef.current.setCurrentTool('select')
    }

    function placeFrame() {
      const style = storeRef.current.getToolStyle?.('frame') ?? {}
      const { w: frameW, h: frameH } = PLAIN_BOX_SIZE_DEFAULTS.frame
      // Frames drop centered on the pointer.
      const box = clampBox({
        x: point.x - frameW / 2,
        y: point.y - frameH / 2,
        w: frameW,
        h: frameH,
        minW: 120,
        minH: 80,
      })
      const cmd = addShapeCommand(storeRef.current, {
        type: 'frame',
        ...box,
        props: {
          label: 'Frame',
          background: style.background ?? '#ffffff',
          colorTint: style.colorTint ?? '#FFD60022',
        },
      })
      history.execute(cmd)
      // The tool switch clears the selection, so it goes first.
      storeRef.current.setCurrentTool('select')
      if (cmd.id) storeRef.current.setSelection([cmd.id])
      // An A2 frame is bigger than the screen at 100%: show all of it.
      revealPlacedShape(useCanvasStore.getState(), cmd.id, { drawn: Boolean(explicitBox) })
    }

    function placePrimitive() {
      const rawGeo = tool.replace('primitive-', '')
      const { geo: normalizedGeo, borderRadius } = normalizePrimitiveGeo(rawGeo)
      const size = defaultPrimitiveSize(normalizedGeo)
      const box = clampBox({
        x: point.x - size.w / 2,
        y: point.y - size.h / 2,
        w: size.w,
        h: size.h,
        minW: 20,
        minH: 20,
      })
      const isIcon = normalizedGeo === 'icon'
      const cmd = addShapeCommand(storeRef.current, {
        type: 'primitive',
        ...box,
        props: primitiveToolProps(storeRef.current, normalizedGeo, borderRadius),
      })
      history.execute(cmd)
      // A shape opens for its label right away, so letters typed next go into
      // it instead of firing tool shortcuts. An icon has no label to type.
      // The tool switch clears the selection, so it goes first.
      storeRef.current.setCurrentTool('select')
      if (cmd.id) {
        storeRef.current.setSelection([cmd.id])
        if (!isIcon) storeRef.current.setEditingId(cmd.id)
      }
    }
  }, [])

  const onPointerDown = useCallback((e) => {
    // Ignore secondary touches/palms while a pen/highlighter stroke is active.
    if (isForeignDrawPointer(drag.current, e)) return

    // Reclaim keyboard focus for canvas shortcuts (undo, delete, tool keys, etc.).
    // Only steal focus when it is outside our own subtree — preserves TipTap editing sessions.
    const vp = viewportRef.current
    if (vp && !vp.contains(document.activeElement)) {
      vp.focus({ preventScroll: true })
    }

    const { currentTool, selectedIds } = storeRef.current

    // Each step below starts one kind of press and returns true when it did.
    // They run in this order; the first that takes the press ends it.
    if (startPanPress()) return
    if (selectOnRightClick()) return
    if (e.button !== 0) return
    if (startHandPan()) return
    if (startDrawStroke()) return
    if (startErase()) return
    if (startArrowDraw()) return
    if (startLineDraw()) return
    if (startCommentPin()) return
    if (currentTool === 'select') {
      selectToolPress()
      return
    }
    startPlaceShape()

    // Middle mouse, Space+drag (Figma / FigJam), or Alt+drag outside select tool → pan.
    // Alt+drag in select tool is handled below (hit shape → duplicate-move; empty → pan).
    function startPanPress() {
      if (!(e.button === 1 || (e.button === 0 && transientKeys.spacePan) || (e.button === 0 && pointerAlt(e) && currentTool !== 'select'))) return false
      drag.current = { type: 'pan', lastX: e.clientX, lastY: e.clientY }
      onCursorChange?.('grabbing')
      e.currentTarget.setPointerCapture(e.pointerId)
      return true
    }

    // The context menu acts on the selection, so right-clicking a shape outside it selects that shape.
    function selectOnRightClick() {
      if (!(e.button === 2 && currentTool === 'select')) return false
      const hit = selectTargetFor(useCanvasStore.getState(), hitTest(e.clientX, e.clientY), e)
      if (hit && !selectedIds.has(hit.id)) storeRef.current.setSelection([hit.id])
      return true
    }

    function startHandPan() {
      if (!(currentTool === 'hand')) return false
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current = { type: 'pan', lastX: e.clientX, lastY: e.clientY }
      onCursorChange?.('grabbing')
      return true
    }

    // ── Draw / Highlight tool ───────────────────────────────────────────────
    function startDrawStroke() {
      if (!(currentTool === 'draw' || currentTool === 'highlight')) return false
      e.preventDefault?.()
      clearNativeTextSelection()
      // Capture pointer so events keep firing even if pointer leaves the element
      e.currentTarget.setPointerCapture?.(e.pointerId)
      const nextDrag = beginDrawDrag(e, currentTool, storeRef.current, viewportRef)
      drag.current = nextDrag
      setDrawingStroke(true)
      setDrawStroke.current?.(nextDrag.liveStroke)
      onCursorChange?.('crosshair')
      return true
    }

    // ── Eraser tool ─────────────────────────────────────────────────────────
    function startErase() {
      if (!(currentTool === 'eraser')) return false
      e.preventDefault?.()
      clearNativeTextSelection()
      e.currentTarget.setPointerCapture(e.pointerId)
      const eraserStyle = storeRef.current.getToolStyle?.('eraser') ?? {}
      drag.current = {
        type: 'erase',
        mode: eraserStyle.mode ?? 'pixel',
        size: eraserStyle.size ?? 16,
        lastX: e.clientX,
        lastY: e.clientY,
        erasedIds: new Set(),
        deletedShapes: [],
        taken: [],
        pixelBefore: new Map(),
        pixelAddedIds: [],
        pixelCreatedIds: new Set(),
      }
      onCursorChange?.('cell')
      return true
    }

    // ── Arrow tool — drag to draw a connector, snap to shape on release ──────
    function startArrowDraw() {
      if (!(currentTool === 'arrow')) return false
      drag.current = beginConnectorDraw({
        clientX: e.clientX,
        clientY: e.clientY,
        storeRef,
        hitTestConnectSnap: connectSnapFor(e),
        hitTest: (e.metaKey || e.ctrlKey) ? () => null : hitTest,
        screenToPage,
        setArrowPreview: (v) => setArrowPreview.current?.(v),
        setConnectorSnap: (v) => setConnectorSnap.current?.(v),
      })
      onCursorChange?.('crosshair')
      e.currentTarget.setPointerCapture(e.pointerId)
      return true
    }

    // ── Line tool — drag point-to-point straight segment ─────────────────────
    function startLineDraw() {
      if (!(currentTool === 'line')) return false
      drag.current = beginLineDraw({
        clientX: e.clientX,
        clientY: e.clientY,
        storeRef,
        screenToPage,
        setLinePreview: (v) => setLinePreview.current?.(v),
        setConnectorSnap: (v) => setConnectorSnap.current?.(v),
      })
      onCursorChange?.('crosshair')
      e.currentTarget.setPointerCapture(e.pointerId)
      return true
    }

    // ── Comment tool — a still click drops a pin ──────────────────────────────
    function startCommentPin() {
      if (!(currentTool === 'comment')) return false
      // Stop the browser dragging an image or selecting note text out from under the pin.
      e.preventDefault()
      if (storeRef.current.editingId) storeRef.current.setEditingId(null)
      e.currentTarget.setPointerCapture(e.pointerId)
      const hit = hitTest(e.clientX, e.clientY)
      drag.current = { type: 'none', commentClick: { clientX: e.clientX, clientY: e.clientY, shapeId: hit?.id ?? null } }
      return true
    }

    function selectToolPress() {
      // Option+drag copies. preventDefault so an image does not start a native
      // drag, and a note does not start a text selection, under the copy.
      if (e.button === 0 && pointerAlt(e)) e.preventDefault()
      if (leaveEditingOnPress()) return

      // From here on we need pointer capture for move / marquee / dblclick-to-edit paths.
      e.currentTarget.setPointerCapture(e.pointerId)

      // Hit test the click — a group member resolves to its group (Cmd/Ctrl: the leaf).
      const hit = selectTargetFor(useCanvasStore.getState(), hitTest(e.clientX, e.clientY), e)

      if (hit) pressOnShape(hit)
      else pressOnEmptyCanvas()
    }

    // If something is being edited and the user clicks outside it, stop editing.
    // True when the press ends here.
    function leaveEditingOnPress() {
      const currentEditingId = storeRef.current.editingId
      if (!currentEditingId) return false
      const hit = hitTest(e.clientX, e.clientY)
      if (!hit || hit.id !== currentEditingId) {
        storeRef.current.setEditingId(null)
        // If they clicked a different shape, let the click fall through to normal select.
        // If they clicked empty canvas, just return.
        if (!hit) {
          // A6-330: stamp exit so the synthetic dblclick from a quick second
          // empty click does not jump zoom (50%/66% → 100% via A6-301).
          lastExitEditEmptyAt.current = Date.now()
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { type: 'none' }
          return true
        }
        return false
      }
      // Pointer on the editing shape — do NOT capture on the viewport so ProseMirror
      // can own the gesture for text drag-selection (no capture was set yet).
      drag.current = { type: 'none' }
      return true
    }

    function pressOnShape(hit) {
      if (editOnDoubleClick(hit)) return

      // If not already selected, replace selection (unless shift)
      if (!selectedIds.has(hit.id)) {
        if (e.shiftKey) {
          storeRef.current.addToSelection(hit.id)
        } else {
          storeRef.current.setSelection([hit.id])
        }
      }

      if (startImageFillPan(hit)) return
      startMoveDrag(hit)
    }

    // Double-click detection: two rapid hits on same shape → start editing.
    // True when the press started an edit; otherwise it stamps this hit.
    function editOnDoubleClick(hit) {
      if (hit.locked) return false
      const now = Date.now()
      const sameHitWithinDbl =
        lastHitId.current === hit.id && now - lastHitTime.current < DOUBLE_CLICK_MS
      // Document titles / frame labels own rename on pointerup (file-rename).
      // A second hit on that chrome must not steal into body/label edit here —
      // that blocked select-then-immediate-drag from the label (A6-362).
      const onLabelChrome = sameHitWithinDbl && pressOnLabelChrome(e)
      const editable = sameHitWithinDbl && !onLabelChrome
      if (editable && (hit.type === 'frame' || hit.type === 'primitive')) {
        // Double-click on frame / primitive → inline label edit
        storeRef.current.setSelection([hit.id])
        storeRef.current.setEditingId(hit.id)
        lastHitId.current = null
        lastHitTime.current = 0
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { type: 'none' }
        return true
      }
      if (editable && POINTER_TEXT_EDITABLE.has(hit.type) && !isLinkPress(e)) {
        // Activate editing with pointer coords (same as ShapeWrapper dblclick) so TipTap can
        // posAtCoords + word-select; setEditingId alone clears editingIntent and broke double-click.
        // A second click on a hyperlink is "open", not "edit" — do not trip this path.
        storeRef.current.setSelection([hit.id])
        storeRef.current.beginEditingFromPointer(hit.id, {
          clientX: e.clientX,
          clientY: e.clientY,
          isDoubleClick: true,
        })
        lastHitId.current = null
        lastHitTime.current = 0
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { type: 'none' }
        return true
      }
      if (isLinkPress(e)) {
        // A link click must not count as the first half of double-click-to-edit
        // (select-then-open on the same shape looks like a double-click).
        lastHitId.current = null
        lastHitTime.current = 0
      } else {
        lastHitId.current = hit.id
        lastHitTime.current = now
      }
      return false
    }

    // Image framing mode: drag photo to pan — only without page-anchored world (then drag moves frame).
    function startImageFillPan(hit) {
      if (!(
        hit.type === 'image'
        && !hit.locked
        && storeRef.current.imageFramingShapeId === hit.id
        && !hasImageWorldAnchor(hit.props)
      )) return false
      if (!pressPansImageFill(hit, e)) return false
      drag.current = imageFillPanDrag(hit, e)
      setIsDragging.current?.(true)
      onCursorChange?.('grabbing')
      return true
    }

    // Start a move drag
    // If moving a frame, its children come along automatically (handled in onPointerMove)
    // Key: when the clicked shape is already in the selection, drag ALL selected shapes
    // as a group. Previously this always used `new Set([hit.id])`, breaking multi-select move.
    function startMoveDrag(hit) {
      const wasSelected = selectedIds.has(hit.id)
      const sel = e.shiftKey
        ? new Set([...selectedIds, hit.id])
        : wasSelected
          ? new Set(selectedIds)
          : new Set([hit.id])
      const movableIds = [...sel].filter((id) => storeRef.current.shapes[id] && !storeRef.current.shapes[id].locked)
      // Original positions of the unlocked picked shapes and everything frames / groups hold.
      const origPositions = originalPositions(storeRef.current.shapes, movableIds)
      drag.current = {
        type: 'move',
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        shapeIds: movableIds,
        selectedCount: sel.size,
        clickedId: hit.id,
        origPositions,
        moved: false,
        shiftKey: e.shiftKey,
        wasSelected,
        // Viewport pointer-capture steals the later `click` from the <a>.
        // Open on a still pointerup instead (same rule as document link activation).
        linkHref: hrefFromPress(e),
        // Option copies instead of moving (at the press or mid-drag), except
        // while cropping, where Option insets the crop from the centre.
        canDuplicate: movableIds.length > 0 && storeRef.current.imageFramingShapeId !== hit.id,
      }
      if (movableIds.length > 0) {
        setIsDragging.current?.(true)
        onCursorChange?.('move')
      }
    }

    function pressOnEmptyCanvas() {
      // Alt+drag on empty canvas → pan (nothing to duplicate).
      if (pointerAlt(e)) {
        drag.current = { type: 'pan', lastX: e.clientX, lastY: e.clientY }
        onCursorChange?.('grabbing')
        return
      }

      // Click on empty canvas — start a marquee box.
      // Guard: if we're within the double-click timing window (lastHitId still set),
      // the shape may have snapped slightly during the first tap and moved away from
      // the cursor. In that case, swallowing the event prevents a false deselect.
      const now = Date.now()
      if (lastHitId.current !== null && now - lastHitTime.current < 500) {
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { type: 'none' }
        return
      }
      // Shift+marquee adds to the existing selection (Figma/Sketch convention).
      // Plain marquee replaces selection — clear up front so the live update reads cleanly.
      const baseSelection = e.shiftKey ? new Set(selectedIds) : null
      const hadSelection = selectedIds.size > 0
      if (!e.shiftKey) storeRef.current.clearSelection()
      // A6-369: deselect via empty click must not pair with a quick second click as zoom.
      if (hadSelection && !e.shiftKey) {
        lastExitEditEmptyAt.current = Date.now()
      }
      const startPage = screenToPage(e.clientX, e.clientY)
      const startViewport = screenToViewport(e.clientX, e.clientY)
      drag.current = {
        type: 'marquee',
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        startPageX: startPage.x,
        startPageY: startPage.y,
        lastPageX: startPage.x,
        lastPageY: startPage.y,
        baseSelection,
      }
      setMarquee.current?.({ x1: startViewport.x, y1: startViewport.y, x2: startViewport.x, y2: startViewport.y })
    }

    // Placement tools: support precise click-drag sizing.
    function startPlaceShape() {
      if (!(
        currentTool === 'note' ||
        currentTool === 'sticky' ||
        currentTool === 'text' ||
        currentTool === 'document' ||
        currentTool === 'frame' ||
        currentTool?.startsWith('primitive-')
      )) return
      const { x, y } = screenToPage(e.clientX, e.clientY)
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current = {
        type: 'place-shape',
        tool: currentTool,
        startSX: e.clientX,
        startSY: e.clientY,
        startX: x,
        startY: y,
        lastX: x,
        lastY: y,
        moved: false,
      }
      onCursorChange?.('crosshair')
    }
  }, [hitTest, onCursorChange, screenToPage, screenToViewport, viewportRef])

  /**
   * Drag-to-reparent tracking: while a single mind-node (or promotable note/
   * text shape) is move-dragged, find the mind-node under the cursor that
   * could adopt it and publish the preview edge. The commit happens on pointer
   * up; the eligibility check and exclude set are computed once per drag.
   */
  const updateMindDropTarget = useCallback((d, e) => {
    if (d.shapeIds.length !== 1) return
    const { shapes, currentPageId } = storeRef.current
    const dragged = shapes[d.shapeIds[0]]
    if (!dragged) return
    if (d.mindDropKind === undefined) {
      d.mindDropKind = isMindNode(dragged) ? 'reparent' : canPromoteToNode(dragged) ? 'promote' : null
      d.mindDropExclude = d.mindDropKind ? dropExcludeIds(shapes, dragged.id) : null
      d.mindDropTargetId = null
    }
    if (!d.mindDropKind) return
    const { x, y } = screenToPage(e.clientX, e.clientY)
    const target = findMindDropTarget(shapes, { pageId: currentPageId, x, y, excludeIds: d.mindDropExclude })
    const targetId = target?.id ?? null
    if (targetId !== d.mindDropTargetId) {
      d.mindDropTargetId = targetId
      setMindDropPreview.current?.(targetId ? { parentId: targetId, childId: dragged.id } : null)
    }
  }, [screenToPage])

  // ── Pointer Move ──────────────────────────────────────────────────────────

  const onPointerMove = useCallback((e) => {
    const d = drag.current
    if (!d || d.type === 'none') return
    if (isForeignDrawPointer(d, e)) return

    // One handler per kind of drag; the drag's type picks it.
    const MOVE_BY_TYPE = {
      pan: movePan,
      'place-shape': movePlaceShape,
      move: moveShapes,
      'duplicate-move': moveShapes,
      'image-fill-pan': moveImageFillPan,
      'image-fill-scale': moveImageFillScale,
      marquee: moveMarquee,
      'group-resize': moveGroupResizeDrag,
      resize: moveResize,
      rotate: moveRotate,
      'bend-drag': moveBend,
      'endpoint-drag': moveEndpoint,
      'line-endpoint-drag': moveLineEndpoint,
      draw: moveDraw,
      'arrow-draw': moveArrowDraw,
      'line-draw': moveLineDraw,
      erase: moveErase,
    }
    MOVE_BY_TYPE[d.type]?.()

    function movePan() {
      const dx = (e.clientX - d.lastX) / storeRef.current.camera.z
      const dy = (e.clientY - d.lastY) / storeRef.current.camera.z
      storeRef.current.panCamera(dx, dy)
      d.lastX = e.clientX
      d.lastY = e.clientY
      return
    }

    function movePlaceShape() {
      const { x, y } = screenToPage(e.clientX, e.clientY)
      d.lastX = x
      d.lastY = y
      const z = storeRef.current.camera.z
      const totalDx = (e.clientX - d.startSX) / z
      const totalDy = (e.clientY - d.startSY) / z
      const MIN_DRAG = 4 / z
      d.moved = d.moved || Math.abs(totalDx) >= MIN_DRAG || Math.abs(totalDy) >= MIN_DRAG
      if (d.moved) {
        const x1 = Math.min(d.startX, d.lastX)
        const y1 = Math.min(d.startY, d.lastY)
        const w = Math.max(1, Math.abs(d.lastX - d.startX))
        const h = Math.max(1, Math.abs(d.lastY - d.startY))
        setPlacementPreview.current?.({ tool: d.tool, x: x1, y: y1, w, h })
      }
      return
    }

    // Near the viewport edge a move drag pans the board under the shapes.
    function edgePanWhileMoving(z) {
      const rect = viewportRef.current?.getBoundingClientRect()
      if (rect) {
        const ed = edgePanDeltaForDrag(e, rect, z)
        if (ed.dx !== 0 || ed.dy !== 0) {
          storeRef.current.panCamera(ed.dx, ed.dy)
          // Keep grab point: (client − start)/z stays aligned with the object under the cursor.
          d.startX += ed.dx * z
          d.startY += ed.dy * z
          scheduleEdgePanStationaryIfNeeded()
        }
      }
    }

    function moveShapes() {
      if (!d.shapeIds.length) return
      stopEdgePanLoop()
      d.lastX = e.clientX
      d.lastY = e.clientY
      lastMoveEventAtRef.current = performance.now()

      const z = storeRef.current.camera.z
      edgePanWhileMoving(z)

      // Screen delta in page units — independent of camera.x/y, so it stays correct when edge-pan
      // moves the camera (unlike page − startPage, which would shift without the mouse moving).
      const totalDx = (e.clientX - d.startX) / z
      const totalDy = (e.clientY - d.startY) / z
      // 4px screen-space dead zone — prevents accidental snap/move on trackpad
      // double-clicks where a tiny wobble (<1px) moves the cursor between taps.
      const MIN_DRAG = 4 / z
      if (Math.abs(totalDx) < MIN_DRAG && Math.abs(totalDy) < MIN_DRAG && !d.moved) return
      d.moved = true

      syncDuplicateMode()

      // Alt+drag passed the dead zone: make the clones now and move them.
      if (d.type === 'duplicate-move' && d.cloneFrom) {
        cloneForDuplicateMove(useCanvasStore.getState(), d)
        onCursorChange?.('copy')
      }

      // Build full set of shapes to move: selected + everything frames / groups hold
      const toMove = withContainerDescendants(storeRef.current.shapes, d.shapeIds)

      // A body drag on a connector should carry the stroke off its snapped shapes
      // (unless a bound target is moving with it). type:line already translates
      // with x/y; bound arrows ignore x/y until their endpoints are frozen.
      freeBoundArrowsForMove(useCanvasStore.getState(), d, toMove)

      // Compute unsnapped bounding box of ALL selected shapes at their tentative position
      const mbox = movedSelectionBox(storeRef.current.shapes, d, totalDx, totalDy)
      if (!mbox) return

      // Gather static (non-moving) shapes on the same page
      const { shapes: allShapes, currentPageId } = storeRef.current
      const staticShapes = Object.values(allShapes).filter(s =>
        s.pageId === currentPageId && !toMove.has(s.id)
      )

      const { snapDx, snapDy, guides } = computeAlignmentSnap(mbox, staticShapes, z)

      // Apply origPositions + total cursor delta + snap correction
      const updates = [...toMove].map(id => {
        const orig = d.origPositions[id]
        const s = storeRef.current.shapes[id]
        if (!orig || !s || s.locked) return null
        return { id, x: orig.x + totalDx + snapDx, y: orig.y + totalDy + snapDy }
      }).filter(Boolean)
      if (!updates.length) return
      storeRef.current.updateShapes(updates)

      // Duplicate-move never restructures — a drop only reparents a real drag.
      if (d.type === 'move') updateMindDropTarget(d, e)

      setSnapGuides.current?.(guides)
      return
    }

    // Option down → copies follow the pointer; Option up → back to a plain move.
    function syncDuplicateMode() {
      const wantCopy = pointerAlt(e) && d.canDuplicate
      if (wantCopy && d.type === 'move') {
        if (enterDuplicateMode(useCanvasStore.getState(), d)) setMindDropPreview.current?.(null)
      } else if (!wantCopy && d.type === 'duplicate-move') {
        leaveDuplicateMode(useCanvasStore.getState(), d)
        onCursorChange?.('move')
      }
    }

    function moveImageFillPan() {
      const s = storeRef.current.shapes[d.shapeId]
      if (!s || s.type !== 'image') return
      const z = storeRef.current.camera.z
      const totalDx = (e.clientX - d.startX) / z
      const totalDy = (e.clientY - d.startY) / z
      const MIN_DRAG = 4 / z
      if (Math.abs(totalDx) < MIN_DRAG && Math.abs(totalDy) < MIN_DRAG && !d.moved) return
      d.moved = true
      const { alongW, alongH } = pageDeltaToShapeLocal(totalDx, totalDy, s.rotation)
      const { layout } = layoutFromShape(s)
      if (!layout) return
      let npx = d.origPanX + alongW
      let npy = d.origPanY + alongH
      npx = clamp(npx, -layout.maxPanX, layout.maxPanX)
      npy = clamp(npy, -layout.maxPanY, layout.maxPanY)
      storeRef.current.updateShape(d.shapeId, {
        props: { ...s.props, imagePanX: npx, imagePanY: npy },
      })
      return
    }

    function moveImageFillScale() {
      const s = storeRef.current.shapes[d.shapeId]
      if (!s || s.type !== 'image') return
      const { camera } = storeRef.current
      const cx = s.x + s.w / 2
      const cy = s.y + s.h / 2
      const cur = screenToPage(e.clientX, e.clientY)
      const curDist = Math.max(12 / camera.z, Math.hypot(cur.x - cx, cur.y - cy))
      const ratio = curDist / d.startDist

      if (d.useWorld) scaleImageWorld(s, ratio)
      else scaleImageFillZoom(s, ratio)
      return
    }

    // Framing an anchored photo: scale the bitmap in page space, centre kept.
    function scaleImageWorld(s, ratio) {
      const nw = Number(s.props?.naturalW) || 0
      const nh = Number(s.props?.naturalH) || 0
      if (!nw || !nh) return
      const { vw, vh } = imageViewportPx(s)
      const cover = Math.max(vw / nw, vh / nh)
      const minW = nw * cover
      const maxW = nw * cover * 8
      let newW = d.origWorldW * ratio
      newW = clamp(newW, minW, maxW)
      const ar = d.origWorldH / d.origWorldW
      const newH = newW * ar
      storeRef.current.updateShape(d.shapeId, {
        props: {
          ...s.props,
          imageWorldW: newW,
          imageWorldH: newH,
          imageWorldCX: d.origWorldCX,
          imageWorldCY: d.origWorldCY,
        },
      })
    }

    // Framing a plain photo: zoom the fill, pan clamped to the new zoom.
    function scaleImageFillZoom(s, ratio) {
      const newScale = Math.min(8, Math.max(1, d.origScale * ratio))
      const { layout } = layoutFromShape({ ...s, props: { ...s.props, imageFillScale: newScale } })
      const px = layout
        ? clamp(s.props?.imagePanX ?? 0, -layout.maxPanX, layout.maxPanX)
        : (s.props?.imagePanX ?? 0)
      const py = layout
        ? clamp(s.props?.imagePanY ?? 0, -layout.maxPanY, layout.maxPanY)
        : (s.props?.imagePanY ?? 0)
      storeRef.current.updateShape(d.shapeId, {
        props: { ...s.props, imageFillScale: newScale, imagePanX: px, imagePanY: py },
      })
    }

    function moveMarquee() {
      d.lastX = e.clientX
      d.lastY = e.clientY

      const rect = viewportRef.current?.getBoundingClientRect()
      if (rect) {
        const z = storeRef.current.camera.z
        const ed = edgePanDeltaForDrag(e, rect, z)
        if (ed.dx !== 0 || ed.dy !== 0) {
          storeRef.current.panCamera(ed.dx, ed.dy)
        }
      }

      const currentPagePoint = screenToPage(e.clientX, e.clientY)
      d.lastPageX = currentPagePoint.x
      d.lastPageY = currentPagePoint.y
      updateMarqueeSelection(d, currentPagePoint)
      return
    }

    function moveGroupResizeDrag() {
      moveGroupResize({
        store: useCanvasStore.getState(),
        d,
        e,
        screenToPage,
        viewportRef,
        setSnapGuides: setSnapGuides.current,
      })
      return
    }

    function moveResize() {
      const { camera } = storeRef.current
      const anchor = d.resizeAnchor
      const ob = d.origBbox  // original union bounding box — immutable

      // Total delta from drag start (avoids floating-point drift on each tick)
      const totalDx = (e.clientX - d.startX) / camera.z
      const totalDy = (e.clientY - d.startY) / camera.z
      // Screen-space dead zone — ignore tiny wobble so handle clicks don't lock
      // text height (A6-317).
      if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) {
        return
      }
      d.moved = true
      d.lastX = e.clientX
      d.lastY = e.clientY

      // For aspect-locked shapes (circle, star, etc.), proportional is the default;
      // Shift releases it. For free-form shapes, Shift enables proportional.
      // Option/Alt resizes from the center (crop inset from all sides).
      // Prefer the live key flag — pointer events sometimes drop altKey.
      const wantProportional = d.defaultProportional ? !e.shiftKey : e.shiftKey
      const fromCenter = pointerAlt(e)
      const rotated = isNonZeroRotation(d.rotation)
      const { x: pageX, y: pageY } = screenToPage(e.clientX, e.clientY)
      const resizeArgs = {
        anchor,
        origBbox: ob,
        totalDx,
        totalDy,
        pageX,
        pageY,
        proportional: wantProportional,
        fromCenter,
      }
      const nextBox = rotated
        ? computeRotatedResizeBbox({ ...resizeArgs, rotationDeg: d.rotation })
        : computeResizeBbox(resizeArgs)

      // Edge + size snap (Figma / tldraw). Cmd/Ctrl turns it off; Option-inset
      // and rotated single-shape resize skip it so a snap cannot break symmetry.
      const skipSnap = e.metaKey || e.ctrlKey || fromCenter || rotated
      const snapped = skipSnap
        ? { box: nextBox, guides: [] }
        : snapResizeTarget({
          store: storeRef.current,
          viewportRef,
          anchor,
          origBbox: ob,
          box: nextBox,
          staticIds: new Set(d.shapeIds),
          proportional: wantProportional,
        })

      const updates = buildResizeUpdates(d, snapped.box, storeRef.current.imageFramingShapeId)
      storeRef.current.updateShapes(updates)
      setSnapGuides.current?.(snapped.guides)
    }

    function moveRotate() {
      const { camera } = storeRef.current
      const rect = viewportRef.current?.getBoundingClientRect()
      // Window-relative screen center so atan2 matches e.clientX/Y (same as screenToPage / ShapeLayer).
      const screenCX = rect
        ? rect.left + (d.centerX + camera.x) * camera.z
        : (d.centerX + camera.x) * camera.z
      const screenCY = rect
        ? rect.top + (d.centerY + camera.y) * camera.z
        : (d.centerY + camera.y) * camera.z
      const currentAngle = Math.atan2(e.clientY - screenCY, e.clientX - screenCX)
      const delta = currentAngle - d.startAngle
      const newRotation = d.origRotation + (delta * 180 / Math.PI)
      storeRef.current.updateShape(d.shapeId, { rotation: newRotation })
    }

    function moveBend() {
      const { x, y } = screenToPage(e.clientX, e.clientY)
      const mx  = (d.x1 + d.x2) / 2
      const my  = (d.y1 + d.y2) / 2
      const dx  = d.x2 - d.x1
      const dy  = d.y2 - d.y1
      const len = Math.sqrt(dx * dx + dy * dy) || 1
      // Perpendicular unit vector
      const perpX = -dy / len
      const perpY =  dx / len
      // Signed offset of drag point from the baseline midpoint, along perp axis
      const offset = (x - mx) * perpX + (y - my) * perpY
      const bend   = Math.max(-2.5, Math.min(2.5, offset / (len * 0.4)))
      const shape = storeRef.current.shapes[d.arrowId]
      if (shape) {
        storeRef.current.updateShape(d.arrowId, { props: { ...shape.props, bend } })
      }
    }

    function moveEndpoint() {
      moveConnectorEndpoint({
        dragState: d,
        clientX: e.clientX,
        clientY: e.clientY,
        storeRef,
        hitTestConnectSnap: connectSnapFor(e),
        screenToPage,
        setConnectorSnap: (v) => setConnectorSnap.current?.(v),
      })
    }

    function moveLineEndpoint() {
      const { x, y } = screenToPage(e.clientX, e.clientY)
      const shape = storeRef.current.shapes[d.lineId]
      if (!shape?.props?.points?.length) return
      const anchorIdx = d.pointIndex === 0 ? shape.props.points.length - 1 : 0
      const anchorRel = shape.props.points[anchorIdx]
      const anchorPage = { x: shape.x + anchorRel.x, y: shape.y + anchorRel.y }
      let nextPage = { x, y }
      if (e.shiftKey) nextPage = snapPointToAngle(anchorPage, nextPage)
      const relPts = shape.props.points.map((p, i) =>
        i === d.pointIndex ? { x: nextPage.x - shape.x, y: nextPage.y - shape.y } : { ...p }
      )
      const pagePts = relPts.map(p => ({ x: shape.x + p.x, y: shape.y + p.y }))
      const lineData = pagePointsToLineShape(pagePts, {
        spline: shape.props.spline,
        color: shape.props.color,
        dash: shape.props.dash,
        strokeWidth: shape.props.strokeWidth,
      })
      if (lineData) {
        storeRef.current.updateShape(d.lineId, {
          x: lineData.x,
          y: lineData.y,
          w: lineData.w,
          h: lineData.h,
          props: { ...shape.props, ...lineData.props },
        })
      }
    }

    function moveDraw() {
      if (!appendDrawSamples(d, e, storeRef.current.camera)) return
      setDrawStroke.current?.(d.liveStroke)
    }

    function moveArrowDraw() {
      const { x, y } = screenToPage(e.clientX, e.clientY)
      d.curX = x
      d.curY = y
      updateConnectorDrawPreview({
        dragState: d,
        clientX: e.clientX,
        clientY: e.clientY,
        storeRef,
        hitTestConnectSnap: connectSnapFor(e),
        screenToPage,
        setArrowPreview: (v) => setArrowPreview.current?.(v),
        setConnectorSnap: (v) => setConnectorSnap.current?.(v),
      })
    }

    function moveLineDraw() {
      updateLineDrawPreview({
        dragState: d,
        clientX: e.clientX,
        clientY: e.clientY,
        shiftKey: e.shiftKey,
        storeRef,
        screenToPage,
        setLinePreview: (v) => setLinePreview.current?.(v),
        setConnectorSnap: (v) => setConnectorSnap.current?.(v),
      })
    }

    function moveErase() {
      const { x, y } = screenToPage(e.clientX, e.clientY)
      const hit = d.size ?? 16
      if (d.mode === 'object') eraseObjectAt(storeRef.current, d, x, y, hit)
      else erasePixelAt(storeRef.current, d, x, y, hit)
      d.lastX = e.clientX
      d.lastY = e.clientY
    }
  }, [hitTest, onCursorChange, screenToPage, scheduleEdgePanStationaryIfNeeded, stopEdgePanLoop, updateMarqueeSelection, updateMindDropTarget, viewportRef])

  // Refresh active move/resize drags immediately when a modifier key changes,
  // without waiting for the next pointermove.
  useEffect(() => {
    const onModifierKey = (ev) => {
      const refresh = modifierRefreshEvent(drag.current, ev)
      if (refresh) onPointerMove(refresh)
    }
    window.addEventListener('keydown', onModifierKey)
    window.addEventListener('keyup', onModifierKey)
    return () => {
      window.removeEventListener('keydown', onModifierKey)
      window.removeEventListener('keyup', onModifierKey)
    }
  }, [onPointerMove])

  // ── Pointer Up ────────────────────────────────────────────────────────────

  const onPointerUp = useCallback((e) => {
    const d = drag.current
    if (!d || isForeignDrawPointer(d, e)) return
    stopEdgePanLoop()
    // Still click on a hyperlink: open it. Capture on the viewport means the
    // <a> never sees `click`, which is why notes/text showed a pointer cursor
    // and then entered edit instead of opening.
    handleStillClick()

    // Drag-to-reparent drop: a mind-node dropped on another mind-node is
    // adopted as its child (subtree in tow); a note/text shape is promoted
    // into the tree. The drop is one withHistory step (positions included),
    // so it REPLACES the generic move commit below.
    let mindDropDone = false
    dropOnMindNode()

    if (d.type === 'move' && d.moved && !mindDropDone) {
      commitMoveDrag(useCanvasStore.getState(), d)
    }

    // Still click with the Comment tool → a comment for Em there (on the shape when one was hit).
    startClickComment()

    finishDuplicate()

    finishDraw()

    if (d.type === 'marquee') {
      setMarquee.current?.(null)
    }

    finishPlaceShape()

    finishArrowDraw()

    finishLineDraw()

    finishObjectErase()

    finishPixelErase()

    if (d.type === 'group-resize') commitGroupResize(useCanvasStore.getState(), d)

    finishResize()

    finishRotate()

    finishBendDrag()

    finishEndpointDrag()

    finishLineEndpointDrag()

    finishImageFillPan()

    finishImageFillScale()

    // Clear live stroke, guides, dragging state
    setDrawStroke.current?.(null)
    setPlacementPreview.current?.(null)
    setMindDropPreview.current?.(null)
    setSnapGuides.current?.([])
    setIsDragging.current?.(false)
    clearConnectorChrome(
      (v) => setArrowPreview.current?.(v),
      (v) => setConnectorSnap.current?.(v),
      (v) => setLinePreview.current?.(v),
    )

    onCursorChange?.('default')
    drag.current = null

    // ── What each kind of drag does on release (hoisted; they read d and e) ──
    // A release without a drag: open a link, narrow or trim the selection, or edit a mind-node.
    function handleStillClick() {
      if (d.type !== 'move' || d.moved) return
      const count = stillClickCount(d)
      if (d.linkHref) {
        if (typeof window !== 'undefined') {
          window.open(d.linkHref, '_blank', 'noopener,noreferrer')
        }
      }
      // Shift+click on an already-selected shape (no drag) → remove it from the selection.
      // Pointer-down kept the original selection so a shift-drag could move the group; a
      // no-move release is the user's signal that they meant to deselect just this one.
      if (d.shiftKey && d.clickedId && d.wasSelected) {
        storeRef.current.removeFromSelection(d.clickedId)
      }
      // Click without drag on a shape in a multi-selection → narrow to just that shape.
      // Standard Figma/Sketch/tldraw pattern: pointer-down keeps the group for potential
      // drag, but a no-move click means "I want only this shape".
      else if (count > 1 && d.clickedId && !d.shiftKey) {
        storeRef.current.setSelection([d.clickedId])
      }
      // Click an already-selected mind-node (no drag) → edit at the click.
      // Same file-rename deadzone as frames: a still click is caret; a move is
      // drag / reparent. Double-click word-select is the pointerdown path above.
      else if (d.wasSelected && d.clickedId && !d.shiftKey && count === 1) {
        editMindNodeAtClick()
      }
    }
    function editMindNodeAtClick() {
      const clicked = storeRef.current.shapes[d.clickedId]
      if (clicked?.type === 'mindnode' && !clicked.locked && storeRef.current.editingId !== d.clickedId) {
        storeRef.current.beginEditingFromPointer(d.clickedId, {
          clientX: e.clientX,
          clientY: e.clientY,
          isDoubleClick: false,
        })
      }
    }
    function dropOnMindNode() {
      if (!(d.type === 'move' && d.moved && d.mindDropTargetId && d.shapeIds.length === 1)) return
      const draggedId = d.shapeIds[0]
      const dragged = storeRef.current.shapes[draggedId]
      if (isMindNode(dragged)) {
        mindDropDone = performReparentDrop({
          nodeId: draggedId,
          targetId: d.mindDropTargetId,
          origPositions: d.origPositions,
        })
      } else if (dragged) {
        mindDropDone = performPromoteDrop({
          shapeId: draggedId,
          targetId: d.mindDropTargetId,
          origPositions: d.origPositions,
        })
      }
    }
    function startClickComment() {
      if (!(d.commentClick && !d.moved && commentClickStill(d, e))) return
      const { x, y } = screenToPage(d.commentClick.clientX, d.commentClick.clientY)
      const shape = d.commentClick.shapeId ? storeRef.current.shapes[d.commentClick.shapeId] : null
      useCommentPins.getState().startComment({ x, y, shape, pageId: storeRef.current.currentPageId || null })
    }
    function finishDuplicate() {
      if (!(d.type === 'duplicate-move' && d.moved)) return
      // Clones are already in the store at their final positions (moved live).
      // A copy dropped inside a frame joins it, before the snapshot that redo puts back.
      const joins = parentsAfterDrop(storeRef.current, d.cloneTopIds ?? d.cloneIds)
      if (joins.length) storeRef.current.updateShapes(joins)
      // Push a single undo entry without re-executing (shapes are already placed).
      const finalShapes = d.cloneIds
        .map(id => ({ ...storeRef.current.shapes[id] }))
        .filter(Boolean)
      const cloneIds = d.cloneIds.slice()
      history.push({
        label: 'Duplicate shapes',
        apply() {
          // Exactly as they were: addShape would pick a frame anew for an arrow that has none.
          storeRef.current.restoreShapes(finalShapes)
          storeRef.current.setSelection(finalShapes.map(s => s.id))
        },
        revert() {
          for (const id of cloneIds) storeRef.current.deleteShape(id)
        },
      })
    }
    function finishDraw() {
      if (d.type !== 'draw') return
      setDrawingStroke(false)
      commitDrawStroke(d, storeRef.current, { endEvent: e, allowTapDot: true })
    }
    function finishPlaceShape() {
      if (!(d.type === 'place-shape' && d.moved)) return
      placeShape(d.tool, { x: d.startX, y: d.startY }, {
        x1: d.startX, y1: d.startY, x2: d.lastX, y2: d.lastY,
      })
      suppressCanvasClickRef.current = true
    }
    function finishArrowDraw() {
      if (!(d.type === 'arrow-draw')) return
      commitConnectorDraw({
        dragState: d,
        clientX: e.clientX,
        clientY: e.clientY,
        storeRef,
        hitTestConnectSnap: connectSnapFor(e),
        screenToPage,
        setArrowPreview: (v) => setArrowPreview.current?.(v),
        setConnectorSnap: (v) => setConnectorSnap.current?.(v),
      })
    }
    function finishLineDraw() {
      if (!(d.type === 'line-draw')) return
      commitLineDraw({
        dragState: d,
        clientX: e.clientX,
        clientY: e.clientY,
        shiftKey: e.shiftKey,
        storeRef,
        screenToPage,
        setLinePreview: (v) => setLinePreview.current?.(v),
        setConnectorSnap: (v) => setConnectorSnap.current?.(v),
      })
    }
    function finishObjectErase() {
      if (!(d.type === 'erase' && d.mode === 'object' && d.deletedShapes.length)) return
      const snapshot = d.deletedShapes.slice()
      // One stroke can delete several times. Undone last first, the board is as before the stroke.
      let taken = d.taken
      const ids = snapshot.map(s => s.id)
      history.push({
        label: 'Erase shapes',
        apply() { taken = [storeRef.current.deleteWithContents(ids)] },
        revert() { for (const each of [...taken].reverse()) storeRef.current.restoreDeleted(each) },
      })
      if (snapshot.some(s => s.type === 'draw')) scheduleInkRegionSummary()
    }
    function finishPixelErase() {
      if (!(d.type === 'erase' && d.mode === 'pixel' && (d.pixelBefore.size > 0 || d.pixelAddedIds.length > 0))) return
      const before = [...d.pixelBefore.values()]
      const addedSnapshot = d.pixelAddedIds
        .map((id) => {
          const s = storeRef.current.shapes[id]
          return s ? { ...s, props: { ...s.props, points: s.props.points?.map((p) => ({ ...p })) } } : null
        })
        .filter(Boolean)
      const beforeIds = before.map((s) => s.id)
      const addedIds = d.pixelAddedIds.slice()
      history.push({
        label: 'Erase stroke',
        apply() {
          storeRef.current.deleteShapes(beforeIds)
          for (const id of addedIds) storeRef.current.deleteShape(id)
          for (const s of addedSnapshot) storeRef.current.addShape(s)
        },
        revert() {
          for (const id of addedIds) storeRef.current.deleteShape(id)
          for (const s of before) storeRef.current.addShape(s)
        },
      })
      scheduleInkRegionSummary()
    }
    function finishResize() {
      if (!(d.type === 'resize')) return
      // Resize was applied live on every pointermove — push a single undo command now.
      // Skip no-move handle clicks so text shapes aren't permanently height-locked.
      if (d.moved) {
        const shapeIds = d.shapeIds
        const origShapes = d.origShapes
        // Snapshot lock props before applying the lock so Cmd+Z restores
        // auto-grow. Notes do not unlock on type (unlike text), so leaving
        // fixedHeight set after undo would keep stealing control.
        const lockBefore = {}
        if (resizeAnchorAffectsHeight(d.resizeAnchor)) {
          for (const id of shapeIds) {
            const s = storeRef.current.shapes[id]
            if (s?.type !== 'text' && s?.type !== 'note') continue
            lockBefore[id] = {
              fixedHeight: s.props.fixedHeight,
              _userMinH: s.props._userMinH,
            }
          }
        }
        lockTextShapesForHeightResize(storeRef.current, shapeIds, d.resizeAnchor)
        const finalUpdates = shapeIds
          .map((id) => storeRef.current.shapes[id])
          .filter(Boolean)
          .map((s) => buildResizeFinalEntry(s, lockBefore[s.id]))
        const revertUpdates = Object.entries(origShapes)
          .map(([id, orig]) => buildResizeRevertEntry(id, orig, lockBefore[id]))
        if (finalUpdates.length) {
          history.push({
            label: 'Resize shapes',
            apply()  { storeRef.current.updateShapes(finalUpdates.map(cloneResizeUpdate)) },
            revert() { storeRef.current.updateShapes(revertUpdates.map(cloneResizeUpdate)) },
          })
        }
      }
    }
    function finishRotate() {
      if (!(d.type === 'rotate')) return
      // Rotation was applied live — push a single undo command now.
      const shape = storeRef.current.shapes[d.shapeId]
      if (shape && shape.rotation !== d.origRotation) {
        const finalRotation = shape.rotation
        const origRotation  = d.origRotation
        history.push({
          label: 'Rotate shape',
          apply()  { storeRef.current.updateShape(d.shapeId, { rotation: finalRotation }) },
          revert() { storeRef.current.updateShape(d.shapeId, { rotation: origRotation }) },
        })
      }
    }
    function finishBendDrag() {
      if (!(d.type === 'bend-drag')) return
      // Bend was applied live — push a single undo command now.
      const shape = storeRef.current.shapes[d.arrowId]
      if (shape) {
        const finalBend = shape.props.bend ?? 0
        const origBend  = d.origBend
        if (Math.abs(finalBend - origBend) > 0.001) {
          history.push({
            label: 'Bend arrow',
            apply()  { storeRef.current.updateShape(d.arrowId, { props: { ...storeRef.current.shapes[d.arrowId].props, bend: finalBend } }) },
            revert() { storeRef.current.updateShape(d.arrowId, { props: { ...storeRef.current.shapes[d.arrowId].props, bend: origBend  } }) },
          })
        }
      }
    }
    function finishEndpointDrag() {
      if (!(d.type === 'endpoint-drag')) return
      const shape = storeRef.current.shapes[d.arrowId]
      if (shape) {
        const final = { x: shape.x, y: shape.y, w: shape.w, h: shape.h, props: { ...shape.props } }
        const orig  = { x: d.origX,  y: d.origY,  w: d.origW,  h: d.origH,  props: { ...d.origProps } }
        if (arrowEndpointChanged(orig, final)) {
          history.push({
            label: 'Move arrow endpoint',
            apply()  { storeRef.current.updateShape(d.arrowId, { x: final.x, y: final.y, w: final.w, h: final.h, props: final.props }) },
            revert() { storeRef.current.updateShape(d.arrowId, { x: orig.x,  y: orig.y,  w: orig.w,  h: orig.h,  props: orig.props  }) },
          })
        }
      }
    }
    function finishLineEndpointDrag() {
      if (!(d.type === 'line-endpoint-drag')) return
      const shape = storeRef.current.shapes[d.lineId]
      if (shape) {
        const final = { x: shape.x, y: shape.y, w: shape.w, h: shape.h, props: { ...shape.props } }
        const orig = d.orig
        if (JSON.stringify(final.props.points) !== JSON.stringify(orig.props.points)) {
          history.push({
            label: 'Move line endpoint',
            apply() { storeRef.current.updateShape(d.lineId, final) },
            revert() { storeRef.current.updateShape(d.lineId, orig) },
          })
        }
      }
    }
    function finishImageFillPan() {
      if (!(d.type === 'image-fill-pan' && d.moved)) return
      const shape = storeRef.current.shapes[d.shapeId]
      if (shape?.type === 'image') {
        const fp = shape.props?.imagePanX ?? 0
        const fq = shape.props?.imagePanY ?? 0
        if (fp !== d.origPanX || fq !== d.origPanY) {
          const finalPx = fp
          const finalPy = fq
          const ox = d.origPanX
          const oy = d.origPanY
          history.push({
            label: 'Reposition image',
            apply() {
              const cur = storeRef.current.shapes[d.shapeId]
              if (!cur) return
              storeRef.current.updateShape(d.shapeId, {
                props: { ...cur.props, imagePanX: finalPx, imagePanY: finalPy },
              })
            },
            revert() {
              const cur = storeRef.current.shapes[d.shapeId]
              if (!cur) return
              storeRef.current.updateShape(d.shapeId, {
                props: { ...cur.props, imagePanX: ox, imagePanY: oy },
              })
            },
          })
        }
      }
    }
    function finishImageFillScale() {
      if (!(d.type === 'image-fill-scale')) return
      const shape = storeRef.current.shapes[d.shapeId]
      if (shape?.type === 'image') {
        if (d.useWorld) scaleImageInWorld(shape)
        else scaleImageFill(shape)
      }
    }
    function scaleImageInWorld(shape) {
      const p = shape.props
      const w = p?.imageWorldW ?? 0
      const h = p?.imageWorldH ?? 0
      if (w !== d.origWorldW || h !== d.origWorldH) {
        const fw = w
        const fh = h
        const fcx = p.imageWorldCX
        const fcy = p.imageWorldCY
        const ow = d.origWorldW
        const oh = d.origWorldH
        const ocx = d.origWorldCX
        const ocy = d.origWorldCY
        history.push({
          label: 'Scale image in frame',
          apply() {
            const cur = storeRef.current.shapes[d.shapeId]
            if (!cur) return
            storeRef.current.updateShape(d.shapeId, {
              props: {
                ...cur.props,
                imageWorldW: fw,
                imageWorldH: fh,
                imageWorldCX: fcx,
                imageWorldCY: fcy,
              },
            })
          },
          revert() {
            const cur = storeRef.current.shapes[d.shapeId]
            if (!cur) return
            storeRef.current.updateShape(d.shapeId, {
              props: {
                ...cur.props,
                imageWorldW: ow,
                imageWorldH: oh,
                imageWorldCX: ocx,
                imageWorldCY: ocy,
              },
            })
          },
        })
      }
    }
    function scaleImageFill(shape) {
      const fs = shape.props?.imageFillScale ?? 1
      const fpx = shape.props?.imagePanX ?? 0
      const fpy = shape.props?.imagePanY ?? 0
      if (fs !== d.origScale || fpx !== d.origPanX || fpy !== d.origPanY) {
        const finalS = fs
        const finalPx = fpx
        const finalPy = fpy
        const os = d.origScale
        const ox = d.origPanX
        const oy = d.origPanY
        history.push({
          label: 'Scale image in frame',
          apply() {
            const cur = storeRef.current.shapes[d.shapeId]
            if (!cur) return
            storeRef.current.updateShape(d.shapeId, {
              props: {
                ...cur.props,
                imageFillScale: finalS,
                imagePanX: finalPx,
                imagePanY: finalPy,
              },
            })
          },
          revert() {
            const cur = storeRef.current.shapes[d.shapeId]
            if (!cur) return
            storeRef.current.updateShape(d.shapeId, {
              props: {
                ...cur.props,
                imageFillScale: os,
                imagePanX: ox,
                imagePanY: oy,
              },
            })
          },
        })
      }
    }
  }, [hitTest, onCursorChange, stopEdgePanLoop, placeShape, screenToPage])

  // ── Scroll / Wheel ────────────────────────────────────────────────────────
  // Zoom when:
  //   e.ctrlKey  — pinch-to-zoom (browser sets ctrl for trackpad pinch); Ctrl+wheel (Windows/Linux)
  //   e.metaKey  — ⌘+wheel (macOS), matches Tldraw / many canvas apps
  // Otherwise → two-finger pan (deltaX + deltaY are scroll offsets in px)

  const onWheel = useCallback((e) => {
    e.preventDefault()
    const rect = viewportRef.current?.getBoundingClientRect()
    if (!rect) return

    if (e.ctrlKey || e.metaKey) {
      const sx = e.clientX - rect.left
      const sy = e.clientY - rect.top
      storeRef.current.zoomCamera(e.deltaY, e.deltaMode, { x: sx, y: sy }, rect.width, rect.height)
    } else {
      // Two-finger pan — translate camera by scroll delta
      const { camera } = storeRef.current
      const dx = -e.deltaX / camera.z
      const dy = -e.deltaY / camera.z
      storeRef.current.panCamera(dx, dy)
      const d = drag.current
      if (d?.type === 'marquee') {
        const currentPagePoint = screenToPage(d.lastX, d.lastY)
        d.lastPageX = currentPagePoint.x
        d.lastPageY = currentPagePoint.y
        updateMarqueeSelection(d, currentPagePoint)
      }
    }
  }, [viewportRef, screenToPage, updateMarqueeSelection])

  // ── Resize handle (called from SelectionLayer) ────────────────────────────

  const startGroupResize = useCallback((anchor, e) => {
    const groupDrag = groupResizeDrag(useCanvasStore.getState(), anchor, e)
    if (!groupDrag) return false
    drag.current = groupDrag
    setIsDragging.current?.(true)
    viewportRef.current?.setPointerCapture(e.pointerId)
    return true
  }, [viewportRef])

  const onResizeStart = useCallback((anchor, e) => {
    e.stopPropagation()
    const { selectedIds, shapes } = storeRef.current
    const ids = [...selectedIds]
    const allSelected = ids.map(id => shapes[id]).filter(Boolean)
    const unlockedShapes = allSelected.filter(s => !s.locked)
    if (!unlockedShapes.length) return
    // A group scales as one proportional unit (children, not font sizes).
    if (startGroupResize(anchor, e)) return

    const bbox = unionBbox(allSelected)
    // Framing mode: resize the outer box freely (crop frame), not aspect-locked like normal images.
    const defaultProportional = !isFramingImage(unlockedShapes, storeRef.current.imageFramingShapeId)
      && selectionDefaultsToProportional(unlockedShapes)
    drag.current = {
      type: 'resize',
      shapeIds: unlockedShapes.map(s => s.id),
      resizeAnchor: anchor,
      rotation: allSelected.length === 1 ? (allSelected[0].rotation ?? 0) : 0,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      origBbox: { ...bbox },
      origShapes: Object.fromEntries(
        unlockedShapes.map(s => [s.id, {
          x: s.x,
          y: s.y,
          w: s.w,
          h: s.h,
          ...snapshotShapeProps(s),
        }])
      ),
      defaultProportional,
      moved: false,
    }
    // Hide selection chrome / pause text auto-height during the gesture without
    // permanently locking height until the pointer actually moves.
    setIsDragging.current?.(true)
    viewportRef.current?.setPointerCapture(e.pointerId)
  }, [startGroupResize, viewportRef])

  /** Inner-corner handles: zoom image inside its frame (single image only). */
  const onImageFillScaleStart = useCallback((shapeId, e) => {
    e.stopPropagation()
    const s = storeRef.current.shapes[shapeId]
    if (!s || s.type !== 'image' || s.locked) return
    if (storeRef.current.imageFramingShapeId !== shapeId) return
    const cx = s.x + s.w / 2
    const cy = s.y + s.h / 2
    const p = screenToPage(e.clientX, e.clientY)
    const startDist = Math.max(
      12 / storeRef.current.camera.z,
      Math.hypot(p.x - cx, p.y - cy)
    )
    drag.current = imageFillScaleDrag(s, shapeId, startDist)
    viewportRef.current?.setPointerCapture(e.pointerId)
    setIsDragging.current?.(true)
    onCursorChange?.('nwse-resize')
  }, [viewportRef, screenToPage, onCursorChange])

  // ── Bend handle (called from ArrowShape) ─────────────────────────────────

  const onBendStart = useCallback((arrowId, e, { x1, y1, x2, y2, bend }) => {
    const shape = storeRef.current.shapes[arrowId]
    if (!shape || shape.locked) return
    drag.current = {
      type: 'bend-drag',
      arrowId,
      x1, y1, x2, y2,
      origBend: bend ?? 0,
    }
    viewportRef.current?.setPointerCapture(e.pointerId)
  }, [viewportRef])

  // ── Endpoint handles (called from ArrowShape) ─────────────────────────────

  const onEndpointStart = useCallback((arrowId, e, { endpoint, x1, y1, x2, y2 }) => {
    const shape = storeRef.current.shapes[arrowId]
    if (!shape || shape.locked) return
    setIsDragging.current?.(true)
    drag.current = {
      type: 'endpoint-drag',
      arrowId,
      endpoint,                                        // 'start' or 'end'
      anchorX: endpoint === 'start' ? x2 : x1,        // the OTHER endpoint stays fixed
      anchorY: endpoint === 'start' ? y2 : y1,
      origX: shape.x, origY: shape.y, origW: shape.w, origH: shape.h,
      origProps: { ...shape.props },
    }
    viewportRef.current?.setPointerCapture(e.pointerId)
  }, [viewportRef])

  // ── Rotation handle (called from SelectionLayer) ───────────────────────────

  const onRotateStart = useCallback((e, shape) => {
    if (!shape || shape.locked) return
    if (shape.type === 'image' && hasImageWorldAnchor(shape.props)) {
      const lp = legacyPropsFromImageWorld(shape)
      if (lp) storeRef.current.updateShape(shape.id, { props: lp })
    }
    const s = storeRef.current.shapes[shape.id] || shape
    const cx = s.x + s.w / 2
    const cy = s.y + s.h / 2
    // Window-relative screen center so atan2 matches e.clientX/Y (viewport-inset safe).
    const { camera } = storeRef.current
    const rect = viewportRef.current?.getBoundingClientRect()
    const screenCX = rect
      ? rect.left + (cx + camera.x) * camera.z
      : (cx + camera.x) * camera.z
    const screenCY = rect
      ? rect.top + (cy + camera.y) * camera.z
      : (cy + camera.y) * camera.z
    drag.current = {
      type: 'rotate',
      shapeId: s.id,
      centerX: cx,
      centerY: cy,
      screenCX,
      screenCY,
      startAngle: Math.atan2(e.clientY - screenCY, e.clientX - screenCX),
      origRotation: s.rotation ?? 0,
      lastX: e.clientX,
      lastY: e.clientY,
    }
    viewportRef.current?.setPointerCapture(e.pointerId)
  }, [viewportRef])

  // ── Shape placement (called for create tools) ─────────────────────────────

  const onCanvasClick = useCallback((e) => {
    if (suppressCanvasClickRef.current) {
      suppressCanvasClickRef.current = false
      return
    }
    if (drag.current?.moved) return
    const { currentTool } = storeRef.current
    if (currentTool === 'select' || currentTool === 'hand' || currentTool === 'comment') return

    const { x, y } = screenToPage(e.clientX, e.clientY)
    placeShape(currentTool, { x, y })
  }, [screenToPage, placeShape])

  /** Viewport dblclick — pointer capture on first click retargets dblclick here, not on shapes. */
  const onDoubleClick = useCallback((e) => {
    const store = storeRef.current
    if (store.readonly) return
    if (store.currentTool !== 'select') return

    if (isOwnedByControl(e.target)) return

    drag.current = { type: 'none' }

    const hit = hitTest(e.clientX, e.clientY)
    // A6-301: empty canvas double-click/tap → next meaningful zoom stop toward the point
    // (25% → 100% → 200%; no-op at/above 200%). Edit always wins on shape hit.
    if (!hit) {
      zoomOnEmptyDoubleClick()
      return
    }
    // Double-click on a group member drills one level into the group.
    if (drillIntoGroup(useCanvasStore.getState(), hit)) {
      e.preventDefault()
      lastHitId.current = null
      lastHitTime.current = 0
      return
    }
    if (hit.locked) return

    if (hit.type === 'image') {
      toggleImageFraming(hit)
      return
    }

    // Computed diagram: double-click opens its source panel (editingId), like
    // double-click-to-edit on other shapes.
    if (hit.type === 'primitive' || hit.type === 'frame' || hit.type === 'computed') {
      e.preventDefault()
      store.setSelection([hit.id])
      store.setEditingId(hit.id)
      lastHitId.current = null
      lastHitTime.current = 0
      return
    }

    if (POINTER_TEXT_EDITABLE.has(hit.type) && !isLinkPress(e)) {
      // Already editing this shape: ProseMirror owns word-select. Do not
      // preventDefault or reset editingIntent (that cancelled the range).
      if (store.editingId === hit.id) return
      e.preventDefault()
      store.setSelection([hit.id])
      store.beginEditingFromPointer(hit.id, {
        clientX: e.clientX,
        clientY: e.clientY,
        isDoubleClick: true,
      })
      lastHitId.current = null
      lastHitTime.current = 0
    }

    function zoomOnEmptyDoubleClick() {
      // A6-330 / A6-369: ignore empty dblclick that is just exit-edit or deselect + second click.
      if (Date.now() - lastExitEditEmptyAt.current < DOUBLE_CLICK_MS) {
        return
      }
      const rect = viewportRef.current?.getBoundingClientRect()
      if (!rect?.width || !rect?.height) return
      e.preventDefault()
      store.animatedZoomToNextDoubleTapStop(
        e.clientX - rect.left,
        e.clientY - rect.top,
        rect.width,
        rect.height,
      )
    }

    // Double-click on a photo enters framing mode (crop and pan), or leaves it.
    function toggleImageFraming(hit) {
      e.preventDefault()
      if (store.imageFramingShapeId === hit.id) {
        store.setImageFramingShapeId(null)
      } else {
        const s = store.shapes[hit.id]
        if (s) store.updateShape(hit.id, { props: framingPropsForEnter(s) })
        store.setSelection([hit.id])
        store.setImageFramingShapeId(hit.id)
      }
      lastHitId.current = null
      lastHitTime.current = 0
    }
  }, [hitTest])

  const beginShapeMoveDrag = useCallback((shapeId, e) => {
    const { selectedIds, shapes } = storeRef.current
    const wasSelected = selectedIds.has(shapeId)
    const sel = e.shiftKey
      ? new Set([...selectedIds, shapeId])
      : wasSelected
        ? new Set(selectedIds)
        : new Set([shapeId])

    if (!wasSelected && !e.shiftKey) {
      storeRef.current.setSelection([...sel])
    } else if (e.shiftKey && !wasSelected) {
      storeRef.current.addToSelection(shapeId)
    }

    const movableIds = [...sel].filter((id) => shapes[id] && !shapes[id].locked)
    const origPositions = originalPositions(shapes, movableIds)

    drag.current = {
      type: 'move',
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      shapeIds: movableIds,
      selectedCount: sel.size,
      clickedId: shapeId,
      origPositions,
      moved: false,
      shiftKey: e.shiftKey,
      wasSelected,
      canDuplicate: movableIds.length > 0,
    }
    if (movableIds.length > 0) {
      setIsDragging.current?.(true)
      onCursorChange?.('move')
    }
    viewportRef.current?.setPointerCapture(e.pointerId)
  }, [viewportRef, onCursorChange])

  const onLineBodyStart = useCallback((lineId, e) => {
    e.stopPropagation()
    const shape = storeRef.current.shapes[lineId]
    if (!shape) return
    beginShapeMoveDrag(lineId, e)
  }, [beginShapeMoveDrag])

  const onLineEndpointStart = useCallback((lineId, e, { pointIndex }) => {
    const shape = storeRef.current.shapes[lineId]
    if (!shape || shape.locked) return
    drag.current = {
      type: 'line-endpoint-drag',
      lineId,
      pointIndex,
      orig: { x: shape.x, y: shape.y, w: shape.w, h: shape.h, props: { ...shape.props } },
    }
    viewportRef.current?.setPointerCapture(e.pointerId)
  }, [viewportRef])

  const finishInterruptedDraw = useCallback((e) => {
    const d = drag.current
    if (!d || d.type !== 'draw' || isForeignDrawPointer(d, e)) return
    stopEdgePanLoop()
    setDrawingStroke(false)
    commitDrawStroke(d, storeRef.current, { allowTapDot: false })
    setDrawStroke.current?.(null)
    onCursorChange?.('default')
    drag.current = null
  }, [onCursorChange, stopEdgePanLoop])

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: finishInterruptedDraw,
    onLostPointerCapture: finishInterruptedDraw,
    onResizeStart,
    onImageFillScaleStart,
    onRotateStart,
    onBendStart,
    onEndpointStart,
    onLineEndpointStart,
    onLineBodyStart,
    onCanvasClick,
    onDoubleClick,
    registerCallbacks,
    onWheel,
    hitTest,
  }
}
