/**
 * A6 Canvas Engine — Shape Layer
 *
 * Renders all shapes on the current page as absolute-positioned divs
 * inside the canvas transform container. Each shape is wrapped in
 * a .nce-shape div that handles selection highlight.
 *
 * All shapes — including frame children — render as FLAT siblings ordered by
 * their global zIndex. Frame children are NOT DOM-nested inside the frame:
 * nesting would trap a child inside the frame's stacking context, so a child
 * could never paint above a top-level shape that sits above the frame (e.g. a
 * circle dropped on a note that is in front of the frame). Instead, each frame
 * child is clipped to its frame's bounds via clip-path so it still reads as
 * "inside" the frame while keeping a true page-level z-order.
 *
 * Lines share that z-order: each line paints in its own SVG slot between the
 * shapes around it, so send-to-back / bring-to-front move it past notes.
 *
 * Groups (`type: 'group'`) have no body at all: no fill, border, label, clip or
 * hit area, so a press in the gap between members reaches the canvas. Their
 * members render as ordinary shapes; hovering one shows a light outline on
 * the group it would select.
 */
import { memo, useState, useCallback, useEffect, useRef, useMemo } from 'react'
import { NoteShape } from '../shapes/NoteShape'
import { TextShape } from '../shapes/TextShape'
import { ImageShape } from '../shapes/ImageShape'
import { PrimitiveShape } from '../shapes/PrimitiveShape'
import { FrameShape } from '../shapes/FrameShape'
import { DocumentShape } from '../shapes/DocumentShape'
import { PortalShape } from '../shapes/PortalShape'
import { MindNodeShape } from '../shapes/MindNodeShape'
import { ComputedShape } from '../shapes/ComputedShape'
import { LineShape } from '../shapes/LineShape'
import { DrawShape } from './DrawLayer'
import { useCanvasStore } from '../core/store'
import { isMindNode, isHidden } from '../mindmap/graph'
import { filterVisibleShapes } from '../utils/viewportCull'
import { isGroup } from '../core/groups'
import { resolveGroupHit } from '../utils/groupResize'
import { isDrawingStroke } from '../utils/drawStroke'

/** The shape a press on `hoveredId` would select (its outermost group, when grouped). */
function hoverTargetId(shapes, hoveredId, activeGroupId) {
  if (!hoveredId || !shapes[hoveredId]) return hoveredId
  return resolveGroupHit(shapes, hoveredId, activeGroupId).targetId
}

/** A member of a group the user has not drilled into: double-click drills in instead of editing. */
function isGroupedOutsideActive(shapeId) {
  const { shapes, activeGroupId } = useCanvasStore.getState()
  return hoverTargetId(shapes, shapeId, activeGroupId) !== shapeId
}

const clipFrameCache = new WeakMap()
const mindHiddenCache = new WeakMap()

function resolveClipFrame(shapesById, parentId, cache) {
  if (cache.has(parentId)) return cache.get(parentId)
  let parent = shapesById[parentId]
  if (!parent) {
    cache.set(parentId, null)
    return null
  }
  if (!isGroup(parent)) {
    const frame = parent.type === 'frame' ? parent : null
    cache.set(parentId, frame)
    return frame
  }
  const seen = new Set()
  while (isGroup(parent) && !seen.has(parent.id)) {
    seen.add(parent.id)
    parent = parent.parentId ? shapesById[parent.parentId] : null
  }
  const frame = parent?.type === 'frame' ? parent : null
  cache.set(parentId, frame)
  return frame
}

/**
 * The frame a shape is clipped to: its parent frame, looking through groups
 * (a group never clips, but a group inside a frame stays inside that frame).
 */
function clipFrameFor(shapesById, shape) {
  if (!shape.parentId) return null
  let cache = clipFrameCache.get(shapesById)
  if (!cache) {
    cache = new Map()
    clipFrameCache.set(shapesById, cache)
  }
  return resolveClipFrame(shapesById, shape.parentId, cache)
}

function getMindHiddenCache(shapesById) {
  let cache = mindHiddenCache.get(shapesById)
  if (!cache) {
    cache = new Map()
    mindHiddenCache.set(shapesById, cache)
  }
  return cache
}

function isMindNodeHidden(shapesById, shape) {
  const cache = getMindHiddenCache(shapesById)
  if (cache.has(shape.id)) return cache.get(shape.id)
  const parentId = shape.meta?.mindmap?.parentId
  let hidden
  if (parentId == null) {
    hidden = false
  } else {
    const parent = shapesById[parentId]
    if (!isMindNode(parent)) hidden = false
    else if (parent.meta.mindmap.collapsed) hidden = true
    else if (cache.has(parentId)) hidden = cache.get(parentId)
    else hidden = isHidden(shapesById, shape.id)
  }
  cache.set(shape.id, hidden)
  return hidden
}

/** Hover hint for a group: an outline only, never a body or hit target. */
const GroupHoverOutline = memo(function GroupHoverOutline({ shape, visible }) {
  if (!visible) return null
  return (
    <div
      className="nce-group-hover-outline"
      data-group-id={shape.id}
      style={{ left: shape.x, top: shape.y, width: shape.w, height: shape.h }}
      aria-hidden="true"
    />
  )
})

const SHAPE_COMPONENTS = {
  note: NoteShape,
  text: TextShape,
  image: ImageShape,
  primitive: PrimitiveShape,
  frame: FrameShape,
  document: DocumentShape,
  portal: PortalShape,
  mindnode: MindNodeShape,
  computed: ComputedShape,
  draw: DrawShape,
}

function FallbackShape({ shape }) {
  return (
    <div style={{
      width: '100%', height: '100%',
      background: '#f5f5f5',
      border: '1px dashed rgba(0,0,0,0.2)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontSize: 11, color: 'rgba(0,0,0,0.4)',
    }}>
      {shape.type}
    </div>
  )
}

// Shape types that support inline text editing
const EDITABLE_TYPES = new Set(['note', 'text', 'document', 'frame', 'primitive', 'mindnode'])
// Shape types that apply props.opacity internally
const SELF_OPACITY_TYPES = new Set(['primitive', 'draw'])

function shapeOpacity(shape) {
  if (SELF_OPACITY_TYPES.has(shape.type)) return undefined
  const op = shape.props?.opacity
  return typeof op === 'number' && op < 1 ? Math.max(0, op) : undefined
}

function frameClipPath(shape, clipFrame) {
  if (!clipFrame) return undefined
  const top = clipFrame.y - shape.y
  const left = clipFrame.x - shape.x
  const right = (shape.x + shape.w) - (clipFrame.x + clipFrame.w)
  const bottom = (shape.y + shape.h) - (clipFrame.y + clipFrame.h)
  return `inset(${top}px ${right}px ${bottom}px ${left}px)`
}

/**
 * Lightweight wrapper for committed pen/highlighter strokes.
 * Zero Zustand subscriptions, zero useState, zero useEffect hooks — keeps
 * hundreds of ink strokes cheap to mount and reconcile.
 */
const DrawShapeWrapper = memo(function DrawShapeWrapper({
  shape,
  selected,
  showHoverRing,
  onPointerDown,
  onShapeHoverEnter,
  onShapeHoverLeave,
  clipFrame = null,
}) {
  const handlePointerDown = useCallback((e) => {
    onPointerDown?.(e, shape)
  }, [onPointerDown, shape])
  const handlePointerEnter = useCallback(
    () => onShapeHoverEnter?.(shape.id),
    [onShapeHoverEnter, shape.id],
  )
  const handlePointerLeave = useCallback(
    (e) => onShapeHoverLeave?.(shape.id, e),
    [onShapeHoverLeave, shape.id],
  )

  return (
    <div
      className={[
        'nce-shape',
        selected ? 'nce-shape--selected' : '',
        showHoverRing ? 'nce-shape--hovered' : '',
        shape.locked ? 'nce-shape--locked' : '',
      ].filter(Boolean).join(' ')}
      style={{
        left: shape.x,
        top: shape.y,
        width: shape.w,
        height: shape.h,
        transform: shape.rotation ? `rotate(${shape.rotation}deg)` : undefined,
        zIndex: shape.zIndex,
        clipPath: frameClipPath(shape, clipFrame),
        mixBlendMode: shape.props?.tool === 'highlight' ? 'multiply' : undefined,
      }}
      data-id={shape.id}
      data-type="draw"
      onPointerDown={handlePointerDown}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
    >
      <div className="nce-shape-content" style={{ position: 'relative', width: '100%', height: '100%' }}>
        <DrawShape shape={shape} />
      </div>
    </div>
  )
})

const ShapeWrapper = memo(function ShapeWrapper({
  shape,
  selected,
  isEditingExternal,
  isCropping = false,
  onPointerDown,
  /** Lifted hover: pointer capture on the viewport skips pointerleave on shapes — sync on pointerup in parent. */
  showHoverRing,
  onShapeHoverEnter,
  onShapeHoverLeave,
  /** Parent frame shape, when this shape is a frame child — used to clip to frame bounds. */
  clipFrame = null,
}) {
  const [isEditing, setIsEditing] = useState(isEditingExternal ?? false)
  /** Store says we're editing before local state catches up (avoids one-frame lag losing editingIntent). */
  const effectiveIsEditing = isEditingExternal || isEditing

  const isEditable = EDITABLE_TYPES.has(shape.type)

  // Bidirectionally sync local isEditing with the store's editingId signal.
  // Previously only handled true→isEditing. Now also handles null→false so that
  // DocumentShape's click-outside calling setEditingId(null) actually clears
  // local state and stops stopPropagation from eating all subsequent clicks.
  useEffect(() => {
    if (isEditingExternal) {
      setIsEditing(true)
    } else {
      // Frames clear via deselect effect below; other types clear when store editingId clears.
      if (shape.type !== 'frame') setIsEditing(false)
    }
  }, [isEditingExternal, shape.type])

  // Clear editing when deselected — but defer one frame so onBlur fires first
  // (prevents the input from unmounting before it can commit its value)
  useEffect(() => {
    if (!selected && isEditing && (shape.type === 'frame' || shape.type === 'primitive')) {
      requestAnimationFrame(() => {
        setIsEditing(false)
        useCanvasStore.getState().setEditingId(null)
      })
    }
  }, [selected, isEditing, shape.type])

  // Enter key to start editing when selected — writes to store so it's symmetric
  useEffect(() => {
    if (!selected || !isEditable || effectiveIsEditing) return
    const onKey = (e) => {
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
        const el = document.activeElement
        if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' ||
            el.isContentEditable || el.closest?.('[contenteditable]'))) return
        e.preventDefault()
        useCanvasStore.getState().setEditingId(shape.id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected, isEditable, effectiveIsEditing, shape.id])

  const ShapeComponent = SHAPE_COMPONENTS[shape.type] ?? FallbackShape

  const handlePointerDown = useCallback((e) => {
    // Read live Zustand state to guard against the stale-closure race condition:
    // React may not have re-rendered yet after editingId was set, so effectiveIsEditing
    // could still be false even though the shape IS the editing shape.
    const liveEditing = effectiveIsEditing || useCanvasStore.getState().editingId === shape.id
    if (liveEditing) { e.stopPropagation(); return }
    onPointerDown?.(e, shape)
  }, [effectiveIsEditing, onPointerDown, shape])

  // Double-click enters edit mode for editable shapes.
  // Using the native dblclick event is more reliable than the timing-based
  // double-pointerdown detection in useInteraction, because inner elements
  // (e.g. TipTap's ProseMirror) may intercept pointerdown even when not editing.
  const handleDoubleClick = useCallback((e) => {
    if (!isEditable || effectiveIsEditing) return
    // Inside a group: let the viewport drill in (one level per double-click).
    if (isGroupedOutsideActive(shape.id)) return
    // Hyperlink: first click already opened it. Do not also enter edit / word-select.
    if (e.target?.closest?.('a[href]')) return
    e.stopPropagation()
    // Store pointer intent in Zustand (not window globals) so React Strict Mode
    // cannot consume coords on a discarded effect run before the editor mounts.
    useCanvasStore.getState().setSelection([shape.id])
    if (shape.type === 'frame' || shape.type === 'primitive') {
      useCanvasStore.getState().setEditingId(shape.id)
      return
    }
    useCanvasStore.getState().beginEditingFromPointer(shape.id, {
      clientX: e.clientX,
      clientY: e.clientY,
      isDoubleClick: true,
    })
  }, [isEditable, effectiveIsEditing, shape.id])

  // Bind the layer-wide hover callbacks to this shape's id (see ShapeLayer).
  const handlePointerEnter = useCallback(
    () => onShapeHoverEnter?.(shape.id),
    [onShapeHoverEnter, shape.id],
  )
  const handlePointerLeave = useCallback(
    (e) => onShapeHoverLeave?.(shape.id, e),
    [onShapeHoverLeave, shape.id],
  )

  const handleStartEdit = useCallback(() => setIsEditing(true), [])
  const handleStopEdit  = useCallback(() => {
    setIsEditing(false)
    // Only clear the store if THIS shape is still the editor. Tab-to-commit
    // then Tab-to-add-child sets editingId to the new node before the old
    // label editor's blur/unmount runs — a blanket null would steal it.
    const store = useCanvasStore.getState()
    if (store.editingId === shape.id) store.setEditingId(null)
  }, [shape.id])

  const transform = shape.rotation
    ? `rotate(${shape.rotation}deg)`
    : undefined

  // Clip a frame child to its frame's bounds. inset() values are in the child's
  // own (pre-zoom) coordinate space, which matches page units, so the parent
  // scale() on .nce-shape-layer applies uniformly.
  //
  // The insets are deliberately allowed to go negative: the clip region is the
  // frame rectangle, not the child's own box. Clamping them at zero collapsed
  // the region onto the child for any child sitting fully inside its frame,
  // which silently cut off everything a shape paints outside its own bounds —
  // most visibly a document's title, which sits just above the card.
  const clipPath = frameClipPath(shape, clipFrame)

  const contentCursor = effectiveIsEditing ? 'text' : undefined

  return (
    <div
      className={[
        'nce-shape',
        selected ? 'nce-shape--selected' : '',
        showHoverRing ? 'nce-shape--hovered' : '',
        shape.locked ? 'nce-shape--locked' : '',
        effectiveIsEditing ? 'nce-shape--editing' : '',
        shape.type === 'frame' ? 'nce-shape--frame' : '',
        isCropping ? 'nce-shape--cropping' : '',
      ].filter(Boolean).join(' ')}
      style={{
        left: shape.x,
        top: shape.y,
        width: shape.w,
        height: shape.h,
        transform,
        zIndex: isCropping ? (shape.zIndex ?? 0) + 10000 : shape.zIndex,
        clipPath,
        opacity: shapeOpacity(shape),
        mixBlendMode: (shape.type === 'draw' && shape.props?.tool === 'highlight') ? 'multiply' : undefined,
      }}
      data-id={shape.id}
      data-type={shape.type}
      onPointerDown={handlePointerDown}
      onDoubleClick={handleDoubleClick}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
    >
      <div className="nce-shape-content" style={{ position: 'relative', width: '100%', height: '100%', cursor: contentCursor }}>
        <ShapeComponent
          shape={shape}
          selected={selected}
          isEditing={effectiveIsEditing}
          onStartEdit={handleStartEdit}
          onStopEdit={handleStopEdit}
        />
      </div>
    </div>
  )
})

// React.memo skips the wrapper body, but building a fresh element for every
// visible shape still sends React a new set of props to compare. Reuse the
// resting element across placements, selection changes and editor transitions.
function createWrapperRenderer(onPointerDown, onShapeHoverEnter, onShapeHoverLeave) {
  const resting = new WeakMap()
  return (shape, clipFrame, selected, showHoverRing, isEditingExternal, isCropping) => {
    const idle = !selected && !showHoverRing && !isEditingExternal && !isCropping
    if (idle) {
      const previous = resting.get(shape)
      // A containing frame can move even when its child keeps its identity.
      if (previous && previous.props.clipFrame === clipFrame) return previous
    }
    const Wrapper = shape.type === 'draw' ? DrawShapeWrapper : ShapeWrapper
    const element = (
      <Wrapper
        key={shape.id}
        shape={shape}
        selected={selected}
        isEditingExternal={isEditingExternal}
        isCropping={isCropping}
        showHoverRing={showHoverRing}
        clipFrame={clipFrame}
        onPointerDown={onPointerDown}
        onShapeHoverEnter={onShapeHoverEnter}
        onShapeHoverLeave={onShapeHoverLeave}
      />
    )
    if (idle) resting.set(shape, element)
    return element
  }
}

/**
 * A line at its own zIndex among the shapes. The SVG is a 1px box at the page
 * origin with visible overflow, so the line keeps page coordinates under the
 * layer's scale/translate. The pick stroke lives in the same slot: a shape
 * stacked above the line covers its hit target as well as its ink.
 */
const LineSlot = memo(function LineSlot({ shape, selected, zoom, onBodyStart }) {
  return (
    <svg
      className="nce-line-slot"
      data-line-id={shape.id}
      style={{ zIndex: shape.zIndex, opacity: shapeOpacity(shape) }}
    >
      <LineShape shape={shape} selected={selected} />
      <LineShape shape={shape} selected={false} onBodyStart={onBodyStart} hitOnly zoom={zoom} />
    </svg>
  )
})

function layerTransform(cam) {
  return `scale(${cam.z}) translate(${cam.x}px, ${cam.y}px)`
}

function viewportForCamera(cam) {
  const vw = typeof window === 'undefined' ? 800 : window.innerWidth
  const vh = typeof window === 'undefined' ? 600 : window.innerHeight
  return { x: -cam.x, y: -cam.y, w: vw / cam.z, h: vh / cam.z }
}

function sameShapeIds(prevIds, nextShapes) {
  if (!prevIds || prevIds.length !== nextShapes.length) return false
  for (let i = 0; i < prevIds.length; i += 1) {
    if (prevIds[i] !== nextShapes[i].id) return false
  }
  return true
}

function shouldRerenderShapeLayer(st, cam) {
  if (!st) return false
  if (st.hasLines && cam.z !== st.zoom) return true
  const nextVisible = filterVisibleShapes(st.shapes, viewportForCamera(cam), { keepIds: st.keepIds })
  return !sameShapeIds(st.visibleIds, nextVisible)
}

function resolveShapesById(shapesMap, shapes) {
  if (shapesMap) return shapesMap
  const map = {}
  for (const s of shapes) map[s.id] = s
  return map
}

export const ShapeLayer = memo(function ShapeLayer({
  shapes,
  shapesMap,
  selectedIds,
  onShapePointerDown,
  onLineBodyStart,
}) {
  const [hoveredId, setHoveredId] = useState(null)
  const [, setRenderKey] = useState(0)
  // Camera transforms apply imperatively to layerRef via store subscription so
  // pan and zoom never trigger a full React re-render of ShapeLayer.
  const camera = useCanvasStore.getState().camera
  const { x: cx, y: cy, z: zoom } = camera
  const transform = layerTransform(camera)
  // No blue hover ring while inking. Other tool switches keep the layer at rest.
  const suppressShapeHover = useCanvasStore(s => s.currentTool === 'draw' || s.currentTool === 'highlight')
  const editingId = useCanvasStore(s => s.editingId)
  const imageFramingShapeId = useCanvasStore(s => s.imageFramingShapeId)
  const activeGroupId = useCanvasStore(s => s.activeGroupId ?? null)
  const layerRef = useRef(null)
  const cameraSyncRef = useRef(null)
  const prevEditingIdRef = useRef(editingId)
  const prevSelectedIdsRef = useRef(selectedIds)
  /** Latest pointer position — click-to-deselect often skips pointerleave; pointerdown must update this. */
  const lastPointerRef = useRef({ x: 0, y: 0 })

  useEffect(() => {
    const onCamera = (cam) => {
      if (layerRef.current) layerRef.current.style.transform = layerTransform(cam)
      if (shouldRerenderShapeLayer(cameraSyncRef.current, cam)) {
        setRenderKey((k) => k + 1)
      }
    }
    onCamera(useCanvasStore.getState().camera)
    return useCanvasStore.subscribe((s) => s.camera, onCamera)
  }, [])

  // Keep last position in sync (capture on pointerdown so it runs before selection clears).
  useEffect(() => {
    const track = (e) => {
      lastPointerRef.current = { x: e.clientX, y: e.clientY }
      if (isDrawingStroke()) return
      const targetEl = e.target instanceof Element ? e.target : null
      if (!targetEl?.closest?.('.nce-root')) return
      const hoveredShapeId = targetEl.closest('.nce-shape[data-id]')?.dataset?.id ?? null
      useCanvasStore.getState().updatePointerIntent({
        clientX: e.clientX,
        clientY: e.clientY,
        kind: e.type === 'pointerdown' ? 'down' : 'move',
        hoveredShapeId,
      })
    }
    window.addEventListener('pointermove', track, { passive: true })
    window.addEventListener('pointerdown', track, { passive: true, capture: true })
    return () => {
      window.removeEventListener('pointermove', track)
      window.removeEventListener('pointerdown', track, { capture: true })
    }
  }, [])

  // Text / TipTap: blur and click-outside exit editing without pointerleave on the shape
  // wrapper, so hoveredId stays set. Removing .nce-shape--editing then shows the ring again.
  useEffect(() => {
    const prev = prevEditingIdRef.current
    prevEditingIdRef.current = editingId
    if (prev != null && editingId === null) {
      setHoveredId(null)
    }
  }, [editingId])

  // Select-only (never edit): hover is hidden while selected; after canvas click deselect,
  // pointerleave often never runs so hoveredId is still the shape → ring "sticks". Re-sync
  // from the click position whenever something is removed from the selection.
  useEffect(() => {
    const prev = prevSelectedIdsRef.current
    const prevArr = [...prev]
    const lostSelection = prevArr.some((id) => !selectedIds.has(id))
    prevSelectedIdsRef.current = selectedIds
    if (!lostSelection) return
    requestAnimationFrame(() => {
      const { x, y } = lastPointerRef.current
      const el = document.elementFromPoint(x, y)
      const shapeEl = el?.closest?.('.nce-shape[data-id]')
      setHoveredId(shapeEl?.dataset?.id ?? null)
    })
  }, [selectedIds])

  // After any pointer ends, re-derive hover from what's under the cursor. Fixes "stuck"
  // hover when nce-root held pointer capture (move/resize/marquee) without pointerleave.
  // Skipped while ink tools are active — hover rings are suppressed there and
  // elementFromPoint() forces synchronous layout + SVG hit-testing after every stroke.
  useEffect(() => {
    const syncHoverFromPoint = (e) => {
      const tool = useCanvasStore.getState().currentTool
      if (tool === 'draw' || tool === 'highlight' || tool === 'eraser') return
      requestAnimationFrame(() => {
        const el = document.elementFromPoint(e.clientX, e.clientY)
        const shapeEl = el?.closest?.('.nce-shape[data-id]')
        setHoveredId(shapeEl?.dataset?.id ?? null)
      })
    }
    window.addEventListener('pointerup', syncHoverFromPoint)
    window.addEventListener('pointercancel', syncHoverFromPoint)
    return () => {
      window.removeEventListener('pointerup', syncHoverFromPoint)
      window.removeEventListener('pointercancel', syncHoverFromPoint)
    }
  }, [])

  // Flat render: every shape is a sibling ordered by zIndex (shapes prop is
  // pre-sorted ascending). Reuse shapesMap from CanvasRoot when provided so
  // drag frames skip rebuilding an O(N) lookup object; fall back when omitted.
  const shapesById = useMemo(
    () => resolveShapesById(shapesMap, shapes),
    [shapesMap, shapes],
  )

  const viewport = useMemo(
    () => viewportForCamera({ x: cx, y: cy, z: zoom }),
    [cx, cy, zoom],
  )
  const hasLines = useMemo(() => shapes.some(s => s.type === 'line'), [shapes])
  const captureKeepIds = useCanvasStore(s => s.captureKeepIds)
  const keepIds = useMemo(() => {
    const ids = new Set(selectedIds)
    if (editingId) ids.add(editingId)
    for (const id of captureKeepIds || []) ids.add(id)
    return ids
  }, [selectedIds, editingId, captureKeepIds])
  const visibleShapes = useMemo(
    () => filterVisibleShapes(shapes, viewport, { keepIds }),
    [shapes, viewport, keepIds],
  )
  cameraSyncRef.current = {
    shapes,
    keepIds,
    visibleIds: visibleShapes.map(s => s.id),
    zoom,
    hasLines,
  }
  if (typeof window !== 'undefined') {
    window.__a6VisibleShapeCount = visibleShapes.length
    window.__a6ShapeCount = shapes.length
  }

  // Hovering a group member hints the group a click would select.
  const hoverTarget = hoverTargetId(shapesById, hoveredId, activeGroupId)
  // Two callbacks for the whole layer, stable for its life (setHoveredId never
  // changes). Each ShapeWrapper binds its own id. Handing every wrapper a fresh
  // closure per render changed its props each time, which defeated memo() and
  // re-rendered every mounted shape on each pan step and each drag step.
  const handleShapeHoverEnter = useCallback((shapeId) => setHoveredId(shapeId), [])
  const handleShapeHoverLeave = useCallback((shapeId, e) => {
    const next = e.relatedTarget
    if (next instanceof Node && e.currentTarget.contains(next)) return
    setHoveredId((h) => (h === shapeId ? null : h))
  }, [])
  const renderWrapper = useMemo(
    () => createWrapperRenderer(onShapePointerDown, handleShapeHoverEnter, handleShapeHoverLeave),
    [onShapePointerDown, handleShapeHoverEnter, handleShapeHoverLeave],
  )
  const showsHoverRing = (shapeId) =>
    hoverTarget === shapeId && !selectedIds.has(shapeId) && !suppressShapeHover

  return (
    <div
      ref={layerRef}
      className="nce-shape-layer"
      style={{ transform }}
    >
      {visibleShapes.map(shape => {
        // Mind-map nodes under a collapsed ancestor are hidden (subtree collapse).
        if (isMindNode(shape) && isMindNodeHidden(shapesById, shape)) return null
        if (shape.type === 'line') {
          return (
            <LineSlot
              key={shape.id}
              shape={shape}
              selected={selectedIds.has(shape.id)}
              zoom={zoom}
              onBodyStart={onLineBodyStart}
            />
          )
        }
        const showHoverRing = showsHoverRing(shape.id)
        if (isGroup(shape)) {
          return <GroupHoverOutline key={shape.id} shape={shape} visible={showHoverRing} />
        }
        const clipFrame = clipFrameFor(shapesById, shape)
        return renderWrapper(
          shape, clipFrame, selectedIds.has(shape.id), showHoverRing,
          editingId === shape.id, imageFramingShapeId === shape.id,
        )
      })}
    </div>
  )
})
