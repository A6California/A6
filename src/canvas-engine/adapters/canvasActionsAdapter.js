/**
 * A6 Canvas Engine — canvasActionsAdapter.js
 *
 * Creates a proxy object that satisfies the same interface as the Tldraw
 * `editor` instance used by canvasActions.js and AIAssistantPanel.jsx.
 *
 * This means:
 *  - All 30+ canvas tool calls in AIAssistantPanel's switch statement work unchanged
 *  - canvasActions.js helper functions work unchanged (they call editor.createShape etc.)
 *  - The adapter translates those calls into native engine store operations
 *
 * The adapter is NOT a complete Tldraw emulator — it implements only the methods
 * actually called by our codebase. Unsupported methods return safe no-ops.
 */
import { useCanvasStore } from '../core/store'
import {
  layoutShapes as runLayoutShapes,
  alignShapes as runAlignShapes,
  distributeShapes as runDistributeShapes,
} from '../layout/arrangeShapes.js'
import { normalizeNativeShape, restUpdatePatch } from '../core/boardRead.js'
import { applyPropsUpdate, toNativeShape, withAgentArrowBox } from '../core/boardWrite.js'
import { placedShapeCopy } from '../core/shapeCopy.js'

// The size of the canvas element on screen. Camera moves frame to this, not the
// window: a docked pane takes part of the window, and framing to the window
// puts the middle of the work (and its right side) under that pane.
function canvasSize() {
  const el = typeof document !== 'undefined' ? document.querySelector('.nce-root') : null
  const r = el?.getBoundingClientRect?.()
  if (r && r.width > 0 && r.height > 0) return { w: r.width, h: r.height }
  return { w: typeof window !== 'undefined' ? window.innerWidth : 1280, h: typeof window !== 'undefined' ? window.innerHeight : 800 }
}

// ── Adapter factory ───────────────────────────────────────────────────────────

function cloneSnapshot(shape) {
  return JSON.parse(JSON.stringify(shape))
}

function anchorSlug(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'anchor'
}

function measureHeadingAnchor(el, shape, rootRect, z, kind, fallbackLabel) {
  const r = el.getBoundingClientRect()
  const label = (el.textContent || fallbackLabel || '').trim().replace(/\s+/g, ' ')
  if (!label || r.width <= 0 || r.height <= 0) return null
  return {
    id: `${shape.id}:${kind}:${anchorSlug(label)}`,
    sourceShapeId: shape.id,
    kind,
    label,
    source: 'measured',
    rect: {
      x: Math.round(shape.x + (r.left - rootRect.left) / z),
      y: Math.round(shape.y + (r.top - rootRect.top) / z),
      w: Math.round(r.width / z),
      h: Math.round(r.height / z),
    },
  }
}

function collectRootAnchors(root, shape, z, out) {
  const rootRect = root.getBoundingClientRect()
  const titleEl = root.querySelector('.nce-document__title-label')
  const titleAnchor = titleEl ? measureHeadingAnchor(titleEl, shape, rootRect, z, 'h1', shape.props?.title) : null
  if (titleAnchor) out.push(titleAnchor)
  for (const el of root.querySelectorAll('.ProseMirror h1, .ProseMirror h2, .ProseMirror h3')) {
    const anchor = measureHeadingAnchor(el, shape, rootRect, z, el.tagName.toLowerCase(), '')
    if (anchor) out.push(anchor)
  }
}

function measureDocumentVisualAnchors(shapes, zoom) {
  if (typeof document === 'undefined' || !shapes) return []
  const z = zoom || 1
  const out = []
  for (const root of document.querySelectorAll('.nce-document-wrapper[data-doc-id]')) {
    const id = root.getAttribute('data-doc-id')
    const shape = id ? shapes[id] : null
    if (!shape) continue
    collectRootAnchors(root, shape, z, out)
    if (out.length >= 80) break
  }
  return out.slice(0, 80)
}

function computeFocusCamera(shape, vw, vh, zoom, padding) {
  const sw = Math.max(1, Number(shape.w) || 0)
  const sh = Math.max(1, Number(shape.h) || 0)
  const availW = Math.max(1, vw - padding * 2)
  const availH = Math.max(1, vh - padding * 2)
  const zFit = Math.min(availW / sw, availH / sh, zoom ?? 1.4)
  const z = Math.max(0.05, Math.min(8, zFit))
  if (!Number.isFinite(z)) return null
  const nx = vw / 2 / z - (shape.x + (Number(shape.w) || 0) / 2)
  const ny = vh / 2 / z - (shape.y + (Number(shape.h) || 0) / 2)
  return Number.isFinite(nx) && Number.isFinite(ny) ? { x: nx, y: ny, z } : null
}

export function createCanvasAdapter(_storeSnapshot) {
  // Always read from the live Zustand state, never from the snapshot arg
  // (the snapshot is stale as soon as the first shape is added)
  const s = () => useCanvasStore.getState()

  const adapter = {
    // ── Shape creation (called by canvasActions.js) ────────────────────────

    createShape(tldrawShape) {
      const native = withAgentArrowBox(toNativeShape(tldrawShape, adapter._assets), s().shapes)
      const id = s().addShape(native)
      if (native.type === 'image' && native.props?.src) adapter.describeNewImage(id)
      return id
    },

    /** Queue a new picture to be described, when its source is one that can be. */
    describeNewImage(id) {
      const src = s().shapes[id]?.props?.src
      if (!src) return
      import('../services/imageVisualSummaryQueue').then((m) => {
        if (m.isCaptionableImageSrc(src)) m.scheduleImageVisualSummary(id)
      })
    },

    /** The part of the store that is the board, as the board engine reads it (core/boardEngine.js). */
    readBoard() {
      const { shapes, currentPageId, selectedIds, activeGroupId } = s()
      return { shapes, currentPageId, selectedIds, activeGroupId }
    },

    /** Put a board the engine returned into the store: its shapes, the selection and the open group. */
    writeBoard(board) {
      const framing = s().imageFramingShapeId
      useCanvasStore.setState({
        shapes: board.shapes,
        selectedIds: board.selectedIds,
        activeGroupId: board.activeGroupId ?? null,
        // A picture being framed that is no longer on the board is no longer being framed.
        ...(framing && !board.shapes[framing] ? { imageFramingShapeId: null } : {}),
      })
    },

    /** The stored pictures a new image shape may name, by asset id. */
    assets() {
      return adapter._assets
    },

    /**
     * A whole copy of a shape on the board (Em's change_board duplicate): the
     * native shape itself, props and picture included, at the given id and
     * place. Returns the new id, or null when the original is not here.
     */
    copyShape(sourceId, place = {}) {
      const source = s().shapes[sourceId]
      return source ? s().addShape(placedShapeCopy(source, place)) : null
    },

    createShapes(tldrawShapes) {
      const ids = []
      for (const shape of tldrawShapes) {
        const native = withAgentArrowBox(toNativeShape(shape, adapter._assets), s().shapes)
        const id = s().addShape(native)
        ids.push(id)
        if (native.type === 'image' && native.props?.src) {
          import('../services/imageVisualSummaryQueue').then((m) => {
            if (m.isCaptionableImageSrc(native.props.src)) m.scheduleImageVisualSummary(id)
          })
        }
      }
      return ids
    },

    updateShape(idOrUpdate, maybePatch) {
      const update = typeof idOrUpdate === 'string'
        ? { id: idOrUpdate, ...(maybePatch || {}) }
        : idOrUpdate
      const { id, props, ...rest } = update
      if (!id) return
      const existing = s().shapes[id]
      if (!existing) return
      const patch = restUpdatePatch(rest)
      if (props) applyPropsUpdate(existing, props, patch)
      s().updateShape(id, patch)
    },

    updateShapes(updates) {
      for (const u of updates) adapter.updateShape(u)
    },

    deleteShape(id) {
      s().deleteShape(id)
    },

    /** Lift shapes above everything on the page (frame children stay above their frame). */
    bringToFront(ids) {
      s().bringToFront?.(ids)
    },

    deleteShapes(ids) {
      s().deleteShapes(ids)
    },

    getShape(id) {
      const shape = s().shapes[id]
      if (!shape) return undefined
      return normalizeNativeShape(shape)
    },

    /**
     * The shape exactly as the store holds it, for undo. getShape() is a
     * translated view, and putting that back through createShape() dropped
     * what it does not carry (an image's crop, a note's own fields).
     */
    getShapeSnapshot(id) {
      const shape = s().shapes[id]
      return shape ? cloneSnapshot(shape) : null
    },

    /**
     * Put a getShapeSnapshot() back as it was: same id, props, meta and
     * stacking. A group the shape's removal dissolved comes back with it.
     */
    restoreShapeSnapshot(snapshot) {
      if (!snapshot?.id) return
      s().restoreShapes([cloneSnapshot(snapshot)])
    },

    // ── Groups ────────────────────────────────────────────────────────────

    /**
     * Group shapes as one undo step (see store.groupShapes). Returns the
     * group id, or null when fewer than two items would be grouped.
     * @param {string[]} ids
     * @param {{ id?: string, label?: string }} [opts]
     */
    groupShapes(ids, opts = {}) {
      return s().groupShapes(ids, opts)
    },

    /** Take groups apart as one undo step. Returns the promoted child ids. */
    ungroupShapes(ids) {
      return s().ungroupShapes(ids)
    },

    // ── Page queries ──────────────────────────────────────────────────────

    getCurrentPageShapes() {
      return s().getCurrentPageShapes().map(shape => normalizeNativeShape(shape))
    },

    getPages() {
      return s().getPages().map(p => ({ id: p.id, name: p.name, index: p.index }))
    },

    getCurrentPage() {
      const p = s().pages[s().currentPageId]
      return p ? { id: p.id, name: p.name } : null
    },

    getCurrentPageId() {
      return s().currentPageId
    },

    getShapePageBounds(id) {
      return s().getShapeBounds(id)
    },

    /** Em v2 / AIAssistantPanel — bulk arrange via shared canvasActions helpers */
    layoutShapes(targets, params = {}) {
      const layout = params.layout ?? 'grid'
      const columns = params.columns ?? 3
      const gap = params.gap ?? 40
      runLayoutShapes(adapter, targets, { layout, columns, gap })
    },

    alignShapes(targets, alignment) {
      runAlignShapes(adapter, targets, alignment)
    },

    distributeShapes(targets, axis, spacing) {
      runDistributeShapes(adapter, targets, axis, spacing)
    },

    // ── Selection ─────────────────────────────────────────────────────────

    setSelectedShapes(ids) {
      s().setSelection(ids)
    },

    getSelectedShapes() {
      return s().getSelectedShapes().map(shape => ({
        id: shape.id,
        type: shape.type,
        x: shape.x, y: shape.y,
        props: { w: shape.w, h: shape.h, ...shape.props },
        meta: shape.meta || {},
      }))
    },

    getSelectedShapeIds() {
      return [...s().selectedIds]
    },

    getCurrentPageShapeIds() {
      return new Set(s().getCurrentPageShapes().map(sh => sh.id))
    },

    getSelectionPageBounds() {
      const ids = [...s().selectedIds]
      if (!ids.length) return null
      const shapes = ids.map(id => s().shapes[id]).filter(Boolean)
      if (!shapes.length) return null
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (const sh of shapes) {
        minX = Math.min(minX, sh.x)
        minY = Math.min(minY, sh.y)
        maxX = Math.max(maxX, sh.x + (sh.w || 0))
        maxY = Math.max(maxY, sh.y + (sh.h || 0))
      }
      return { x: minX, y: minY, w: maxX - minX, h: maxY - minY, width: maxX - minX, height: maxY - minY }
    },

    /** ID of the shape currently open for inline editing (user is typing into it) */
    getEditingShapeId() {
      return s().editingId ?? null
    },

    /** Active tool identifier: 'select' | 'note' | 'text' | 'arrow' | 'draw' | 'frame' | etc. */
    getCurrentTool() {
      return s().currentTool ?? 'select'
    },

    /** Zoom level: 1.0 = 100%, 0.5 = 50%, 2.0 = 200% */
    getZoomLevel() {
      return s().camera.z ?? 1
    },

    /** Child shape IDs for a frame or group, sorted by zIndex */
    getSortedChildIdsForParent(parentId) {
      return s().getFrameChildren(parentId).map(sh => sh.id)
    },

    selectAll() {
      const ids = s().getCurrentPageShapes().map(shape => shape.id)
      s().setSelection(ids)
    },

    // ── Camera / viewport ─────────────────────────────────────────────────

    getCamera() {
      return s().camera
    },

    getCursorPage() {
      return s().getPointerIntent?.().cursorPage ?? null
    },

    getLastClickPage() {
      return s().getPointerIntent?.().lastClickPage ?? null
    },

    getFocusRegion() {
      return s().getPointerIntent?.().focusRegion ?? null
    },

    getContentBounds() {
      return s().getAllShapeBounds?.() ?? null
    },

    // The page area the canvas element shows. The store's default is the
    // window's size, which is too wide when a docked pane takes part of the
    // window, and would put "in view" under that pane.
    getViewportPageBounds() {
      const { w, h } = canvasSize()
      return s().getViewport(w, h)
    },

    getViewportScreenBounds() {
      const el = document.querySelector('.nce-root')
      if (!el) return { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight }
      const r = el.getBoundingClientRect()
      return { x: r.left, y: r.top, w: r.width, h: r.height }
    },

    getVisualAnchors() {
      const measured = measureDocumentVisualAnchors(s().shapes, s().camera?.z)
      if (measured.length) return measured
      const registry = typeof window !== 'undefined' ? window.__a6VisualAnchors : null
      if (!registry) return []
      return Object.values(registry).flat().slice(0, 80)
    },

    screenToPage({ x, y }) {
      const { camera } = s()
      return { x: x / camera.z - camera.x, y: y / camera.z - camera.y }
    },

    zoomToSelection({ _animation, _duration } = {}) {
      const ids = [...s().selectedIds]
      if (!ids.length) return
      s().zoomToShapes(ids, canvasSize().w, canvasSize().h, 80)
    },

    zoomToFit({ _animation, _duration } = {}) {
      s().zoomToFit(canvasSize().w, canvasSize().h)
    },

    zoomIn() {
      s().animatedZoomStep(-1, null, null, canvasSize().w, canvasSize().h)
    },

    zoomOut() {
      s().animatedZoomStep(1, null, null, canvasSize().w, canvasSize().h)
    },

    centerOnPoint(point, { _animation, duration } = {}) {
      s().centerOnPoint(point.x, point.y, canvasSize().w, canvasSize().h, duration ?? 300)
    },

    setCamera(camera, options = {}) {
      const duration = options?.animation?.duration ?? options?.duration ?? 0
      if (duration > 0) {
        s().animateCameraTo(camera, duration)
      } else {
        s().setCamera(camera)
      }
    },

    /**
     * Cinematic camera: smoothly pan+zoom to frame a single shape.
     * Ideal for Em pointing at a specific note/frame/document.
     *
     * @param {string} id           Shape ID to focus on
     * @param {object} [options]
     * @param {number} [options.zoom]          Target zoom level (default: fit with padding)
     * @param {number} [options.duration]      Transition duration ms (default: 625)
     * @param {number} [options.padding]       Padding around shape (default: 120)
     */
    focusOnShape(id, { zoom, duration = 625, padding = 120 } = {}) {
      const shape = s().shapes[id]
      if (!shape) return
      const { w: vw, h: vh } = canvasSize()
      const target = computeFocusCamera(shape, vw, vh, zoom, padding)
      if (!target) return
      s().animateCameraTo(target, duration)
    },

    /**
     * Cinematic narration: Em walks the camera through a list of shapes
     * in sequence — each gets a smooth pan+zoom, then a hold, then moves on.
     *
     * @param {string[]} ids
     * @param {object}   [options]
     * @param {number}   [options.holdMs]       Linger time per shape (default: 1200)
     * @param {number}   [options.transitionMs] Move duration (default: 600)
     * @param {number}   [options.padding]      Padding around each shape (default: 120)
     * @param {Function} [options.onVisit]      Called with (id, index) as each shape is reached
     * @returns {Function} cancel — call to abort
     */
    narrateShapes(ids, options = {}) {
      return s().narrateShapes(ids, options)
    },

    // ── Assets ────────────────────────────────────────────────────────────

    createAssets(assets) {
      if (!adapter._assets) adapter._assets = {}
      for (const asset of assets) {
        adapter._assets[asset.id] = asset
      }
    },

    getAsset(assetId) {
      return adapter._assets?.[assetId] ?? null
    },

    _assets: {},

    // ── Page navigation ───────────────────────────────────────────────────

    setCurrentPage(pageId) {
      s().setCurrentPage(pageId)
    },

    createPage(name) {
      return s().addPage(name)
    },

    renamePage(pageId, name) {
      s().renamePage(pageId, name)
    },

    // ── Event emitter (editor.on / editor.off) ────────────────────────────
    // AgentCanvasView and AIAssistantPanel subscribe to 'change' events.
    // We bridge this to Zustand's subscribe mechanism.

    on(event, fn) {
      if (!adapter._eventListeners[event]) adapter._eventListeners[event] = new Set()
      adapter._eventListeners[event].add(fn)
      // Subscribe to store on first 'change' listener
      if (event === 'change' && adapter._eventListeners[event].size === 1) {
        let prevShapes = { ...useCanvasStore.getState().shapes }
        adapter._storeUnsub = useCanvasStore.subscribe(
          state => state.shapes,
          (nextShapes) => {
            const changes = buildChanges(prevShapes, nextShapes)
            prevShapes = nextShapes
            for (const listener of (adapter._eventListeners['change'] || [])) {
              try { listener({ changes, source: 'user' }) } catch { /* ignore */ }
            }
          }
        )
      }
    },

    off(event, fn) {
      adapter._eventListeners[event]?.delete(fn)
      if (event === 'change' && adapter._eventListeners[event]?.size === 0) {
        adapter._storeUnsub?.()
        adapter._storeUnsub = null
      }
    },

    // Internal — not part of public API
    _eventListeners: {},
    _storeUnsub: null,

    // ── Store access (low-level, used by CanvasSyncManager + AIAssistantPanel) ──

    store: {
      getSnapshot() {
        return s().getSnapshot()
      },
      put(records) {
        for (const record of records) {
          if (record.typeName === 'asset') {
            // Store assets so image shapes can resolve assetId → src
            if (!adapter._assets) adapter._assets = {}
            adapter._assets[record.id] = record
          } else if (record.typeName === 'shape') {
            s().addShape(toNativeShape(record, adapter._assets))
          }
        }
      },
      // listen(fn, opts) — matches Tldraw's store.listen signature.
      // Watches both shape mutations and selection changes so callers
      // (like AIAssistantPanel's handleSelectionChange) fire correctly.
      listen(fn, _opts) {
        let prevShapes = { ...useCanvasStore.getState().shapes }
        const unsubShapes = useCanvasStore.subscribe(
          state => state.shapes,
          (nextShapes) => {
            const changes = buildChanges(prevShapes, nextShapes)
            prevShapes = nextShapes
            try { fn({ changes, source: 'user' }) } catch { /* ignore */ }
          }
        )
        const unsubSelection = useCanvasStore.subscribe(
          state => state.selectedIds,
          () => { try { fn({ changes: {}, source: 'user' }) } catch { /* ignore */ } }
        )
        return () => { unsubShapes(); unsubSelection() }
      },
    },

    // ── inputs (pointer position) ─────────────────────────────────────────
    // AgentCanvasView reads editor.inputs.currentPagePoint on drop events.

    get inputs() {
      return {
        get currentPagePoint() {
          return useCanvasStore.getState().getViewportCenter()
        },
        get pointerVelocity() { return { x: 0, y: 0 } },
      }
    },

    // ── getContainer (DOM root element) ──────────────────────────────────
    // AgentCanvasView attaches drop/dragover listeners to this element.

    getContainer() {
      return document.querySelector('.nce-root') || document.body
    },

    // ── Export / screenshot ───────────────────────────────────────────────

    _isNativeEngine: true,

    async getSvgString(ids, _opts) {
      const shapes = ids?.length
        ? ids.map(id => s().shapes[id]).filter(Boolean)
        : s().getCurrentPageShapes()
      return { svg: null, width: 0, height: 0, _nativeEngine: true, shapeCount: shapes.length }
    },

    // ── Misc compatibility ────────────────────────────────────────────────

    setCurrentTool(toolId) {
      const toolMap = {
        'select': 'select',
        'hand': 'hand',
        'draw': 'draw',
        'text': 'text',
        'note': 'note',
        'arrow': 'arrow',
        'geo': 'frame',
        'eraser': 'select',
        'image': 'select',
      }
      s().setCurrentTool(toolMap[toolId] || 'select')
    },

    setStyleForNextShapes() {},

    sideEffects: {
      registerBeforeChangeHandler() { return () => {} },
    },

    registerExternalAssetHandler() {},
  }

  return adapter
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Build a Tldraw-compatible changes object from two shape maps.
 * Used by editor.on('change') and store.listen() to notify subscribers.
 */
function buildChanges(prevShapes, nextShapes) {
  const added = {}
  const updated = {}
  const removed = {}

  for (const id of Object.keys(nextShapes)) {
    if (!prevShapes[id]) {
      // New shape
      added[id] = { ...nextShapes[id], typeName: 'shape' }
    } else if (prevShapes[id] !== nextShapes[id]) {
      // Updated shape — emit [from, to] tuple matching Tldraw's format
      updated[id] = [
        { ...prevShapes[id], typeName: 'shape' },
        { ...nextShapes[id], typeName: 'shape' },
      ]
    }
  }

  for (const id of Object.keys(prevShapes)) {
    if (!nextShapes[id]) {
      removed[id] = { ...prevShapes[id], typeName: 'shape' }
    }
  }

  return { added, updated, removed }
}
