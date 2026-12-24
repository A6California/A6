/**
 * View navigation, PNG capture and text-search selection.
 */
import {
  centerPointInVisibleCanvas,
  framePageBoundsInVisibleCanvas,
  frameShapeIdsInVisibleCanvas,
  getVisibleCanvasPageBounds,
  getVisibleCanvasScreenBounds,
} from '../museVisibleViewport.js'
import { captureShapeIds, uniqueIds } from './shapeHistory.js'

function richTextPlainText(value) {
  if (Array.isArray(value)) return value.map(richTextPlainText).join(' ')
  if (!value || typeof value !== 'object') return ''
  return [
    typeof value.text === 'string' ? value.text : '',
    ...Object.entries(value)
      .filter(([key]) => key !== 'text')
      .map(([, child]) => richTextPlainText(child)),
  ].join(' ')
}

function searchableShapeText(shape) {
  const props = shape?.props || {}
  return [
    props.text,
    props.content,
    props.title,
    props.label,
    props.alt,
    props.name,
    props.htmlContent,
    shape?.meta?.visualSummary,
    richTextPlainText(props.richText),
  ]
    .filter(value => typeof value === 'string' && value)
    .join(' ')
    .replace(/<[^>]+>/g, ' ')
    .toLowerCase()
}

/** Why a capture drew no picture, in the words the caller reads. */
function captureFailure(shapeIds, capture) {
  const c = capture || {}
  return {
    action: 'capture_shapes_as_png',
    success: false,
    shapeIds,
    code: c.code || 'png_capture_failed',
    stage: c.stage || 'capture',
    retryable: c.retryable === true,
    externalImageCount: c.externalImageCount,
    failedImageCount: c.failedImageCount,
    error: c.error || 'Unable to capture shapes as PNG',
  }
}

/** capture_shapes_as_png: a picture of some items, for Em's glance and review. */
export async function captureShapesAction(editor, params) {
  const shapeIds = uniqueIds(
    captureShapeIds(editor, params?.shapeIds || params?.ids || params?.targets || [params?.frameId].filter(Boolean))
  )
  if (!shapeIds.length) {
    return { action: 'capture_shapes_as_png', success: false, error: 'No shape ids provided for capture' }
  }
  const { captureShapesAsPngDataUrl } = await import('../../canvas-engine/export/pngExporter.js')
  const capture = await captureShapesAsPngDataUrl(shapeIds, {
    scale: params?.scale,
    minScale: params?.minScale,
    maxChars: params?.maxChars,
  })
  if (!capture?.dataUrl) return captureFailure(shapeIds, capture)
  return {
    action: 'capture_shapes_as_png',
    success: true,
    shapeIds,
    dataUrl: capture.dataUrl,
    width: capture.width,
    height: capture.height,
    scale: capture.scale,
    source: capture.source,
    inlinedImageCount: capture.inlinedImageCount || 0,
  }
}

/** Every item on the page, as one box, or null on an empty page. */
function pageContentBounds(editor) {
  const direct = editor.getContentBounds?.()
  if (direct) return direct
  const rects = (editor.getCurrentPageShapes?.() || [])
    .map(shape => editor.getShapePageBounds?.(shape.id))
    .filter(Boolean)
  if (!rects.length) return null
  const left = Math.min(...rects.map(rect => rect.x))
  const top = Math.min(...rects.map(rect => rect.y))
  const right = Math.max(...rects.map(rect => rect.x + (rect.w ?? rect.width ?? 0)))
  const bottom = Math.max(...rects.map(rect => rect.y + (rect.h ?? rect.height ?? 0)))
  return { x: left, y: top, w: right - left, h: bottom - top }
}

/** The helpers every navigate operation answers with. */
function navigateContext(editor, op, opts) {
  const success = (details = {}) => ({ action: 'navigate', operation: op, success: true, ...details })
  const failure = error => ({ action: 'navigate', operation: op, success: false, error })
  const frameBounds = (bounds, options = {}) => {
    const handoff = framePageBoundsInVisibleCanvas(editor, bounds, options)
    return handoff.framed ? success({ visualHandoff: handoff }) : failure('Unable to frame the requested canvas area')
  }
  const changeZoom = (targetZoom) => {
    const camera = editor.getCamera?.()
    const viewport = getVisibleCanvasPageBounds(editor)
    if (!camera || !viewport) return failure('Canvas camera is unavailable')
    const point = {
      x: viewport.x + viewport.w / 2,
      y: viewport.y + viewport.h / 2,
    }
    const centered = centerPointInVisibleCanvas(editor, point, { zoom: targetZoom })
    return centered.centered
      ? success({ camera: centered.camera })
      : failure('Unable to zoom the visible canvas')
  }
  return {
    editor,
    opts,
    success,
    failure,
    frameBounds,
    changeZoom,
    selectedIds: () => editor.getSelectedShapeIds?.() || [],
    contentBounds: () => pageContentBounds(editor),
    currentZoom: () => editor.getCamera?.()?.z || editor.getZoomLevel?.() || 1,
  }
}

/** Frame the selected items, or say there are none. */
function navigateToSelection(n) {
  const ids = n.selectedIds()
  if (!ids.length) return n.failure('No shapes selected')
  const handoff = frameShapeIdsInVisibleCanvas(n.editor, ids, { force: true })
  return handoff.framed ? n.success({ visualHandoff: handoff }) : n.failure('Unable to frame the selection')
}

function navigateFit(n) {
  if (n.opts.target === 'selection') return navigateToSelection(n)
  return n.frameBounds(n.contentBounds())
}

function navigateZoom(n) {
  const { opts } = n
  if (opts.direction === 'in') return n.changeZoom(n.currentZoom() * 1.25)
  if (opts.direction === 'out') return n.changeZoom(n.currentZoom() / 1.25)
  if (Number.isFinite(opts.level)) return n.changeZoom(opts.level)
  return n.failure('Zoom requires a direction or level')
}

function navigatePan(n) {
  const { editor, opts } = n
  const camera = editor.getCamera?.()
  if (!camera || typeof editor.setCamera !== 'function') return n.failure('Canvas camera is unavailable')
  if (!Number.isFinite(opts.dx) && !Number.isFinite(opts.dy)) {
    return n.failure('Pan requires a numeric dx or dy')
  }
  const dx = Number.isFinite(opts.dx) ? opts.dx : 0
  const dy = Number.isFinite(opts.dy) ? opts.dy : 0
  if (dx === 0 && dy === 0) return n.failure('Pan delta must move the camera')
  const next = { x: camera.x + dx, y: camera.y + dy, z: camera.z }
  editor.setCamera(next, { animation: { duration: 400 } })
  return n.success({ camera: next })
}

const shapeIdsOf = opts => (opts.shape_ids || opts.shapeIds || []).filter(id => typeof id === 'string' && id)

/**
 * New work landing: move the view only when the work is out of
 * sight or too small to read, without selecting it. Already in
 * view is a success: the person can see it land.
 */
function navigateFocusGently(n, ids) {
  const { opts } = n
  const all = ids.length ? ids : [opts.shape_id || opts.shapeId].filter(Boolean)
  if (!all.length) return n.failure('Focus requires at least one shape id')
  const handoff = frameShapeIdsInVisibleCanvas(n.editor, all, { force: false, duration: 600 })
  if (handoff.framed || handoff.reason === 'already-visible') return n.success({ focused: all.length, gentle: true, moved: Boolean(handoff.framed), visualHandoff: handoff })
  return n.failure('Unable to frame the new work')
}

function navigateFocus(n) {
  const { editor, opts } = n
  // Multiple ids → frame the whole group (select + zoom-to-selection).
  const ids = shapeIdsOf(opts)
  if (opts.gentle) return navigateFocusGently(n, ids)
  if (ids.length > 1) {
    editor.setSelectedShapes?.(ids)
    const handoff = frameShapeIdsInVisibleCanvas(editor, ids, { force: true })
    return handoff.framed ? n.success({ focused: ids.length, visualHandoff: handoff }) : n.failure('Unable to frame the requested shapes')
  }
  const sid = opts.shape_id || opts.shapeId || ids[0]
  if (sid) {
    const handoff = frameShapeIdsInVisibleCanvas(editor, [sid], { force: true })
    return handoff.framed ? n.success({ focused: 1, visualHandoff: handoff }) : n.failure('Unable to frame the requested shape')
  }
  return n.failure('Focus requires at least one shape id')
}

function navigateCenterOnPoint(n) {
  const centered = centerPointInVisibleCanvas(n.editor, { x: n.opts.x, y: n.opts.y })
  return centered.centered ? n.success({ camera: centered.camera }) : n.failure('Center requires numeric x and y coordinates')
}

function navigateZoomToBounds(n) {
  const { opts } = n
  if (![opts.x, opts.y, opts.width, opts.height].every(Number.isFinite)) {
    return n.failure('Bounds require numeric x, y, width, and height')
  }
  return n.frameBounds({ x: opts.x, y: opts.y, w: opts.width, h: opts.height })
}

// Where a named region sits on the board's content, as fractions across and down.
const CANVAS_REGIONS = Object.freeze({
  'top-left': [0.25, 0.25],
  'top-right': [0.75, 0.25],
  'bottom-left': [0.25, 0.75],
  'bottom-right': [0.75, 0.75],
  center: [0.5, 0.5],
  top: [0.5, 0.25],
  bottom: [0.5, 0.75],
  left: [0.25, 0.5],
  right: [0.75, 0.5],
})

function navigateZoomToRegion(n) {
  const { opts } = n
  const bounds = n.contentBounds()
  if (!bounds) return n.failure('No canvas content is available to locate a region')
  if (Number.isFinite(opts.x) && Number.isFinite(opts.y)) {
    const size = Number.isFinite(opts.size) ? opts.size : 600
    return n.frameBounds({ x: opts.x - size / 2, y: opts.y - size / 2, w: size, h: size })
  }
  const region = String(opts.region || '').toLowerCase()
  const fraction = CANVAS_REGIONS[region]
  if (!fraction) return n.failure(`Unknown canvas region: ${opts.region || '(missing)'}`)
  const width = bounds.w ?? bounds.width
  const height = bounds.h ?? bounds.height
  const size = Number.isFinite(opts.size) ? opts.size : Math.min(600, Math.max(width, height) / 2)
  const x = bounds.x + width * fraction[0]
  const y = bounds.y + height * fraction[1]
  return n.frameBounds({ x: x - size / 2, y: y - size / 2, w: size, h: size })
}

function navigateNarrate(n) {
  const { editor, opts } = n
  const ids = shapeIdsOf(opts)
  if (!ids.length) return n.failure('Narration requires at least one shape id')
  if (typeof editor.narrateShapes !== 'function') return n.failure('Canvas narration is unavailable')
  const validIds = ids.filter(id => editor.getShape?.(id) || editor.getShapePageBounds?.(id))
  if (!validIds.length) return n.failure('None of the requested narration shapes exist')
  const visible = getVisibleCanvasScreenBounds(editor, { paddingPx: 0 })
  const full = editor.getViewportScreenBounds?.()
  if (!visible || !full) return n.failure('Canvas viewport is unavailable')
  const fullX = full.x ?? full.left ?? 0
  const fullY = full.y ?? full.top ?? 0
  editor.narrateShapes(validIds, {
    holdMs: opts.hold_ms,
    transitionMs: opts.transition_ms,
    viewport: {
      x: visible.x - fullX,
      y: visible.y - fullY,
      w: visible.w,
      h: visible.h,
    },
  })
  return n.success({ narrated: validIds.length, requested: ids.length })
}

function navigateSelectByText(n) {
  const { editor, opts } = n
  if (!opts.query) return n.failure('Text selection requires a query')
  const query = String(opts.query).trim().toLowerCase()
  const shapeIds = (editor.getCurrentPageShapes?.() || [])
    .filter(shape => searchableShapeText(shape).includes(query))
    .slice(0, 20)
    .map(shape => shape.id)
  if (!shapeIds.length) return n.failure(`No shapes found matching "${opts.query}"`)
  editor.setSelectedShapes?.(shapeIds)
  const handoff = frameShapeIdsInVisibleCanvas(editor, shapeIds, { force: true })
  return handoff.framed
    ? n.success({ selected: shapeIds.length, visualHandoff: handoff })
    : n.failure('Unable to frame the matching shapes')
}

/**
 * Ephemeral, non-destructive: surface the group Em is referring to as
 * a faint hull on the canvas. ClusterHullLayer listens for this event.
 */
function navigateHighlightGroup(n) {
  const { opts } = n
  const memberIds = opts.shape_ids || opts.shapeIds || []
  if (typeof window !== 'undefined' && memberIds.length) {
    window.dispatchEvent(new CustomEvent('a6:highlight-regions', {
      detail: {
        regions: [{ id: opts.regionId, memberIds, label: opts.label, tone: opts.tone }],
        ttlMs: opts.ttlMs,
      },
    }))
  }
  return n.success({ highlighted: memberIds.length })
}

const NAVIGATIONS = Object.freeze({
  fit: navigateFit,
  zoom_to_fit: navigateFit,
  zoom_to_selection: navigateToSelection,
  zoom: navigateZoom,
  pan: navigatePan,
  zoom_in: n => n.changeZoom(n.currentZoom() * 1.25),
  camera_zoom_in: n => n.changeZoom(n.currentZoom() * 1.25),
  zoom_out: n => n.changeZoom(n.currentZoom() / 1.25),
  camera_zoom_out: n => n.changeZoom(n.currentZoom() / 1.25),
  focus: navigateFocus,
  camera_focus_on_shape: navigateFocus,
  camera_center_on_point: navigateCenterOnPoint,
  camera_zoom_to_bounds: navigateZoomToBounds,
  camera_zoom_to_region: navigateZoomToRegion,
  camera_narrate_shapes: navigateNarrate,
  select_by_text: navigateSelectByText,
  highlight_group: navigateHighlightGroup,
})

/** navigate: move the person's view, or show them something, without changing the board. */
export function navigateAction(editor, params) {
  // V2 sends navigation options at the top level; legacy v1 nests them in
  // `opParams` (and some callers use `params`). Normalize both dialects.
  const nested = params?.opParams || params?.params || {}
  const opts = { ...(params || {}), ...nested }
  const op = params?.operation
  const n = navigateContext(editor, op, opts)
  const run = typeof op === 'string' && Object.hasOwn(NAVIGATIONS, op) ? NAVIGATIONS[op] : null
  if (!run) return n.failure(`Unknown navigate operation: ${op || '(missing)'}`)
  return run(n)
}
