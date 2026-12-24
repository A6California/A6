const DEFAULT_INSET_PX = 24
const EDGE_EPSILON_PX = 3
// A floating panel (the Em panel on /canvas-bench and the floating surface) sits a
// small gap in from the edge; it still covers that edge for placement.
const EDGE_GAP_PX = 32
const MIN_VISIBLE_WIDTH_PX = 160
const MIN_VISIBLE_HEIGHT_PX = 120
const MIN_HANDOFF_SPAN = 0.3

function numberOr(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback
}

function normalizeRect(rect) {
  if (!rect) return null
  const x = numberOr(rect.x ?? rect.left)
  const y = numberOr(rect.y ?? rect.top)
  const w = numberOr(rect.w ?? rect.width, -1)
  const h = numberOr(rect.h ?? rect.height, -1)
  if (w <= 0 || h <= 0) return null
  return { x, y, w, h }
}

function intersect(a, b) {
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.w, b.x + b.w)
  const bottom = Math.min(a.y + a.h, b.y + b.h)
  if (right <= left || bottom <= top) return null
  return { x: left, y: top, w: right - left, h: bottom - top }
}

function insetRect(rect, paddingPx) {
  const maxX = Math.max(0, (rect.w - MIN_VISIBLE_WIDTH_PX) / 2)
  const maxY = Math.max(0, (rect.h - MIN_VISIBLE_HEIGHT_PX) / 2)
  const px = Math.min(Math.max(0, paddingPx), maxX)
  const py = Math.min(Math.max(0, paddingPx), maxY)
  return {
    x: rect.x + px,
    y: rect.y + py,
    w: Math.max(1, rect.w - px * 2),
    h: Math.max(1, rect.h - py * 2),
  }
}

/**
 * Move the left or right edge in when a panel taller than half the canvas
 * sits against that side (within the edge gap).
 */
function shrinkForSideChrome(edges, canvas, overlap) {
  if (overlap.x <= canvas.x + EDGE_GAP_PX) {
    edges.left = Math.max(edges.left, overlap.x + overlap.w)
  } else if (overlap.x + overlap.w >= canvas.x + canvas.w - EDGE_GAP_PX) {
    edges.right = Math.min(edges.right, overlap.x)
  }
}

/**
 * Move the top or bottom edge in when a panel wider than half the canvas
 * sits against that edge (within the edge gap).
 */
function shrinkForTopBottomChrome(edges, canvas, overlap) {
  if (overlap.y <= canvas.y + EDGE_GAP_PX) {
    edges.top = Math.max(edges.top, overlap.y + overlap.h)
  } else if (overlap.y + overlap.h >= canvas.y + canvas.h - EDGE_GAP_PX) {
    edges.bottom = Math.min(edges.bottom, overlap.y)
  }
}

/** Shrink the visible edges for one panel, when it is edge chrome over the canvas. */
function shrinkForOccluder(edges, canvas, candidate) {
  const rect = normalizeRect(candidate)
  const overlap = rect ? intersect(canvas, rect) : null
  if (!overlap) return

  const spansFullWidth = overlap.w >= canvas.w - EDGE_EPSILON_PX
  const spansFullHeight = overlap.h >= canvas.h - EDGE_EPSILON_PX
  const verticalChrome = overlap.h >= canvas.h * 0.5 && !spansFullWidth
  const horizontalChrome = overlap.w >= canvas.w * 0.5 && !spansFullHeight

  if (verticalChrome) shrinkForSideChrome(edges, canvas, overlap)
  if (horizontalChrome) shrinkForTopBottomChrome(edges, canvas, overlap)
}

/**
 * Resolve the portion of the canvas a person can actually see after fixed UI
 * overlays cover its edges. Floating content in the middle is intentionally
 * ignored: only edge-attached chrome changes the working viewport contract.
 */
export function resolveVisibleCanvasScreenBounds(
  canvasBounds,
  occluderBounds = [],
  { paddingPx = DEFAULT_INSET_PX } = {},
) {
  const canvas = normalizeRect(canvasBounds)
  if (!canvas) return null

  const edges = {
    left: canvas.x,
    top: canvas.y,
    right: canvas.x + canvas.w,
    bottom: canvas.y + canvas.h,
  }
  for (const candidate of occluderBounds) shrinkForOccluder(edges, canvas, candidate)
  const { left, top, right, bottom } = edges

  // If transient responsive CSS ever reports a fully covered canvas, retain
  // the physical viewport rather than sending a negative or empty rectangle.
  const visible = right > left && bottom > top
    ? { x: left, y: top, w: right - left, h: bottom - top }
    : canvas

  return insetRect(visible, paddingPx)
}

function visibleOccluderRects(documentRef) {
  if (!documentRef?.querySelectorAll) return []
  return [...documentRef.querySelectorAll(
    '.persistent-sidebar.is-visible, .agent-chat-panel.is-open, .em-panel, .notes-pane.is-open',
  )]
    .map(element => element?.getBoundingClientRect?.())
    .filter(Boolean)
}

function viewportScreenBounds(editor, windowRef) {
  let rawEditorBounds = null
  try {
    rawEditorBounds = editor?.getViewportScreenBounds?.()
  } catch {
    // Some adapter methods read `document` directly. Unit/server contexts do
    // not have one, so use the supplied window dimensions below.
  }
  const fromEditor = normalizeRect(rawEditorBounds)
  if (fromEditor) return fromEditor
  const width = numberOr(windowRef?.innerWidth, 0)
  const height = numberOr(windowRef?.innerHeight, 0)
  return width > 0 && height > 0 ? { x: 0, y: 0, w: width, h: height } : null
}

export function getVisibleCanvasScreenBounds(editor, {
  documentRef = globalThis.document,
  windowRef = globalThis.window,
  paddingPx = DEFAULT_INSET_PX,
} = {}) {
  const screen = viewportScreenBounds(editor, windowRef)
  if (!screen) return null
  return resolveVisibleCanvasScreenBounds(screen, visibleOccluderRects(documentRef), { paddingPx })
}

/**
 * Convert the panel-aware screen rectangle into page coordinates using the
 * editor's current full viewport. This avoids changing pointer transforms or
 * pretending Tldraw's physical viewport itself became smaller.
 */
export function getVisibleCanvasPageBounds(editor, options = {}) {
  const fullPage = normalizeRect(editor?.getViewportPageBounds?.())
  const fullScreen = viewportScreenBounds(editor, options.windowRef ?? globalThis.window)
  const visibleScreen = getVisibleCanvasScreenBounds(editor, options)
  if (!fullPage || !fullScreen || !visibleScreen) return fullPage

  const scaleX = fullPage.w / fullScreen.w
  const scaleY = fullPage.h / fullScreen.h
  const page = {
    x: fullPage.x + (visibleScreen.x - fullScreen.x) * scaleX,
    y: fullPage.y + (visibleScreen.y - fullScreen.y) * scaleY,
    w: visibleScreen.w * scaleX,
    h: visibleScreen.h * scaleY,
  }
  return {
    ...page,
    width: page.w,
    height: page.h,
  }
}

export function getVisibleCanvasCenter(editor, options = {}) {
  const viewport = getVisibleCanvasPageBounds(editor, options)
  if (!viewport) return null
  return {
    x: viewport.x + viewport.w / 2,
    y: viewport.y + viewport.h / 2,
  }
}

function unionBounds(editor, shapeIds) {
  const rects = [...new Set(shapeIds || [])]
    .map(id => normalizeRect(editor?.getShapePageBounds?.(id)))
    .filter(Boolean)
  if (!rects.length) return null
  const left = Math.min(...rects.map(rect => rect.x))
  const top = Math.min(...rects.map(rect => rect.y))
  const right = Math.max(...rects.map(rect => rect.x + rect.w))
  const bottom = Math.max(...rects.map(rect => rect.y + rect.h))
  return { x: left, y: top, w: right - left, h: bottom - top }
}

function containsBounds(container, content) {
  return content.x >= container.x
    && content.y >= container.y
    && content.x + content.w <= container.x + container.w
    && content.y + content.h <= container.y + container.h
}

/** The framing options with their defaults filled in. */
function frameOptions({
  documentRef = globalThis.document,
  windowRef = globalThis.window,
  paddingPx = 56,
  maxZoom = 1.25,
  minZoom = 0.08,
  duration = 450,
  force = false,
} = {}) {
  return { documentRef, windowRef, paddingPx, maxZoom, minZoom, duration, force }
}

/** The unobscured screen (no inset), its page rectangle (default inset) and the full screen. */
function handoffGeometry(editor, documentRef, windowRef) {
  const visibleScreen = getVisibleCanvasScreenBounds(editor, {
    documentRef,
    windowRef,
    paddingPx: 0,
  })
  const visiblePage = getVisibleCanvasPageBounds(editor, {
    documentRef,
    windowRef,
    paddingPx: DEFAULT_INSET_PX,
  })
  const fullScreen = viewportScreenBounds(editor, windowRef)
  return { visibleScreen, visiblePage, fullScreen }
}

function handoffReason(force, tooSmall) {
  if (force) return 'explicit-focus'
  return tooSmall ? 'changed-work-too-small' : 'changed-work-occluded'
}

/** The zoom to frame at: the current one when the work already fits, else a fit within the limits. */
function framingZoom(bounds, visibleScreen, currentZoom, keepZoom, { paddingPx, maxZoom, minZoom }) {
  const availableW = Math.max(1, visibleScreen.w - paddingPx * 2)
  const availableH = Math.max(1, visibleScreen.h - paddingPx * 2)
  const fitZoom = Math.min(availableW / Math.max(1, bounds.w), availableH / Math.max(1, bounds.h))
  const fitsAtCurrentZoom = bounds.w * currentZoom <= availableW && bounds.h * currentZoom <= availableH
  return keepZoom && fitsAtCurrentZoom
    ? currentZoom
    : Math.min(maxZoom, Math.max(minZoom, fitZoom))
}

/** Framing needs the work's bounds, all three screen rectangles and an editor that can move. */
function canFrame(editor, bounds, visibleScreen, visiblePage, fullScreen) {
  return Boolean(bounds && visibleScreen && visiblePage && fullScreen)
    && typeof editor?.setCamera === 'function'
}

/** The editor's zoom level, falling back to the camera's z, then 1. */
function editorZoom(editor) {
  return numberOr(editor.getZoomLevel?.() ?? editor.getCamera?.()?.z, 1) || 1
}

/** How much of the visible screen the work spans at this zoom (the larger side). */
function handoffSpan(bounds, visibleScreen, zoom) {
  const spanX = (bounds.w * zoom) / Math.max(1, visibleScreen.w)
  const spanY = (bounds.h * zoom) / Math.max(1, visibleScreen.h)
  return Math.max(spanX, spanY)
}

/** The camera that puts the middle of the work at the middle of the visible screen. */
function cameraCentering(bounds, visibleScreen, fullScreen, zoom) {
  const centerX = bounds.x + bounds.w / 2
  const centerY = bounds.y + bounds.h / 2
  const screenCenterX = visibleScreen.x + visibleScreen.w / 2
  const screenCenterY = visibleScreen.y + visibleScreen.h / 2
  return {
    x: (screenCenterX - fullScreen.x) / zoom - centerX,
    y: (screenCenterY - fullScreen.y) / zoom - centerY,
    z: zoom,
  }
}

/**
 * Hand changed work back inside the same visible rectangle Em was told to
 * use. A single already-visible edit does not zoom; a multi-shape result that
 * has become tiny may be reframed so global board history does not dominate.
 */
function frameBoundsInVisibleCanvas(editor, bounds, ids, options) {
  const opts = frameOptions(options)
  const { duration, force } = opts
  const { visibleScreen, visiblePage, fullScreen } = handoffGeometry(editor, opts.documentRef, opts.windowRef)
  if (!canFrame(editor, bounds, visibleScreen, visiblePage, fullScreen)) {
    return { framed: false, reason: 'missing-geometry' }
  }

  const currentZoom = editorZoom(editor)
  const tooSmall = ids.length > 1 && handoffSpan(bounds, visibleScreen, currentZoom) < MIN_HANDOFF_SPAN
  const alreadyVisible = containsBounds(visiblePage, bounds)
  if (!force && alreadyVisible && !tooSmall) {
    return { framed: false, reason: 'already-visible', bounds, viewport: visiblePage }
  }

  const targetZoom = framingZoom(bounds, visibleScreen, currentZoom, !force && !tooSmall, opts)
  const target = cameraCentering(bounds, visibleScreen, fullScreen, targetZoom)

  editor.setCamera(target, { animation: { duration } })
  return {
    framed: true,
    reason: handoffReason(force, tooSmall),
    ids,
    bounds,
    viewport: visiblePage,
    camera: target,
  }
}

export function frameShapeIdsInVisibleCanvas(editor, shapeIds, options = {}) {
  const ids = [...new Set((shapeIds || []).filter(Boolean))]
  return frameBoundsInVisibleCanvas(editor, unionBounds(editor, ids), ids, options)
}

/**
 * Frame a known page-space rectangle inside the human-visible canvas. Camera
 * tools use this path when they do not have shape ids (for example a precise
 * bounds or named-region request).
 */
export function framePageBoundsInVisibleCanvas(editor, requestedBounds, options = {}) {
  const bounds = normalizeRect(requestedBounds)
  return frameBoundsInVisibleCanvas(editor, bounds, ['page-bounds'], {
    force: true,
    ...options,
  })
}

/** Centering needs both screens, a camera, a finite point and an editor that can move. */
function canCenter(editor, point, visibleScreen, fullScreen, current) {
  return Boolean(visibleScreen && fullScreen && current)
    && Number.isFinite(point?.x)
    && Number.isFinite(point?.y)
    && typeof editor?.setCamera === 'function'
}

/** Keep a page point fixed at the center of the unobscured canvas. */
export function centerPointInVisibleCanvas(editor, point, {
  documentRef = globalThis.document,
  windowRef = globalThis.window,
  duration = 400,
  zoom,
} = {}) {
  const visibleScreen = getVisibleCanvasScreenBounds(editor, {
    documentRef,
    windowRef,
    paddingPx: 0,
  })
  const fullScreen = viewportScreenBounds(editor, windowRef)
  const current = editor?.getCamera?.()
  if (!canCenter(editor, point, visibleScreen, fullScreen, current)) {
    return { centered: false, reason: 'missing-geometry' }
  }

  const targetZoom = Math.min(8, Math.max(0.05, numberOr(zoom, current.z || 1)))
  const screenCenterX = visibleScreen.x + visibleScreen.w / 2 - fullScreen.x
  const screenCenterY = visibleScreen.y + visibleScreen.h / 2 - fullScreen.y
  const camera = {
    x: screenCenterX / targetZoom - point.x,
    y: screenCenterY / targetZoom - point.y,
    z: targetZoom,
  }
  editor.setCamera(camera, { animation: { duration } })
  return { centered: true, point, camera }
}

/** Ids as a list: a result may give an array, or a map of name → id. */
function idList(value) {
  if (Array.isArray(value)) return value
  return value && typeof value === 'object' ? Object.values(value) : []
}

export function collectEmChangedShapeIds(results = []) {
  const ids = []
  for (const result of results) {
    ids.push(
      result?.id,
      result?.rootId,
      result?.groupId,
      ...idList(result?.ids),
      ...idList(result?.createdIds),
      ...idList(result?.updatedIds),
      ...idList(result?.manipulatedIds),
    )
  }
  return [...new Set(ids.filter(Boolean))]
}

const TARGETED_NAVIGATION_OPERATIONS = new Set([
  'zoom_to_selection',
  'zoom_in',
  'zoom_out',
  'zoom',
  'pan',
  'camera_zoom_in',
  'camera_zoom_out',
  'focus',
  'camera_focus_on_shape',
  'camera_center_on_point',
  'camera_zoom_to_bounds',
  'camera_zoom_to_region',
  'camera_narrate_shapes',
  'select_by_text',
])

const CAMERA_NAVIGATION_OPERATIONS = new Set([
  ...TARGETED_NAVIGATION_OPERATIONS,
  'fit',
  'zoom_to_fit',
])

/**
 * Preserve deliberate, targeted camera work at turn end. Generic zoom-to-fit
 * is intentionally excluded: global board history caused the UXR failure, so
 * changed work still receives a task-local handoff after that operation.
 */
export function shouldPreserveEmNavigation(params = {}) {
  return TARGETED_NAVIGATION_OPERATIONS.has(params.operation)
}

/**
 * Tell stream handoff logic whether the latest successful navigation should
 * be preserved or repaired. Non-camera navigation (for example a highlight)
 * returns null so it does not overwrite the last deliberate camera decision.
 */
export function getEmNavigationHandoffPolicy(params = {}) {
  if (!CAMERA_NAVIGATION_OPERATIONS.has(params.operation)) return null
  return shouldPreserveEmNavigation(params) ? 'preserve' : 'repair'
}

/**
 * Update turn-end handoff preservation after a successful action.
 *
 * Targeted navigation preserves the camera so deliberate framing is not
 * yanked away. Shape creates/updates that land *after* that navigation clear
 * preservation so new work still frames into the visible strip — otherwise an
 * early focus leaves later creates under the Em panel with chat saying Done.
 */
export function nextPreserveExplicitNavigation(
  prevPreserve,
  { actionType, params, result } = {},
) {
  if (actionType === 'navigate') {
    const policy = getEmNavigationHandoffPolicy(params)
    if (policy) return policy === 'preserve'
    return Boolean(prevPreserve)
  }
  if (collectEmChangedShapeIds([result]).length > 0) return false
  return Boolean(prevPreserve)
}
