/**
 * A6 Canvas Engine — Core Store
 *
 * Zustand-based store for the native canvas engine.
 * Holds all shapes, pages, camera state, and selection.
 * Persistence: IndexedDB via structured JSON snapshots.
 */
import { create } from 'zustand'
import { subscribeWithSelector } from 'zustand/middleware'
import { nanoid } from '../utils/nanoid'
import { nextDoubleTapZoom, nextZoomByStep } from '../utils/zoomPresets'
import { legacyPropsFromImageWorld, hasImageWorldAnchor } from '../utils/imageFill'
import { history } from './history'
import { fieldStep, fieldStepper } from './fieldStep.js'
import { withItemsInside } from './boardEngine.js'
import { lockedSetFree } from './boardLocks.js'
import { getContainerDescendants as containerDescendants, isGroup } from './groups'
import {
  CELL_SIZE,
  applyGroupPlan,
  applyPageDelete,
  applyShapeDeletes,
  applyShapePatches,
  applyShapeRestores,
  applyUngroup,
  forgetGroupMemory,
  newShapeOn,
  planGroupShapes,
  shapesBroughtToFront,
  ungroupTargetFor,
} from './boardRules.js'

import {
  createDefaultComputedMeta,
  createDefaultComputedProps,
} from '../computed/computedObject.js'
import { arrowPageBounds } from '../utils/connectorGeometry.js'
import { armTypeAhead } from '../utils/typeAhead.js'
import { CARD_PAPER } from '../utils/noteSizeDefaults.js'

// The grid and the shape rules live in the board core; these names are still read from here.
export { CELL_SIZE, GRID_COLS, GRID_ROWS, CANVAS_W, CANVAS_H, getGridAddress } from './boardRules.js'

/** Bake page-anchored crop into legacy pan/fill before leaving crop mode (any exit path). */
function commitImageFramingWorldToLegacy(get, framingId) {
  if (framingId == null) return
  const shape = get().shapes[framingId]
  if (!shape || shape.type !== 'image' || !hasImageWorldAnchor(shape.props)) return
  const lp = legacyPropsFromImageWorld(shape)
  if (lp) get().updateShape(framingId, { props: lp })
}

// ── Constants ──────────────────────────────────────────────────────────────────

// The canvas element's size on screen, the default for camera framing. The
// window is wider when a docked pane sits beside the canvas, and framing to it
// puts the right side of the work under that pane.
function canvasRect() {
  const el = typeof document !== 'undefined' ? document.querySelector('.nce-root') : null
  const r = el?.getBoundingClientRect?.()
  return r && r.width > 0 && r.height > 0 ? r : null
}
const canvasW = () => canvasRect()?.width ?? (typeof window !== 'undefined' ? window.innerWidth : 1280)
const canvasH = () => canvasRect()?.height ?? (typeof window !== 'undefined' ? window.innerHeight : 800)

const MIN_ZOOM = 0.05
const MAX_ZOOM = 8
const DEFAULT_TOOL_STYLES = {
  draw: { color: '#1a1a1a', size: 4, opacity: 0.88 },
  highlight: { color: '#FFD600', size: 20, opacity: 0.35 },
  eraser: { mode: 'pixel', size: 16 },
  // Writing is serif, structure is sans. Type steps follow TYPE in
  // layout/boardTokens.js: body 18, sticky 24, heading text 32.
  note: { color: CARD_PAPER, fontFamily: 'serif', textAlign: 'left', fontSize: 18 },
  sticky: { color: '#F5CA49', fontFamily: 'serif', textAlign: 'center', fontSize: 24 },
  text: { color: 'rgba(0,0,0,0.85)', fontFamily: 'serif', textAlign: 'left', fontSize: 32 },
  document: { background: '#FFFFFF', fontFamily: 'serif', textAlign: 'left', fontSize: 18 },
  arrow: {
    color: '#2A2928',
    strokeWidth: 2,
    dash: 'dashed',
    arrowheadStart: 'none',
    arrowheadEnd: 'arrow',
    routing: 'curved',
  },
  line: { color: '#2A2928', strokeWidth: 1, dash: 'solid' },
  // Blush (paper grid, row 1): a quiet structure colour, not a loud blue.
  primitive: { fill: '#FAE4E0', stroke: 'none', strokeWidth: 1.5 },
  frame: { background: '#FFFFFF', colorTint: '#FFD60022' },
}
/**
 * Latest pointer/click positions in page coordinates for Em placement.
 * Kept outside Zustand reactive state so 60–120Hz pointermove updates never
 * fire store subscribers. Read via `getPointerIntent()`.
 */
function emptyPointerIntent() {
  return { cursorPage: null, lastClickPage: null, focusRegion: null }
}
let pointerIntentState = emptyPointerIntent()

/**
 * The person's starting style (Settings → Canvas), layered over A6's own.
 * Set by `applyCanvasDefaults`; every board open and `reset` starts from it.
 */
let userToolStyles = {}

function cloneToolStyles() {
  const out = {}
  for (const [tool, style] of Object.entries(DEFAULT_TOOL_STYLES)) {
    out[tool] = { ...style, ...(userToolStyles[tool] || {}) }
  }
  return out
}

/** A6's own starting style per tool, before Settings → Canvas. */
export function builtInToolStyles() {
  return JSON.parse(JSON.stringify(DEFAULT_TOOL_STYLES))
}

/** Default camera transition — ~20% slower than early engine (feels steadier). */
const CAMERA_MS_DEFAULT = 500
const CAMERA_MS_ZOOM_STEP = 325
const CAMERA_MS_ZOOM_PRESET = 350
const CAMERA_MS_FIT = 500

/** Smooth wheel zoom / keyboard step zoom: intended end camera (page-space + z). */
let pendingZoomTarget = null
let smoothZoomRaf = null
/** Cancel previous animateCameraTo when starting a new one. */
let cameraAnimRaf = null
/**
 * Bookkeeping for an in-flight `animateCameraTo`.
 * When `accumulatePending` is set, successive keyboard zoom steps retarget
 * `pendingZoomTarget` without restarting the ease from a mid-lerp camera.
 */
let cameraAnimMeta = null

function cancelCameraAnim() {
  if (cameraAnimRaf) {
    cancelAnimationFrame(cameraAnimRaf)
    cameraAnimRaf = null
  }
  cameraAnimMeta = null
}

function runSmoothZoomFrame(get, set) {
  const pending = pendingZoomTarget
  if (!pending) {
    smoothZoomRaf = null
    return
  }
  const { camera } = get()
  // Follow the pinch target quickly so the focal point under the cursor stays
  // trustworthy while still softening single-tick jumps.
  const alpha = 0.48
  const nx = camera.x + (pending.x - camera.x) * alpha
  const ny = camera.y + (pending.y - camera.y) * alpha
  const nz = camera.z + (pending.z - camera.z) * alpha
  set({ camera: { x: nx, y: ny, z: nz } })
  const dzOk = Math.abs(pending.z - nz) < 0.00045
  const dxyOk = Math.abs(pending.x - nx) < 0.4 && Math.abs(pending.y - ny) < 0.4
  if (dzOk && dxyOk) {
    set({ camera: { x: pending.x, y: pending.y, z: pending.z } })
    // Drop the pending target so a later pinch cannot accumulate from a stale
    // zoom level/position after settle.
    pendingZoomTarget = null
    smoothZoomRaf = null
    return
  }
  smoothZoomRaf = requestAnimationFrame(() => runSmoothZoomFrame(get, set))
}

function cancelSmoothZoom() {
  pendingZoomTarget = null
  if (smoothZoomRaf) {
    cancelAnimationFrame(smoothZoomRaf)
    smoothZoomRaf = null
  }
}

/**
 * Interpolate the **visible page-space rectangle** rather than x,y,z independently.
 * This couples pan and zoom geometrically so the camera travels a straight path
 * in screen space — no "bow" or "swing" on combined pan+zoom transitions.
 *
 * Approach: tldraw-style viewport-box lerp.
 *   - Express start and target as page-space rects (what the user sees).
 *   - Ease each edge (left, top, right) from start to end.
 *   - Derive camera { x, y, z } from the interpolated rect each frame.
 *
 * @param {() => any} get   - Zustand get()
 * @param {number} viewportW
 * @param {number} viewportH
 * @param {number} targetCx  - target camera.x (page-space)
 * @param {number} targetCy  - target camera.y (page-space)
 * @param {number} targetZ   - target camera.z
 * @param {number} duration  - ms
 * @param {(t: number) => number} [easeFn] - defaults to cubic ease-in-out
 */
function animateToViewportRect(get, viewportW, viewportH, targetCx, targetCy, targetZ, duration, easeFn) {
  cancelSmoothZoom()
  cancelCameraAnim()
  const start = get().camera
  // Visible page rect: left = -x, top = -y, right = -x + vw/z
  const sl = -start.x,    st = -start.y,    sr = -start.x + viewportW / start.z
  const el = -targetCx,   et = -targetCy,   er = -targetCx + viewportW / targetZ
  const easing = easeFn ?? ((u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2))
  const startTime = performance.now()
  const animate = (now) => {
    const t = Math.min((now - startTime) / duration, 1)
    const e = easing(t)
    const l = sl + (el - sl) * e
    const top = st + (et - st) * e
    const r = sr + (er - sr) * e
    const nz = viewportW / (r - l)
    const nx = -l
    const ny = -top
    get().setCamera({ x: nx, y: ny, z: nz })
    if (t < 1) {
      cameraAnimRaf = requestAnimationFrame(animate)
    } else {
      cameraAnimRaf = null
      get().setCamera({ x: targetCx, y: targetCy, z: targetZ })
    }
  }
  cameraAnimRaf = requestAnimationFrame(animate)
}

// ── Types (documented via JSDoc) ───────────────────────────────────────────────

/**
 * @typedef {Object} CanvasShape
 * @property {string} id
 * @property {string} type     - 'note' | 'text' | 'image' | 'primitive' | 'arrow' | 'frame' | 'group' | 'document' | 'portal'
 * @property {string} pageId
 * @property {string|null} parentId - frame or group shape id this shape belongs to, or null
 * @property {number} x
 * @property {number} y
 * @property {number} w
 * @property {number} h
 * @property {number} rotation
 * @property {boolean} locked
 * @property {number} zIndex
 * @property {Object} props  - type-specific props
 * @property {Object} meta   - open bag for AI metadata (gridAddress, clusterId, etc.)
 */

/**
 * @typedef {Object} CanvasPage
 * @property {string} id
 * @property {string} name
 * @property {number} index
 */

/**
 * @typedef {Object} Camera
 * @property {number} x   - translation x (page coords scrolled left/right)
 * @property {number} y   - translation y (page coords scrolled up/down)
 * @property {number} z   - zoom level (1 = 100%)
 */

/** A shape's box for zoom-to-fit: an arrow is where it is drawn, not its stored box. */
function fitBox(shape, shapes) {
  return shape.type === 'arrow' ? arrowPageBounds(shape, shapes) : shape
}

function stepState(state) {
  return { selectedIds: new Set(state.selectedIds), activeGroupId: state.activeGroupId ?? null }
}

/**
 * Run `mutate` (which writes the store) as one undo step. Undo and redo put
 * back only the fields the change touched, so writing or a picture that landed
 * on those shapes afterwards is kept. They also put the selection and the open
 * group back.
 */
function recordShapesStep(get, set, label, mutate) {
  const before = get()
  mutate()
  const after = get()
  const step = fieldStep(before.shapes, after.shapes)
  if (!step) return
  const { back, on } = fieldStepper(step)
  const go = (move, { selectedIds, activeGroupId }) => set(state => {
    const shapes = move(state.shapes)
    return { shapes, selectedIds: new Set(selectedIds), activeGroupId: isGroup(shapes[activeGroupId]) ? activeGroupId : null }
  })
  const was = stepState(before)
  const now = stepState(after)
  history.push({ label, apply: () => go(on, now), revert: () => go(back, was) })
}

// ── Store ──────────────────────────────────────────────────────────────────────

export const useCanvasStore = create(
  subscribeWithSelector((set, get) => ({

    // ── State ────────────────────────────────────────────────────────────────

    /** @type {Record<string, CanvasShape>} */
    shapes: {},

    /** @type {Record<string, CanvasPage>} */
    pages: {
      'page-1': { id: 'page-1', name: 'Idea', index: 0 },
    },

    currentPageId: 'page-1',

    /** @type {Camera} */
    camera: { x: 0, y: 0, z: 1 },

    /** @type {Set<string>} */
    selectedIds: new Set(),

    /**
     * Group the user has drilled into (double-click): clicks inside it select
     * its direct children instead of the whole group. Null when none.
     * @type {string|null}
     */
    activeGroupId: null,

    /** ID of shape currently open for editing (auto-focus) */
    editingId: null,
    // Shapes rendered even when out of view, for a moment: the board capture
    // behind Em's glance and MCP see_board clones them from the DOM.
    captureKeepIds: [],

    /**
     * One-shot pointer intent when opening an editor (double-click).
     * Survives React Strict Mode (unlike window.__nce_* globals cleared by a first effect run).
     * Consumed inside the shape's rAF after layout. ShapeId must match the editor.
     * @type {{ shapeId: string, clientX: number, clientY: number, isDoubleClick: boolean } | null}
     */
    editingIntent: null,

    /**
     * Single selected image in "adjust in frame" mode: drag photo to pan, orange handles zoom inside frame.
     * Cleared when selection changes or on Done / Escape.
     * @type {string | null}
     */
    imageFramingShapeId: null,

    /** Active tool identifier */
    currentTool: 'select',

    /** Per-tool presets for "next shapes" style behavior */
    toolStyles: cloneToolStyles(),

    /** Whether the canvas is in readonly mode */
    readonly: false,

    /** True while a shape is being dragged — hides floating context toolbars */
    isDragging: false,
    setIsDragging(v) { set({ isDragging: v }) },

    /** Ink region vision summaries (populated by inkRegionSummaryQueue) */
    inkRegionSummaries: [],
    setInkRegionSummaries(summaries) { set({ inkRegionSummaries: summaries }) },

    // ── Page Actions ─────────────────────────────────────────────────────────

    addPage(name = 'Page') {
      const id = `page-${nanoid()}`
      const index = Object.keys(get().pages).length
      set(state => ({
        pages: { ...state.pages, [id]: { id, name, index } }
      }))
      return id
    },

    renamePage(pageId, name) {
      set(state => ({
        pages: {
          ...state.pages,
          [pageId]: { ...state.pages[pageId], name }
        }
      }))
    },

    deletePage(pageId) {
      set(state => applyPageDelete(state, pageId))
    },

    setCurrentPage(pageId) {
      if (!get().pages[pageId]) return
      commitImageFramingWorldToLegacy(get, get().imageFramingShapeId)
      // Ink region summaries are per-page; clear on switch so Em never
      // receives the previous page's ink descriptions. The queue re-populates
      // for the new page on the next stroke change or just-in-time flush.
      set({ currentPageId: pageId, selectedIds: new Set(), imageFramingShapeId: null, inkRegionSummaries: [], activeGroupId: null })
    },

    // ── Shape Actions ─────────────────────────────────────────────────────────

    setCaptureKeepIds(ids) {
      set({ captureKeepIds: Array.isArray(ids) ? ids : [] })
    },

    addShape(shapeData) {
      const shape = newShapeOn(get(), shapeData)
      const id = shape.id
      // A shape added inside a group refits it; an undo bringing back a
      // group's member brings back the group around it.
      set(state => applyShapeRestores(state, [shape]))
      return id
    },

    /**
     * Put shapes back exactly as given (an undo restoring snapshots), then
     * settle the groups around them. `view` is the selection and open group to
     * put back too; it is left alone when the person is on another page by now.
     */
    restoreShapes(shapeList, view = null) {
      set(state => applyShapeRestores(state, shapeList || []))
      if (!view || view.pageId !== get().currentPageId) return
      get().setSelection(view.selectedIds)
      get().setActiveGroupId(view.activeGroupId)
    },

    updateShape(id, updates) {
      set(state => applyShapePatches(state, [{ ...updates, id }]))
    },

    updateShapes(updates) {
      set(state => applyShapePatches(state, updates))
    },

    deleteShape(id) {
      set(state => applyShapeDeletes(state, [id]))
    },

    deleteShapes(ids) {
      set(state => applyShapeDeletes(state, ids || []))
    },

    /**
     * The person deletes `ids`: everything inside a deleted frame or group goes
     * too, by the rule Em's delete uses, and a locked item inside stays on the
     * board, set free. deleteShapes above takes away just the ids it is given
     * (and what a group holds). Returns what was taken, for restoreDeleted:
     * the shapes that went, and the step from the board before to the board
     * after, which also has what changed on the shapes that stayed.
     */
    deleteWithContents(ids) {
      const { shapes, editingId } = get()
      const going = withItemsInside(get(), ids)
      set(state => applyShapeDeletes({ ...state, shapes: lockedSetFree(state.shapes, going) }, going))
      // Nobody can still be writing in an item that went with its frame.
      if (going.includes(editingId) && !ids.includes(editingId)) get().setEditingId(null)
      return { shapes: going.map(id => shapes[id]).filter(Boolean), step: fieldStep(shapes, get().shapes) }
    },

    /**
     * Undo of deleteWithContents: what went comes back as it was, and so does
     * every field the delete changed on a shape that stayed: the parent and the
     * place in the stack of a locked item that was set free, the box of a group
     * that lost an item. `view` as in restoreShapes.
     */
    restoreDeleted(taken, view = null) {
      const shapes = fieldStepper(taken.step).back(get().shapes)
      get().restoreShapes(taken.shapes, view)
      // restoreShapes measures the groups anew, which can give one another box than it had.
      set({ shapes })
    },

    /**
     * Change the shapes by a board rule (board in, next board out) as one undo
     * step of the person's. Undo and redo put back only the fields the rule
     * changed, so writing or a picture that landed on those shapes afterwards
     * is kept. The selection is left alone.
     */
    applyBoardRule(label, rule) {
      const before = get().shapes
      set(state => ({ shapes: rule(state).shapes }))
      const step = fieldStep(before, get().shapes)
      if (!step) return
      const { back, on } = fieldStepper(step)
      history.push({
        label,
        apply: () => set(state => ({ shapes: on(state.shapes) })),
        revert: () => set(state => ({ shapes: back(state.shapes) })),
      })
    },

    // ── Groups ────────────────────────────────────────────────────────────────

    /** Drill into a group (or null to leave it). Ignores ids that are not groups. */
    setActiveGroupId(id) {
      set({ activeGroupId: id != null && isGroup(get().shapes[id]) ? id : null })
    },

    /**
     * Group shapes on the current page as one undo step. Mind-map nodes bring
     * their whole map; bound arrows between members join. Keeps a parent all
     * members share (grouping inside a frame stays inside it). Returns the new
     * group id, or null when fewer than two items would be grouped.
     * @param {string[]} ids
     * @param {{ id?: string, label?: string }} [opts]
     */
    groupShapes(ids, opts = {}) {
      const plan = planGroupShapes(get(), ids, opts || {})
      if (!plan) return null
      recordShapesStep(get, set, 'Group shapes', () => set(state => applyGroupPlan(state, plan)))
      return plan.groupId
    },

    /**
     * Take groups apart as one undo step. A member id stands for the group
     * around it. Returns the promoted child ids (now selected).
     * @param {string[]} ids
     */
    ungroupShapes(ids) {
      const { shapes, activeGroupId } = get()
      const targets = [...new Set((ids || []).map(id => ungroupTargetFor(shapes, id, activeGroupId)).filter(Boolean))]
      if (!targets.length) return []
      let promotedIds = []
      recordShapesStep(get, set, 'Ungroup shapes', () => set(state => {
        const out = applyUngroup(state, targets)
        promotedIds = out.promotedIds
        return out.patch
      }))
      return promotedIds
    },

    // ── Z-order ───────────────────────────────────────────────────────────────

    bringToFront(ids) {
      set(state => ({ shapes: shapesBroughtToFront(state, ids) }))
    },

    // ── Selection ─────────────────────────────────────────────────────────────

    setSelection(ids) {
      const idSet = new Set(ids)
      const { imageFramingShapeId } = get()
      if (
        imageFramingShapeId != null
        && (idSet.size !== 1 || !idSet.has(imageFramingShapeId))
      ) {
        commitImageFramingWorldToLegacy(get, imageFramingShapeId)
      }
      let framing = imageFramingShapeId
      if (framing != null && (idSet.size !== 1 || !idSet.has(framing))) {
        framing = null
      }
      set({ selectedIds: idSet, imageFramingShapeId: framing })
    },

    addToSelection(id) {
      const { imageFramingShapeId, selectedIds } = get()
      if (imageFramingShapeId != null) {
        const preview = new Set(selectedIds)
        preview.add(id)
        if (preview.size > 1) {
          commitImageFramingWorldToLegacy(get, imageFramingShapeId)
        }
      }
      set(state => {
        const sel = new Set(state.selectedIds)
        sel.add(id)
        let framing = state.imageFramingShapeId
        if (framing != null && sel.size > 1) framing = null
        return { selectedIds: sel, imageFramingShapeId: framing }
      })
    },

    removeFromSelection(id) {
      const { imageFramingShapeId, selectedIds } = get()
      if (imageFramingShapeId != null) {
        const preview = new Set(selectedIds)
        preview.delete(id)
        if (preview.size !== 1 || !preview.has(imageFramingShapeId)) {
          commitImageFramingWorldToLegacy(get, imageFramingShapeId)
        }
      }
      set(state => {
        const sel = new Set(state.selectedIds)
        sel.delete(id)
        let framing = state.imageFramingShapeId
        if (framing != null && (sel.size !== 1 || !sel.has(framing))) {
          framing = null
        }
        return { selectedIds: sel, imageFramingShapeId: framing }
      })
    },

    clearSelection() {
      commitImageFramingWorldToLegacy(get, get().imageFramingShapeId)
      set({ selectedIds: new Set(), imageFramingShapeId: null })
    },

    setImageFramingShapeId(shapeId) {
      const prev = get().imageFramingShapeId
      if (shapeId == null && prev != null) {
        commitImageFramingWorldToLegacy(get, prev)
      }
      set({ imageFramingShapeId: shapeId })
    },

    setEditingId(id) {
      if (id != null && get().shapes[id]?.locked) return
      armTypeAhead(id)
      set({ editingId: id, editingIntent: null })
    },

    /**
     * Open editor from a double-click: sets editingId + pointer intent atomically.
     * Use setEditingId() for keyboard / menu paths (no caret placement).
     */
    beginEditingFromPointer(shapeId, { clientX, clientY, isDoubleClick }) {
      if (shapeId != null && get().shapes[shapeId]?.locked) return
      set({
        editingId: shapeId,
        editingIntent: {
          shapeId,
          clientX,
          clientY,
          isDoubleClick: !!isDoubleClick,
        },
      })
    },

    // ── Camera ────────────────────────────────────────────────────────────────

    setCamera(camera) {
      // Camera overrides must cancel in-flight pinch lerp; otherwise the next
      // zoomCamera tick accumulates from a stale pendingZoomTarget.
      cancelSmoothZoom()
      const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, camera.z ?? get().camera.z))
      set({ camera: { x: camera.x ?? get().camera.x, y: camera.y ?? get().camera.y, z } })
    },

    panCamera(dx, dy) {
      cancelSmoothZoom()
      cancelCameraAnim()
      const { camera } = get()
      set({ camera: { ...camera, x: camera.x + dx, y: camera.y + dy } })
    },

    zoomCamera(delta, deltaMode, screenOrigin, viewportW, viewportH) {
      cancelCameraAnim()
      // Accumulate against the pending pinch target, not the lagging displayed
      // camera. Trackpad pinch fires many wheel events per frame; basing each
      // tick on the interpolated camera made zoom feel sluggish and drifted the
      // point under the cursor.
      const camera = get().camera
      const base = pendingZoomTarget ?? camera

      // Normalise by deltaMode so mouse wheel (line mode) and trackpad (pixel mode)
      // both feel consistent. Pixel mode = 1, Line mode = 15px/line, Page = 300px.
      const normDelta = deltaMode === 1 ? delta * 15
        : deltaMode === 2 ? delta * 300
        : delta

      // Pinch / Cmd-wheel / Ctrl-wheel — tuned for trackpad pinch distance-to-zoom.
      const SENSITIVITY = 0.0095
      const raw = -normDelta * SENSITIVITY
      const capped = Math.max(-0.22, Math.min(0.22, raw))
      const factor = Math.exp(capped)

      const newZ = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, base.z * factor))
      if (Math.abs(newZ - base.z) < 1e-9) return

      const ox = screenOrigin?.x ?? viewportW / 2
      const oy = screenOrigin?.y ?? viewportH / 2
      const px = ox / base.z - base.x
      const py = oy / base.z - base.y
      const nx = ox / newZ - px
      const ny = oy / newZ - py
      pendingZoomTarget = { x: nx, y: ny, z: newZ }
      if (!smoothZoomRaf) {
        smoothZoomRaf = requestAnimationFrame(() => runSmoothZoomFrame(get, set))
      }
    },

    setZoom(z, viewportW, viewportH) {
      cancelSmoothZoom()
      const { camera } = get()
      const newZ = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z))
      // Keep the viewport center fixed when changing zoom
      const cx = viewportW / 2 / newZ - viewportW / 2 / camera.z + camera.x
      const cy = viewportH / 2 / newZ - viewportH / 2 / camera.z + camera.y  // was camera.y (bug)
      set({ camera: { x: cx, y: cy, z: newZ } })
    },

    /**
     * Zoom in or out by one preset step (animated), toward pointer or viewport center.
     * direction: -1 = zoom in, +1 = zoom out (same as keyboard shortcuts)
     *
     * Successive steps accumulate on `pendingZoomTarget` (same idea as pinch
     * `zoomCamera`) so key-repeat / rapid presses compound toward the intended
     * end zoom instead of restarting from a mid-lerp camera.
     */
    animatedZoomStep(direction, screenOriginX, screenOriginY, viewportW, viewportH) {
      // Interrupt pinch lerp rAF but keep pendingZoomTarget as the base.
      if (smoothZoomRaf) {
        cancelAnimationFrame(smoothZoomRaf)
        smoothZoomRaf = null
      }
      const camera = get().camera
      const base = pendingZoomTarget ?? camera
      const newZ = nextZoomByStep(base.z, direction)
      if (Math.abs(newZ - base.z) < 1e-9) return
      const ox = screenOriginX ?? viewportW / 2
      const oy = screenOriginY ?? viewportH / 2
      const px = ox / base.z - base.x
      const py = oy / base.z - base.y
      const nx = ox / newZ - px
      const ny = oy / newZ - py
      const target = { x: nx, y: ny, z: newZ }
      pendingZoomTarget = target
      get().animateCameraTo(
        target,
        CAMERA_MS_ZOOM_STEP,
        { fixedScreenAnchor: { ox, oy }, accumulatePending: true }
      )
    },

    /**
     * Double-tap zoom-in: jump to the next meaningful stop (25% → 100% → 200%),
     * anchored at a screen point. No-op at/above 200%.
     */
    animatedZoomToNextDoubleTapStop(screenOriginX, screenOriginY, viewportW, viewportH) {
      cancelSmoothZoom()
      const { camera } = get()
      const newZ = nextDoubleTapZoom(camera.z)
      if (newZ == null || Math.abs(newZ - camera.z) < 1e-9) return
      const ox = screenOriginX ?? viewportW / 2
      const oy = screenOriginY ?? viewportH / 2
      const px = ox / camera.z - camera.x
      const py = oy / camera.z - camera.y
      const nx = ox / newZ - px
      const ny = oy / newZ - py
      get().animateCameraTo(
        { x: nx, y: ny, z: newZ },
        CAMERA_MS_ZOOM_PRESET,
        { fixedScreenAnchor: { ox, oy } }
      )
    },

    /**
     * Animate to an exact zoom factor (preset), keeping viewport center fixed.
     */
    zoomToPreset(targetZ, viewportW = canvasW(), viewportH = canvasH()) {
      cancelSmoothZoom()
      const { camera } = get()
      const newZ = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetZ))
      if (Math.abs(newZ - camera.z) < 1e-9) return
      const ox = viewportW / 2
      const oy = viewportH / 2
      const px = ox / camera.z - camera.x
      const py = oy / camera.z - camera.y
      const nx = ox / newZ - px
      const ny = oy / newZ - py
      get().animateCameraTo(
        { x: nx, y: ny, z: newZ },
        CAMERA_MS_ZOOM_PRESET,
        { fixedScreenAnchor: { ox, oy } }
      )
    },

    /**
     * Cinematic camera: visit each shape id in sequence with a smooth
     * pan+zoom to frame it, holding briefly between each.
     *
     * @param {string[]} ids          Shape IDs to visit in order
     * @param {object}   options
     * @param {number}   options.holdMs      How long to linger on each shape (default 1200ms)
     * @param {number}   options.transitionMs Camera move duration (default 750ms)
     * @param {number}   options.targetZoom   Zoom level to arrive at for each shape (default 1.2)
     * @param {number}   options.padding      Padding around shape in px (default 120)
     * @param {Function} options.onVisit      Called with (id, index) as each shape is reached
     * @param {object}   options.viewport     Human-visible screen rect, relative to the canvas
     * @returns {Function} cancel — call to abort mid-sequence
     */
    narrateShapes(ids, {
      holdMs = 1200,
      transitionMs = 750,
      targetZoom,
      padding = 120,
      onVisit,
      viewport,
    } = {}) {
      if (!ids.length) return () => {}
      let cancelled = false
      const cancel = () => { cancelled = true }

      ;(async () => {
        for (let i = 0; i < ids.length; i++) {
          if (cancelled) return
          const shape = get().shapes[ids[i]]
          if (!shape) continue

          const vw = canvasW()
          const vh = canvasH()
          const visible = viewport || { x: 0, y: 0, w: vw, h: vh }

          // Compute zoom to fit shape with padding
          const zFit = Math.min(
            (visible.w - padding * 2) / shape.w,
            (visible.h - padding * 2) / shape.h,
            targetZoom ?? 1.4
          )
          const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zFit))

          // Center of shape in page coords
          const pcx = shape.x + shape.w / 2
          const pcy = shape.y + shape.h / 2

          // Camera offset to put the shape center at screen center
          const nx = (visible.x + visible.w / 2) / z - pcx
          const ny = (visible.y + visible.h / 2) / z - pcy

          animateToViewportRect(get, vw, vh, nx, ny, z, transitionMs)
          onVisit?.(ids[i], i)

          // Wait for transition + hold
          await new Promise(r => setTimeout(r, transitionMs + holdMs))
        }
      })()

      return cancel
    },

    // ── Tool ─────────────────────────────────────────────────────────────────

    setCurrentTool(tool) {
      set({ currentTool: tool, selectedIds: new Set() })
    },

    getToolStyle(tool) {
      const style = get().toolStyles?.[tool]
      return style ? { ...style } : null
    },

    /**
     * Settings → Canvas changed (or loaded): new items start from these
     * styles. `patches` is from toolStylesFromCanvasDefaults. Replaces the
     * session's carried-over styles, since the person just said what they want.
     */
    applyCanvasDefaults(patches, { keepChanged = false } = {}) {
      const before = cloneToolStyles()
      userToolStyles = patches && typeof patches === 'object' ? patches : {}
      const next = cloneToolStyles()
      // First load: a style the person already changed on the board while the
      // defaults were on their way stays.
      if (keepChanged) {
        for (const [tool, style] of Object.entries(get().toolStyles || {})) {
          for (const [key, value] of Object.entries(style || {})) {
            if (before[tool]?.[key] !== value) next[tool] = { ...next[tool], [key]: value }
          }
        }
      }
      set({ toolStyles: next })
    },

    setToolStyle(tool, patch) {
      if (!tool || !patch || typeof patch !== 'object') return
      set(state => {
        const prev = state.toolStyles?.[tool] ?? {}
        return {
          toolStyles: {
            ...state.toolStyles,
            [tool]: { ...prev, ...patch },
          },
        }
      })
    },

    // ── Queries (non-reactive helpers) ────────────────────────────────────────

    getCurrentPageShapes() {
      const { shapes, currentPageId } = get()
      return Object.values(shapes)
        .filter(s => s.pageId === currentPageId)
        .sort((a, b) => a.zIndex - b.zIndex)
    },

    getShape(id) {
      return get().shapes[id] ?? null
    },

    getSelectedShapes() {
      const { shapes, selectedIds } = get()
      return [...selectedIds].map(id => shapes[id]).filter(Boolean)
    },

    updatePointerIntent({ clientX, clientY, kind = 'move', hoveredShapeId = null, at = Date.now() } = {}) {
      if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return
      const { camera, shapes } = get()
      const page = {
        x: clientX / camera.z - camera.x,
        y: clientY / camera.z - camera.y,
        t: at,
      }
      const hoveredShape = hoveredShapeId ? shapes[hoveredShapeId] : null
      const focusRegion = hoveredShape
        ? {
            x: hoveredShape.x,
            y: hoveredShape.y,
            w: hoveredShape.w,
            h: hoveredShape.h,
            sourceShapeId: hoveredShape.id,
            t: at,
          }
        : { x: page.x - 80, y: page.y - 80, w: 160, h: 160, t: at }

      pointerIntentState.cursorPage = page
      if (kind === 'down') pointerIntentState.lastClickPage = page
      pointerIntentState.focusRegion = focusRegion
    },

    getPointerIntent(now = Date.now()) {
      const pointerIntent = pointerIntentState
      const age = (point) => point ? { x: point.x, y: point.y, tAgeMs: Math.max(0, Math.round(now - (point.t || now))) } : null
      const region = pointerIntent.focusRegion
        ? {
            x: pointerIntent.focusRegion.x,
            y: pointerIntent.focusRegion.y,
            w: pointerIntent.focusRegion.w,
            h: pointerIntent.focusRegion.h,
            width: pointerIntent.focusRegion.w,
            height: pointerIntent.focusRegion.h,
            ...(pointerIntent.focusRegion.sourceShapeId ? { sourceShapeId: pointerIntent.focusRegion.sourceShapeId } : {}),
            tAgeMs: Math.max(0, Math.round(now - (pointerIntent.focusRegion.t || now))),
          }
        : null
      return {
        cursorPage: age(pointerIntent.cursorPage),
        lastClickPage: age(pointerIntent.lastClickPage),
        focusRegion: region,
      }
    },

    getViewport(viewportW = canvasW(), viewportH = canvasH()) {
      const { camera } = get()
      return {
        x: -camera.x,
        y: -camera.y,
        w: viewportW / camera.z,
        h: viewportH / camera.z,
      }
    },

    getViewportCenter(viewportW = canvasW(), viewportH = canvasH()) {
      const vp = get().getViewport(viewportW, viewportH)
      return { x: vp.x + vp.w / 2, y: vp.y + vp.h / 2 }
    },

    getShapeBounds(id) {
      const shape = get().shapes[id]
      if (!shape) return null
      const { x, y, w, h } = shape
      return {
        x, y, w, h,
        width: w, height: h,
        maxX: x + w, maxY: y + h,
        minX: x, minY: y,
      }
    },

    /** Returns all shapes whose parentId === frameId, sorted by zIndex */
    getFrameChildren(frameId) {
      const { shapes } = get()
      return Object.values(shapes)
        .filter(s => s.parentId === frameId)
        .sort((a, b) => a.zIndex - b.zIndex)
    },

    /** Every shape inside a frame or group, through nested frames and groups (moves carry them all). */
    getFrameDescendants(frameId) {
      return containerDescendants(get().shapes, frameId)
    },

    /** Every shape inside a frame or group, through nested frames and groups. */
    getContainerDescendants(containerId) {
      return containerDescendants(get().shapes, containerId)
    },

    /** Set or clear the parentId for a shape. */
    setParent(shapeId, parentId) {
      // Flat z-order: adopting/ejecting must NOT change zIndex. The shape keeps
      // its true page-level stacking, so a shape dropped onto content in front
      // of a frame stays in front when it becomes that frame's child. Leaving a
      // group can dissolve it (fewer than two members left).
      set(state => applyShapePatches(state, [{ id: shapeId, parentId: parentId ?? null }]))
    },

    getAllShapeBounds() {
      const shapes = get().getCurrentPageShapes()
      if (!shapes.length) return null
      const all = get().shapes
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (const s of shapes) {
        const b = fitBox(s, all)
        minX = Math.min(minX, b.x)
        minY = Math.min(minY, b.y)
        maxX = Math.max(maxX, b.x + b.w)
        maxY = Math.max(maxY, b.y + b.h)
      }
      return { x: minX, y: minY, w: maxX - minX, h: maxY - minY, width: maxX - minX, height: maxY - minY }
    },

    getPages() {
      return Object.values(get().pages).sort((a, b) => a.index - b.index)
    },

    // ── Camera Animation ──────────────────────────────────────────────────────

    /**
     * Animate camera to `{cx, cy, z}` using viewport-rect interpolation — the
     * geometrically correct path for combined pan+zoom (no bow or swing).
     * @param {number} cx  - target camera.x
     * @param {number} cy  - target camera.y
     * @param {number} z   - target camera.z
     * @param {number} [duration]
     * @param {number} [viewportW]
     * @param {number} [viewportH]
     */
    animateToViewportRect(cx, cy, z, duration = CAMERA_MS_DEFAULT, viewportW = canvasW(), viewportH = canvasH()) {
      animateToViewportRect(get, viewportW, viewportH, cx, cy, z, duration)
    },

    /**
     * @param {{ x: number, y: number, z: number }} target
     * @param {number} [duration]
     * @param {{
     *   fixedScreenAnchor?: { ox: number, oy: number },
     *   accumulatePending?: boolean,
     * }} [options]
     *   When `fixedScreenAnchor` is set (screen px of zoom pivot), interpolate `z` with easing
     *   and derive `x,y` so that world point under (ox,oy) stays fixed — avoids the “bow” arc
     *   from lerping x,y,z independently.
     *   When `accumulatePending` is set, the end camera is `pendingZoomTarget` and a second
     *   call retargets the in-flight ease instead of cancelling it (keyboard step zoom).
     */
    animateCameraTo({ x, y, z }, duration = CAMERA_MS_DEFAULT, options = {}) {
      const { fixedScreenAnchor, accumulatePending = false } = options

      if (!accumulatePending) {
        cancelSmoothZoom()
      }

      // Keyboard step zoom: keep the original ease start; chase the latest pending end.
      if (accumulatePending && cameraAnimRaf && cameraAnimMeta?.accumulatePending) {
        cameraAnimMeta.end = { x, y, z }
        if (fixedScreenAnchor) cameraAnimMeta.fixedScreenAnchor = fixedScreenAnchor
        const now = performance.now()
        const elapsed = Math.max(0, now - cameraAnimMeta.startTime)
        cameraAnimMeta.duration = elapsed + duration
        return
      }

      cancelCameraAnim()
      if (!(duration > 0)) {
        get().setCamera({ x, y, z })
        return
      }
      const start = get().camera
      const startTime = performance.now()
      let worldPx
      let worldPy
      if (fixedScreenAnchor) {
        const { ox, oy } = fixedScreenAnchor
        worldPx = ox / start.z - start.x
        worldPy = oy / start.z - start.y
      }
      cameraAnimMeta = {
        accumulatePending,
        start,
        startTime,
        duration,
        fixedScreenAnchor: fixedScreenAnchor || null,
        worldPx,
        worldPy,
        end: { x, y, z },
      }
      const animate = (now) => {
        const meta = cameraAnimMeta
        if (!meta) {
          cameraAnimRaf = null
          return
        }
        const end = meta.accumulatePending && pendingZoomTarget
          ? pendingZoomTarget
          : meta.end
        const elapsed = Math.max(0, now - meta.startTime)
        const t = Math.min(elapsed / meta.duration, 1)
        const ease = 1 - Math.pow(1 - t, 3) // cubic ease-out
        let nx
        let ny
        let nz
        if (meta.fixedScreenAnchor) {
          const { ox, oy } = meta.fixedScreenAnchor
          nz = meta.start.z + (end.z - meta.start.z) * ease
          nx = ox / nz - meta.worldPx
          ny = oy / nz - meta.worldPy
        } else {
          nx = meta.start.x + (end.x - meta.start.x) * ease
          ny = meta.start.y + (end.y - meta.start.y) * ease
          nz = meta.start.z + (end.z - meta.start.z) * ease
        }
        if (meta.accumulatePending) {
          // setCamera clears pendingZoomTarget — write camera directly while accumulating.
          const zClamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nz))
          set({ camera: { x: nx, y: ny, z: zClamped } })
        } else {
          get().setCamera({ x: nx, y: ny, z: nz })
        }
        if (t < 1) {
          cameraAnimRaf = requestAnimationFrame(animate)
        } else {
          cameraAnimRaf = null
          cameraAnimMeta = null
          if (meta.accumulatePending) {
            const final = pendingZoomTarget ?? end
            pendingZoomTarget = null
            const zClamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, final.z))
            set({ camera: { x: final.x, y: final.y, z: zClamped } })
          }
        }
      }
      cameraAnimRaf = requestAnimationFrame(animate)
    },

    zoomToFit(viewportW = canvasW(), viewportH = canvasH(), padding = 60) {
      const bounds = get().getAllShapeBounds()
      if (!bounds) return
      const scaleX = (viewportW - padding * 2) / bounds.w
      const scaleY = (viewportH - padding * 2) / bounds.h
      const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.min(scaleX, scaleY)))
      const cx = (viewportW / 2 - (bounds.x + bounds.w / 2) * z) / z
      const cy = (viewportH / 2 - (bounds.y + bounds.h / 2) * z) / z
      animateToViewportRect(get, viewportW, viewportH, cx, cy, z, CAMERA_MS_FIT)
    },

    zoomToShapes(ids, viewportW = canvasW(), viewportH = canvasH(), padding = 80) {
      if (!ids.length) return
      const { shapes } = get()
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (const id of ids) {
        const s = shapes[id]
        if (!s) continue
        const b = fitBox(s, shapes)
        minX = Math.min(minX, b.x)
        minY = Math.min(minY, b.y)
        maxX = Math.max(maxX, b.x + b.w)
        maxY = Math.max(maxY, b.y + b.h)
      }
      const w = maxX - minX
      const h = maxY - minY
      const scaleX = (viewportW - padding * 2) / w
      const scaleY = (viewportH - padding * 2) / h
      // Cap zoom at 1.5 for single-shape focus — prevents over-zoom on tiny shapes
      const maxZ = ids.length === 1 ? Math.min(1.5, MAX_ZOOM) : MAX_ZOOM
      const z = Math.max(MIN_ZOOM, Math.min(maxZ, Math.min(scaleX, scaleY)))
      const cx = (viewportW / 2 - (minX + w / 2) * z) / z
      const cy = (viewportH / 2 - (minY + h / 2) * z) / z
      animateToViewportRect(get, viewportW, viewportH, cx, cy, z, CAMERA_MS_FIT)
    },

    centerOnPoint(x, y, viewportW = canvasW(), viewportH = canvasH(), duration = 375) {
      const { camera } = get()
      const nx = viewportW / 2 / camera.z - x
      const ny = viewportH / 2 / camera.z - y
      get().animateCameraTo({ x: nx, y: ny, z: camera.z }, duration)
    },

    // ── Persistence ───────────────────────────────────────────────────────────

    getSnapshot() {
      const { shapes, pages, currentPageId, camera } = get()
      return { version: 2, shapes, pages, currentPageId, camera }
    },

    loadSnapshot(snapshot) {
      if (!snapshot || (snapshot.version !== 1 && snapshot.version !== 2)) return
      cancelSmoothZoom()
      cancelCameraAnim()
      forgetGroupMemory()
      pointerIntentState = emptyPointerIntent()
      const shapes = Object.fromEntries(Object.entries(snapshot.shapes ?? {}).map(([id, shape]) => {
        if (shape?.type !== 'computed') return [id, shape]
        return [id, {
          ...shape,
          props: createDefaultComputedProps(shape.props),
          meta: createDefaultComputedMeta(shape.meta),
        }]
      }))
      set({
        shapes,
        pages: snapshot.pages ?? { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
        currentPageId: snapshot.currentPageId ?? 'page-1',
        selectedIds: new Set(),
        camera: snapshot.camera ?? { x: 0, y: 0, z: 1 },
        editingId: null,
        editingIntent: null,
        imageFramingShapeId: null,
        activeGroupId: null,
      })
    },

    // ── Reset ─────────────────────────────────────────────────────────────────

    reset() {
      cancelSmoothZoom()
      cancelCameraAnim()
      forgetGroupMemory()
      pointerIntentState = emptyPointerIntent()
      set({
        shapes: {},
        pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
        currentPageId: 'page-1',
        camera: { x: 0, y: 0, z: 1 },
        selectedIds: new Set(),
        currentTool: 'select',
        toolStyles: cloneToolStyles(),
        editingId: null,
        editingIntent: null,
        imageFramingShapeId: null,
        activeGroupId: null,
      })
    },
  }))
)

// ── Geometry helpers ──────────────────────────────────────────────────────────

/**
 * Convert a grid address (e.g. "D-3") to page pixel coordinates (top-left of cell).
 */
export function gridAddressToPixels(address) {
  const match = address?.match(/^([A-L])-(\d{1,2})$/)
  if (!match) return { x: 0, y: 0 }
  const col = match[1].charCodeAt(0) - 65
  const row = parseInt(match[2], 10) - 1
  return { x: col * CELL_SIZE, y: row * CELL_SIZE }
}

/**
 * Get the center pixel of a grid cell.
 */
export function gridCellCenter(address) {
  const { x, y } = gridAddressToPixels(address)
  return { x: x + CELL_SIZE / 2, y: y + CELL_SIZE / 2 }
}

/**
 * Check if two bounding boxes intersect (for box-select hit testing).
 */
export function boxesIntersect(a, b) {
  return !(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y)
}

/**
 * Check if point (px, py) is inside box.
 */
export function pointInBox(px, py, box) {
  return px >= box.x && px <= box.x + box.w && py >= box.y && py <= box.y + box.h
}

/**
 * Clamp number between min and max.
 */
export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}
