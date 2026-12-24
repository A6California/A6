/**
 * A6 Canvas Engine — CanvasRoot
 *
 * The top-level canvas component. Orchestrates:
 *  - GridLayer (A1-L12 grid, dots, page silhouettes)
 *  - MindEdgeLayer & ShapeLayer (imperative CSS camera transforms)
 *  - ArrowLayer (SVG arrows, above frames so connectors stay visible inside them)
 *  - LineLayer (line style toolbar; lines paint in ShapeLayer by zIndex)
 *  - SelectionLayer (marquee + resize handles, screen-space)
 *  - Keyboard shortcuts (canvasKeymap) & clipboard (canvasClipboard)
 *  - Persistence & vault sync (persistenceController)
 *  - Pointer/scroll interaction via useInteraction
 *
 * Props:
 *  - persistenceKey: string   IndexedDB key for this canvas
 *  - gridVisible: boolean     Default grid when no local preference (localStorage a6:native-grid-mode)
 *  - readonly: boolean        Prevent edits
 *  - onEditorReady: fn        Called with the adapter object on mount
 *  - onReadyChange: fn        Called with false while restoring, then true
 *  - onShapesChange: fn       Called when shapes change (for sync)
 */
import { useRef, useEffect, useState, useCallback, useMemo, memo, Fragment } from 'react'
import { createPortal } from 'react-dom'
import { Notice, NOTICE_BANNER_SLOT_ID } from '../../contexts/ToastContext.jsx'
import { useCanvasStore } from '../core/store'
import { useCanvasPersistence } from '../core/persistenceController'
import { resolveCanvasIcon } from '../icons/canvasIconSet'
import { GridLayer } from './GridLayer'
import { DotGridLayer } from './DotGridLayer'
import { PageSurfaceLayer } from './PageSurfaceLayer'
import { readCachedGridMode } from '../utils/nativeGridMode'
import { useBoardBackground } from '../core/boardView'
import { CANVAS_FRAME_MOVED_EVENT, cameraForFrameShift } from '../../lib/canvas-frame.js'
import { ShapeLayer } from './ShapeLayer'
import { ArrowLayer } from './ArrowLayer'
import { MindEdgeLayer } from './MindEdgeLayer'
import { MindDropPreviewLayer } from './MindDropPreviewLayer'
import { arrowRouteAvoid, buildConnectorRoute, resolveArrowEndpoints } from '../utils/connectorGeometry'
import { hitConnectorStroke } from '../utils/connectorHit'
import { ConnectorPreviewLayer } from './ConnectorPreviewLayer'
import { ConnectorHandlesLayer } from './ConnectorHandlesLayer'
import { LineLayer } from './LineLayer'
import { LockToolbar } from './LockToolbar'
import { ClusterHullLayer } from './ClusterHullLayer'
import { SelectionLayer } from './SelectionLayer'
import { CommentPinsLayer } from '../comments/CommentPinsLayer.jsx'
import { resolveCanvasCursor } from './canvasCursor.js'
import { DrawLayer } from './DrawLayer'
import { useInteraction } from '../tools/useInteraction'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter'
import { isGroup } from '../core/groups'
import { useCanvasKeyboard, useGroupShortcuts } from './canvasKeymap'
import { derivePageShapes, deriveSelectedShapes } from '../utils/pageShapesIndex'
import '../canvas-engine.css'
import '../canvas-chrome.css'

function placementPreviewKind(tool) {
  if (!tool) return 'box'
  if (tool.startsWith('primitive-')) return tool.replace('primitive-', '')
  return tool
}

function PlacementPreviewSvg({ kind, w, h }) {
  if (kind === 'line') {
    return (
      <svg className="nce-placement-preview__svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        <line x1="2" y1={h / 2} x2={Math.max(2, w - 2)} y2={h / 2} />
      </svg>
    )
  }
  if (kind === 'triangle') {
    return (
      <svg className="nce-placement-preview__svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        <polygon points={`${w / 2},1 ${w - 1},${h - 1} 1,${h - 1}`} />
      </svg>
    )
  }
  if (kind === 'diamond') {
    return (
      <svg className="nce-placement-preview__svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        <polygon points={`${w / 2},1 ${w - 1},${h / 2} ${w / 2},${h - 1} 1,${h / 2}`} />
      </svg>
    )
  }
  if (kind === 'ellipse' || kind === 'circle') {
    return (
      <svg className="nce-placement-preview__svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        <ellipse cx={w / 2} cy={h / 2} rx={Math.max(1, w / 2 - 1)} ry={Math.max(1, h / 2 - 1)} />
      </svg>
    )
  }
  if (kind === 'hexagon') {
    const cx = w / 2
    const cy = h / 2
    const rx = Math.max(1, w / 2 - 1)
    const ry = Math.max(1, h / 2 - 1)
    const pts = Array.from({ length: 6 }).map((_, i) => {
      const a = (Math.PI / 3) * i - Math.PI / 6
      return `${(cx + rx * Math.cos(a)).toFixed(2)},${(cy + ry * Math.sin(a)).toFixed(2)}`
    }).join(' ')
    return (
      <svg className="nce-placement-preview__svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        <polygon points={pts} />
      </svg>
    )
  }
  if (kind === 'pill') {
    const r = Math.min(w, h) / 2
    return (
      <svg className="nce-placement-preview__svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        <rect x="1" y="1" width={Math.max(1, w - 2)} height={Math.max(1, h - 2)} rx={r} ry={r} />
      </svg>
    )
  }
  return null
}

function PlacementPreviewStar({ w, h }) {
  const cx = w / 2
  const cy = h / 2
  const outerR = Math.max(1, Math.min(w, h) / 2 - 1)
  const innerR = outerR * 0.4
  const step = Math.PI / 5
  const pts = Array.from({ length: 10 }).map((_, i) => {
    const angle = i * step - Math.PI / 2
    const r = i % 2 === 0 ? outerR : innerR
    return `${(cx + r * Math.cos(angle)).toFixed(2)},${(cy + r * Math.sin(angle)).toFixed(2)}`
  }).join(' ')
  return (
    <svg className="nce-placement-preview__svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <polygon points={pts} />
    </svg>
  )
}

function PlacementPreviewShape({ preview }) {
  const kind = placementPreviewKind(preview.tool)
  const w = Math.max(1, preview.w)
  const h = Math.max(1, preview.h)

  if (kind === 'icon') {
    const iconId = useCanvasStore.getState().getToolStyle?.('primitive')?.icon
    const Icon = resolveCanvasIcon(iconId).Icon
    const size = Math.max(12, Math.min(w, h) * 0.78)
    return (
      <div className="nce-placement-preview__icon">
        <Icon size={size} strokeWidth={2} />
      </div>
    )
  }
  if (kind === 'star') return <PlacementPreviewStar w={w} h={h} />
  return <PlacementPreviewSvg kind={kind} w={w} h={h} />
}

const PlacementPreviewLayer = memo(function PlacementPreviewLayer({ preview }) {
  const camera = useCanvasStore(s => s.camera)
  return (
    <div
      className="nce-placement-preview-layer"
      style={{ transform: `scale(${camera.z}) translate(${camera.x}px, ${camera.y}px)` }}
    >
      <div
        className={`nce-placement-preview nce-placement-preview--${placementPreviewKind(preview.tool)}`}
        data-tool={preview.tool}
        style={{
          left: preview.x,
          top: preview.y,
          width: preview.w,
          height: preview.h,
        }}
      >
        <PlacementPreviewShape preview={preview} />
      </div>
    </div>
  )
})

/** Screen-space box of the group the user drilled into, or null. */
function activeGroupScreenBox(group, camera) {
  if (!group || !(group.w > 0) || !(group.h > 0)) return null
  const PAD = 4
  return {
    left: (group.x + camera.x) * camera.z - PAD,
    top: (group.y + camera.y) * camera.z - PAD,
    width: group.w * camera.z + PAD * 2,
    height: group.h * camera.z + PAD * 2,
  }
}

function ActiveGroupOutlineBox({ group, camera: cameraProp }) {
  const storeCamera = useCanvasStore((s) => (cameraProp ? null : s.camera))
  const camera = cameraProp ?? storeCamera
  const box = activeGroupScreenBox(group, camera)
  if (!box) return null
  return <div className="nce-active-group-outline" data-active-group-id={group.id} style={box} aria-hidden="true" />
}

/** Subtle dashed outline around the group being edited inside (Figma / Keynote). */
function ActiveGroupOutline({ camera }) {
  const group = useCanvasStore((st) => (st.activeGroupId ? st.shapes[st.activeGroupId] : null))
  if (!isGroup(group)) return null
  return <ActiveGroupOutlineBox group={group} camera={camera} />
}

/** Which cursor family the current tool and held keys put the canvas in. */
function toolCursorModes(currentTool, spacePanHeld) {
  return {
    drawToolsActive: currentTool === 'draw' || currentTool === 'highlight' || currentTool === 'eraser',
    handToolActive: currentTool === 'hand' || spacePanHeld,
    // Comment tool: bubble cursor must win over shape and selection cursors.
    commentAim: !spacePanHeld && currentTool === 'comment',
  }
}

/** The grid behind the board for the current grid mode (Shift+G cycles it); null for none. */
function gridLayerFor(gridMode, camera, vw, vh) {
  if (gridMode === 'cells') {
    return <GridLayer key="cells" camera={camera} viewportW={vw} viewportH={vh} visible />
  }
  if (gridMode === 'dots') {
    return <DotGridLayer key="dots" camera={camera} viewportW={vw} viewportH={vh} />
  }
  if (gridMode === 'page' || gridMode === 'pages') {
    return <PageSurfaceLayer key={gridMode} camera={camera} viewportW={vw} viewportH={vh} layout={gridMode} />
  }
  return null
}

const CanvasGridLayerActive = memo(function CanvasGridLayerActive({ gridMode, vw, vh }) {
  const camera = useCanvasStore(s => s.camera)
  return gridLayerFor(gridMode, camera, vw, vh)
})

const CanvasGridLayer = memo(function CanvasGridLayer({ gridMode, vw, vh }) {
  if (gridMode !== 'cells' && gridMode !== 'dots' && gridMode !== 'page' && gridMode !== 'pages') {
    return null
  }
  return <CanvasGridLayerActive gridMode={gridMode} vw={vw} vh={vh} />
})

function canvasRootClassName({ drawToolsActive, handToolActive, commentAim, groupSelected }) {
  return [
    'nce-root',
    drawToolsActive && 'nce-root--draw-tools',
    handToolActive && 'nce-root--hand-tool',
    commentAim && 'nce-root--comment-aim',
    groupSelected && 'nce-root--group-selected',
  ].filter(Boolean).join(' ')
}

function ArrowLabelEditor({ editingArrow, setEditingArrow, gs }) {
  const commitLabel = (value) => {
    const shape = gs().shapes[editingArrow.id]
    if (shape) {
      gs().updateShape(editingArrow.id, {
        props: { ...shape.props, label: value.trim() },
      })
    }
    setEditingArrow(null)
  }

  return (
    <div
      style={{
        position: 'absolute',
        left: editingArrow.screenX,
        top: editingArrow.screenY,
        transform: 'translate(-50%, -50%)',
        zIndex: 2000,
      }}
      onPointerDown={e => e.stopPropagation()}
    >
      <input
        autoFocus
        className="nce-arrow-label-input"
        defaultValue={editingArrow.label}
        placeholder="label…"
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === 'Escape') {
            e.preventDefault()
            if (e.key === 'Enter') commitLabel(e.target.value)
            else setEditingArrow(null)
          }
          e.stopPropagation()
        }}
        onBlur={e => commitLabel(e.target.value)}
      />
    </div>
  )
}

export function CanvasRoot({
  persistenceKey,
  tldrawCanvasId,
  cloudCanvasId,
  userId,
  gridVisible = true,
  readonly = false,
  onEditorReady,
  onReadyChange,
  onShapesChange,
  isDemo = false,
  dailyLeafDate,
}) {
  const viewportRef = useRef(null)
  const dailyLeafDateRef = useRef(dailyLeafDate)
  dailyLeafDateRef.current = dailyLeafDate
  const drawLayerRef = useRef(null)        // Imperative ref for zero-latency draw updates
  const onEditorReadyRef = useRef(onEditorReady)
  onEditorReadyRef.current = onEditorReady
  const onReadyChangeRef = useRef(onReadyChange)
  useEffect(() => {
    onReadyChangeRef.current = onReadyChange
  }, [onReadyChange])
  const [dimensions, setDimensions] = useState({ w: 800, h: 600 })
  const [marquee, setMarquee] = useState(null)
  const [cursor, setCursor] = useState('default')
  const [snapGuides, setSnapGuides] = useState([])
  const isDragging = useCanvasStore(s => s.isDragging)
  const [arrowPreview, setArrowPreview] = useState(null)
  const [linePreview, setLinePreview] = useState(null)
  const [connectorSnap, setConnectorSnap] = useState(null)
  const [placementPreview, setPlacementPreview] = useState(null) // live ghost for click-drag placement
  const [mindDropPreview, setMindDropPreview] = useState(null) // { parentId, childId } drag-to-reparent chrome
  const [editingArrow, setEditingArrow] = useState(null)    // { id, midX, midY, label }
  const [spacePanHeld, setSpacePanHeld] = useState(false)
  const [noticeSlot, setNoticeSlot] = useState(null)

  const gridScope = useMemo(() => ({
    canvasId: tldrawCanvasId || cloudCanvasId || persistenceKey,
    userId,
  }), [tldrawCanvasId, cloudCanvasId, persistenceKey, userId])
  /** cells = A1–L12 grid, off = none, dots = 20px lattice, page = single A6, pages = 2×3 A6 grid (Shift+G cycles). */
  const cachedGridMode = useMemo(
    () => readCachedGridMode(gridVisible, gridScope, { useLast: !isDemo }),
    [gridVisible, gridScope, isDemo],
  )
  const gridMode = useBoardBackground(s => (s.canvasId === gridScope.canvasId ? s.mode : cachedGridMode))

  // Stable no-op — useInteraction intercepts all pointer events at the root level.
  // Must be stable (useCallback) to avoid breaking React.memo on ShapeLayer.
  const onShapePointerDown = useCallback(() => {}, [])

  // ── Store access ────────────────────────────────────────────────────────────
  const selectedIds   = useCanvasStore(s => s.selectedIds)
  const currentTool   = useCanvasStore(s => s.currentTool)
  const currentPageId = useCanvasStore(s => s.currentPageId)
  const pages         = useCanvasStore(s => s.pages)
  const shapesMap     = useCanvasStore(s => s.shapes)

  // Stable reference to live store — call gs() to get current state + actions
  const gs = useCanvasStore.getState

  // Open the inline label input over an arrow's midpoint (page space).
  const editArrowLabel = useCallback((id, pageMid) => {
    const shape = useCanvasStore.getState().shapes[id]
    if (!shape) return
    const { x: cx, y: cy, z } = useCanvasStore.getState().camera
    setEditingArrow({
      id,
      screenX: (pageMid.x + cx) * z,
      screenY: (pageMid.y + cy) * z,
      label: shape.props.label ?? '',
    })
  }, [])
  const handleArrowSelect = useCallback((id) => gs().setSelection([id]), [gs])

  // Derive page shapes incrementally so moves/resizes avoid re-sorting and keep
  // unchanged arrows/lines arrays and the spatial culling grid intact.
  const pageShapesRef = useRef(null)
  const pageShapes = useMemo(() => {
    const next = derivePageShapes(pageShapesRef.current, shapesMap, currentPageId)
    pageShapesRef.current = next
    return next
  }, [shapesMap, currentPageId])
  const { shapes, arrows, lines } = pageShapes
  const selectedShapes = useMemo(
    () => deriveSelectedShapes(shapesMap, selectedIds, currentPageId, pageShapes.allIdxById),
    [shapesMap, selectedIds, currentPageId, pageShapes.allIdxById],
  )

  // ── Interaction ──────────────────────────────────────────────────────────────

  useGroupShortcuts(readonly)

  const { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostPointerCapture, onResizeStart, onImageFillScaleStart, onRotateStart, onBendStart, onEndpointStart, onLineEndpointStart, onLineBodyStart, onCanvasClick, onDoubleClick, registerCallbacks, onWheel, hitTest } =
    useInteraction({ viewportRef, onCursorChange: setCursor })

  // Double-click an arrow to label it. Its hit path captures the pointer on
  // press, so the double-click lands here with the arrow already selected;
  // the pointer must still be on that arrow's stroke.
  const onViewportDoubleClick = useCallback((e) => {
    const st = useCanvasStore.getState()
    const ids = [...st.selectedIds]
    const arrow = ids.length === 1 ? st.shapes[ids[0]] : null
    const rect = viewportRef.current?.getBoundingClientRect()
    const z = st.camera?.z ?? 1
    const onArrow = arrow?.type === 'arrow' && rect && hitConnectorStroke(
      st.shapes, arrow.pageId,
      (e.clientX - rect.left) / z - st.camera.x,
      (e.clientY - rect.top) / z - st.camera.y,
      z,
    )?.id === arrow.id
    if (onArrow && !arrow.locked && !st.readonly && st.currentTool === 'select') {
      const { startTerm, endTerm } = resolveArrowEndpoints(arrow, st.shapes, z)
      const { mid } = buildConnectorRoute(startTerm, endTerm, {
        bend: arrow.props.bend ?? 0,
        routing: arrow.props.routing,
        strokeWidth: arrow.props.strokeWidth ?? 2,
        zoom: z,
        avoid: arrowRouteAvoid(arrow, st.shapes, { startTerm, endTerm, zoom: z }),
      })
      e.preventDefault()
      editArrowLabel(arrow.id, mid)
      return
    }
    onDoubleClick(e)
  }, [onDoubleClick, editArrowLabel])

  useEffect(() => {
    // Pass imperative draw layer update fn — bypasses React state for zero-lag drawing
    const drawUpdater = (stroke) => drawLayerRef.current?.update(stroke)
    registerCallbacks(setMarquee, null, setSnapGuides, drawUpdater, (v) => useCanvasStore.getState().setIsDragging(v), setArrowPreview, setConnectorSnap, setPlacementPreview, setLinePreview, setMindDropPreview)
  }, [registerCallbacks])

  // ── Wheel (zoom) — must be non-passive to call preventDefault ────────────────

  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [onWheel])

  // ── Resize observer & frame shift ───────────────────────────────────────────

  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const obs = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setDimensions({ w: width, h: height })
    })
    obs.observe(el)
    setDimensions({ w: el.offsetWidth, h: el.offsetHeight })
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    const holdBoardOnScreen = (e) => {
      const { dx = 0, dy = 0 } = e.detail ?? {}
      if (dx || dy) gs().setCamera(cameraForFrameShift(gs().camera, dx, dy))
    }
    window.addEventListener(CANVAS_FRAME_MOVED_EVENT, holdBoardOnScreen)
    return () => window.removeEventListener(CANVAS_FRAME_MOVED_EVENT, holdBoardOnScreen)
  }, [gs])

  // Canvas banners render into the app's notice stack (ToastProvider); inline if it is absent.
  useEffect(() => {
    setNoticeSlot(document.getElementById(NOTICE_BANNER_SLOT_ID))
  }, [])

  // ── Persistence & vault sync ─────────────────────────────────────────────────

  const {
    isReady,
    saveStatus,
    syncConflict,
    runtimeDown,
    syncConflictDismissed,
    setSyncConflictDismissed,
    runtimeDownDismissed,
    setRuntimeDownDismissed,
    handlePullLatest,
  } = useCanvasPersistence({
    persistenceKey,
    tldrawCanvasId,
    cloudCanvasId,
    isDemo,
    gridScope,
    gridVisible,
    cachedGridMode,
    dailyLeafDateRef,
    onReadyChangeRef,
    onShapesChange,
    shapesMap,
    pages,
    currentPageId,
    gs,
  })

  // ── Expose adapter for AI tools ──────────────────────────────────────────────

  useEffect(() => {
    const adapter = createCanvasAdapter(useCanvasStore)
    onEditorReadyRef.current?.(adapter)
    window.__NCE_EDITOR__ = adapter
    window.editor = adapter
  }, [persistenceKey])

  // ── Keyboard shortcuts & clipboard ───────────────────────────────────────────

  useCanvasKeyboard({
    readonly,
    dimensions,
    gridScope,
    viewportRef,
    gs,
    setSpacePanHeld,
  })

  // ── Cursor & Render ──────────────────────────────────────────────────────────

  // crosshair for draw/highlight matches common canvas apps (Figma, Excalidraw, Procreate)
  // — signals “placement / ink” rather than I‑beam or pointer over rich text.
  const toolCursor = useMemo(
    () => resolveCanvasCursor({ currentTool, cursor, spacePanHeld }),
    [currentTool, cursor, spacePanHeld],
  )

  const { w: vw, h: vh } = dimensions

  const { drawToolsActive, handToolActive, commentAim } = toolCursorModes(currentTool, spacePanHeld)

  useEffect(() => {
    if (!drawToolsActive) return
    if (typeof window !== 'undefined') window.getSelection?.()?.removeAllRanges?.()
    if (useCanvasStore.getState().editingId) useCanvasStore.getState().setEditingId(null)
  }, [drawToolsActive])

  // A selected group shows corner handles only (proportional scale, like FigJam).
  const rootClassName = canvasRootClassName({
    drawToolsActive,
    handToolActive,
    commentAim,
    groupSelected: selectedShapes.some(isGroup),
  })

  return (
    <div
      ref={viewportRef}
      className={rootClassName}
      data-canvas-ready={isReady ? 'true' : 'false'}
      data-a6-grid-mode={gridMode}
      style={{ cursor: toolCursor }}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onLostPointerCapture}
      onClick={onCanvasClick}
      onDoubleClick={onViewportDoubleClick}
    >
      {/* Grid — rendered first, behind everything, in screen space (Shift+G cycles mode) */}
      <CanvasGridLayer gridMode={gridMode} vw={vw} vh={vh} />

      {/* Mind-map edges — derived from meta.mindmap.parentId, behind nodes */}
      <MindEdgeLayer />

      {/* Shape layer — follows canvas transform imperatively */}
      <ShapeLayer
        shapes={shapes}
        shapesMap={shapesMap}
        selectedIds={selectedIds}
        onShapePointerDown={onShapePointerDown}
        onLineBodyStart={onLineBodyStart}
      />

      {/* Arrow layer — after ShapeLayer so frame fills cannot cover connectors.
          In-frame arrows are clip-pathed to the frame in ArrowLayer. */}
      <ArrowLayer
        arrows={arrows}
        selectedIds={selectedIds}
        onArrowSelect={handleArrowSelect}
        onBodyStart={onLineBodyStart}
        onBendStart={onBendStart}
        onEndpointStart={onEndpointStart}
        onLabelEdit={editArrowLabel}
        shapesMap={shapesMap}
      />

      {/* Line style toolbar — the lines themselves paint in ShapeLayer by zIndex. */}
      <LineLayer
        lines={lines}
        selectedIds={selectedIds}
      />

      <ConnectorPreviewLayer
        arrowPreview={arrowPreview}
        linePreview={linePreview}
        connectorSnap={connectorSnap}
        shapesMap={shapesMap}
      />

      {/* Drag-to-reparent chrome — dashed would-be edge + adopting-parent ring */}
      {mindDropPreview && <MindDropPreviewLayer preview={mindDropPreview} />}

      <ConnectorHandlesLayer
        arrows={arrows}
        lines={lines}
        selectedIds={selectedIds}
        shapesMap={shapesMap}
        onEndpointStart={onEndpointStart}
        onBendStart={onBendStart}
        onArrowBodyStart={onLineBodyStart}
        onLineEndpointStart={onLineEndpointStart}
      />

      {/* Cluster hull — faint outline around a group Em references (ephemeral) */}
      <ClusterHullLayer />

      {/* Placement preview — live ghost box while click-drag creating shapes */}
      {placementPreview && <PlacementPreviewLayer preview={placementPreview} />}

      {/* Draw layer — live stroke while drawing (imperative, no React state) */}
      <DrawLayer ref={drawLayerRef} />

      {/* Drilled into a group — dashed outline so editing inside it reads clearly */}
      <ActiveGroupOutline />

      {/* Selection layer — screen space, on top */}
      <SelectionLayer
        viewportW={vw}
        viewportH={vh}
        selectedShapes={selectedShapes}
        marquee={marquee}
        snapGuides={snapGuides}
        isDragging={isDragging}
        onResizeStart={onResizeStart}
        onImageFillScaleStart={onImageFillScaleStart}
        onRotateStart={onRotateStart}
      />

      {/* Comment pins — screen space, above shapes; a Comment tool click starts one */}
      <CommentPinsLayer
        boardId={cloudCanvasId || persistenceKey}
        shapesMap={shapesMap}
        currentPageId={currentPageId}
        viewportRef={viewportRef}
        viewportW={vw}
        viewportH={vh}
        hitTest={hitTest}
      />

      {/* Portal root for the rich-text toolbar (outside canvas transform) */}
      <div id="nce-writing-toolbar-root" />
      <LockToolbar selectedShapes={selectedShapes} />

      {/* Arrow label inline editor — floating input overlay in screen space */}
      {editingArrow && (
        <ArrowLabelEditor
          editingArrow={editingArrow}
          setEditingArrow={setEditingArrow}
          gs={gs}
        />
      )}

      {renderNoticeBanners(noticeSlot, (
        <>
          {runtimeDown && !runtimeDownDismissed && (
            <Notice
              variant="error"
              testId="runtime-down-banner"
              className="nce-runtime-down"
              title="A6 runtime is down."
              message="Edits stay on this device and will replay when it returns."
              onDismiss={() => setRuntimeDownDismissed(true)}
              {...KEEP_EVENTS_OFF_CANVAS}
            />
          )}
          {syncConflict && !syncConflictDismissed && (
            <Notice
              variant="warn"
              testId="sync-conflict-banner"
              className="nce-sync-conflict"
              title="This board changed in another window."
              message="Pull the latest to keep editing."
              action={{ label: 'Pull latest', onClick: handlePullLatest, testId: 'sync-conflict-pull' }}
              actionTone="quiet"
              onDismiss={() => setSyncConflictDismissed(true)}
              {...KEEP_EVENTS_OFF_CANVAS}
            />
          )}
        </>
      ))}

      {/* Successful saves are silent on A6 local; only a failed save shows, window-level.
          A conflict already speaks through its banner in the notice stack. */}
      {saveStatus === 'error' && createPortal(
        <Fragment key={saveStatus}>
          <div
            className={`nce-save-indicator nce-save-indicator--${saveStatus}`}
            data-testid="save-indicator"
            role="status"
          >
            Save failed
          </div>
        </Fragment>,
        document.body,
      )}
    </div>
  )
}

/**
 * React events bubble through portals to CanvasRoot's pointer handlers, which
 * would treat a click on a banner as a canvas gesture. Stop them at the banner.
 */
const stopEvent = (event) => event.stopPropagation()
const KEEP_EVENTS_OFF_CANVAS = {
  onPointerDown: stopEvent,
  onPointerMove: stopEvent,
  onPointerUp: stopEvent,
  onMouseDown: stopEvent,
  onClick: stopEvent,
  onDoubleClick: stopEvent,
  onKeyDown: stopEvent,
  onContextMenu: stopEvent,
}

/** Portal canvas banners into the notice stack; render inline when no stack is mounted. */
function renderNoticeBanners(slot, banners) {
  if (slot && slot.isConnected) return createPortal(banners, slot)
  return <div className="nce-notices-inline">{banners}</div>
}
