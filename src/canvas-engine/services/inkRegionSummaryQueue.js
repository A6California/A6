/**
 * Ink Region Vision Pipeline
 *
 * Detects spatial clusters of draw strokes, renders them with surrounding
 * context shapes into a PNG, and sends to a vision model for description.
 * The description is stored on an "ink-region" meta record so Em v2 can
 * reason about handwritten/sketched content.
 *
 * Architecture mirrors imageVisualSummaryQueue.js:
 * - Debounced scheduling (8s after last stroke change in a region)
 * - Fingerprint-based invalidation (region hash changes → re-describe)
 * - Global serial execution (one vision call at a time)
 * - Single vision pass per region (cached by fingerprint)
 *
 * Trigger points:
 * - On stroke commit (pointer-up adds a draw shape)
 * - On stroke erase (pixel/object eraser modifies ink)
 * - On Em invocation (just-in-time if cache is stale)
 */
import { useCanvasStore } from '../core/store.js'
import { isDrawingStroke } from '../utils/drawStroke.js'
import { clusterInkRegions } from '../../../shared/inkRegions.js'

const DEBOUNCE_MS = 8000
const REGION_PADDING = 160

const pendingTimer = { ref: null }
let chain = Promise.resolve()

/** Feature kill-switch: VITE_A6_INK_REGION_SUMMARY='0' disables the pipeline. */
function inkRegionSummaryDisabled() {
  return import.meta.env.VITE_A6_INK_REGION_SUMMARY === '0'
}

/**
 * Compute the bounding box of a region (union of member bboxes + padding).
 */
function regionBounds(members) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const s of members) {
    minX = Math.min(minX, s.x)
    minY = Math.min(minY, s.y)
    maxX = Math.max(maxX, s.x + s.w)
    maxY = Math.max(maxY, s.y + s.h)
  }
  return {
    x: minX - REGION_PADDING,
    y: minY - REGION_PADDING,
    w: (maxX - minX) + REGION_PADDING * 2,
    h: (maxY - minY) + REGION_PADDING * 2,
  }
}

/**
 * Find all non-draw shapes that intersect or are near the region bounds.
 * These provide spatial context (what the user drew in relation to).
 */
function contextShapesInRegion(allShapes, pageId, bounds) {
  return Object.values(allShapes).filter((s) => {
    if (s.type === 'draw') return false
    if (s.pageId !== pageId) return false
    const overlapsX = s.x + s.w >= bounds.x && s.x <= bounds.x + bounds.w
    const overlapsY = s.y + s.h >= bounds.y && s.y <= bounds.y + bounds.h
    return overlapsX && overlapsY
  })
}

/**
 * Fingerprint a region based on its member draw shapes and context shapes.
 * Changes to any constituent shape invalidate the cached description.
 */
function regionFingerprint(members, contextShapes) {
  const parts = []
  for (const s of members) {
    parts.push(`${s.id}:${s.x}|${s.y}|${s.w}|${s.h}|${s.props?.points?.length ?? 0}`)
  }
  for (const s of contextShapes) {
    parts.push(`ctx:${s.id}:${s.x}|${s.y}|${s.w}|${s.h}`)
  }
  parts.sort()
  return parts.join(';')
}

/**
 * Render a region to a data URL for vision processing.
 * Captures all shapes (ink + context) within the region bounds.
 */
async function captureRegionAsDataUrl(memberIds, contextIds) {
  const { captureSelectionAsPng } = await import('../export/pngExporter.js')
  const allIds = [...memberIds, ...contextIds]
  const blob = await captureSelectionAsPng(allIds, { scale: 1.5, padding: 24 })
  if (!blob) return null

  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(blob)
  })
}

/**
 * Send a region image to the describe-image endpoint.
 */
async function describeRegion(dataUrl, mode = 'ink-region') {
  const { compressImageBlob, blobToDataUrl } = await import('../../utils/imageCompression.js')
  const res = await fetch(dataUrl)
  const blob = await res.blob()
  const compressed = await compressImageBlob(blob, {
    maxDimension: 800,
    quality: 0.85,
    maxSizeBinary: 200 * 1024,
    mimeType: 'image/jpeg',
    allowTransparencyLoss: true,
  })
  if (!compressed) return null

  const payloadUrl = await blobToDataUrl(compressed)
  if (!payloadUrl || payloadUrl.length > 500_000) return null

  const r = await fetch('/api/canvas/describe-image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ imageDataUrl: payloadUrl, mode }),
  })

  if (!r.ok) return null
  const j = await r.json().catch(() => ({}))
  return typeof j.summary === 'string' && j.summary.length > 0 ? j.summary : null
}

async function summarizeClusterIfNeeded(members, shapes, currentPageId, existingSummaries, deferIfDrawing) {
  const bounds = regionBounds(members)
  const contextShapes = contextShapesInRegion(shapes, currentPageId, bounds)
  const fingerprint = regionFingerprint(members, contextShapes)

  const existing = existingSummaries?.find((r) => r.fingerprint === fingerprint)
  if (existing) return { entry: existing, deferred: false }
  if (deferIfDrawing && isDrawingStroke()) return { entry: null, deferred: true }

  const memberIds = members.map((s) => s.id)
  const contextIds = contextShapes.map((s) => s.id)
  const dataUrl = await captureRegionAsDataUrl(memberIds, contextIds)
  if (!dataUrl) return { entry: null, deferred: false }

  const summary = await describeRegion(dataUrl)
  if (!summary) return { entry: null, deferred: false }

  return {
    deferred: false,
    entry: {
      fingerprint,
      bounds: {
        x: bounds.x + REGION_PADDING,
        y: bounds.y + REGION_PADDING,
        w: bounds.w - REGION_PADDING * 2,
        h: bounds.h - REGION_PADDING * 2,
      },
      strokeCount: members.length,
      contextShapeIds: contextIds,
      summary,
      describedAt: new Date().toISOString(),
    },
  }
}

function applyInkRegionSummaries(store, results) {
  // Compare against the live store (not a module-level cache): the store can be
  // cleared externally (e.g. page switch) and we must re-populate when it is.
  const allFingerprint = results.map((r) => r.fingerprint).sort().join('|')
  const currentSummaries = useCanvasStore.getState().inkRegionSummaries || []
  const currentFingerprint = currentSummaries.map((r) => r.fingerprint).sort().join('|')
  if (allFingerprint !== currentFingerprint) {
    store.setInkRegionSummaries?.(results)
  }
}

/**
 * Process all ink regions on the current page.
 * Stores descriptions in the canvas store as inkRegionSummaries.
 */
async function processInkRegions({ deferIfDrawing = false } = {}) {
  if (deferIfDrawing && isDrawingStroke()) {
    scheduleInkRegionSummary()
    return
  }

  const store = useCanvasStore.getState()
  const { shapes, currentPageId } = store

  const drawShapes = Object.values(shapes).filter(
    (s) => s.type === 'draw' && s.pageId === currentPageId
  )
  if (!drawShapes.length) {
    if ((store.inkRegionSummaries || []).length) store.setInkRegionSummaries?.([])
    return
  }

  const clusters = clusterInkRegions(drawShapes)
  const results = []

  for (const members of clusters) {
    if (members.length < 2) continue
    const { entry, deferred } = await summarizeClusterIfNeeded(
      members,
      shapes,
      currentPageId,
      store.inkRegionSummaries,
      deferIfDrawing,
    )
    if (deferred) {
      scheduleInkRegionSummary()
      return
    }
    if (entry) results.push(entry)
  }

  applyInkRegionSummaries(store, results)
}

/**
 * Schedule ink region processing. Called after draw shape changes.
 * Debounces at 8s to wait for a drawing session to complete.
 */
export function scheduleInkRegionSummary() {
  if (typeof window === 'undefined') return
  if (inkRegionSummaryDisabled()) return

  if (pendingTimer.ref) clearTimeout(pendingTimer.ref)

  pendingTimer.ref = setTimeout(() => {
    pendingTimer.ref = null
    chain = chain
      .then(() => processInkRegions({ deferIfDrawing: true }))
      .catch((e) => {
        if (import.meta.env.DEV) console.warn('[inkRegionSummary]', e?.message || e)
      })
  }, DEBOUNCE_MS)
}

/**
 * Force immediate processing (for just-in-time on Em invocation).
 * Returns a promise that resolves when processing completes.
 */
export function flushInkRegionSummary() {
  if (typeof window === 'undefined') return Promise.resolve()
  if (inkRegionSummaryDisabled()) return Promise.resolve()

  if (pendingTimer.ref) {
    clearTimeout(pendingTimer.ref)
    pendingTimer.ref = null
  }

  const p = chain.then(() => processInkRegions()).catch((e) => {
    if (import.meta.env.DEV) console.warn('[inkRegionSummary] flush error:', e?.message || e)
  })
  chain = p
  return p
}

/**
 * Check if any ink regions need re-processing (fingerprint mismatch).
 */
export function inkRegionsAreStale() {
  if (inkRegionSummaryDisabled()) return false
  const store = useCanvasStore.getState()
  const { shapes, currentPageId } = store

  const drawShapes = Object.values(shapes).filter(
    (s) => s.type === 'draw' && s.pageId === currentPageId
  )
  if (!drawShapes.length) return false

  const clusters = clusterInkRegions(drawShapes)
  const existing = store.inkRegionSummaries || []

  for (const members of clusters) {
    if (members.length < 2) continue
    const bounds = regionBounds(members)
    const contextShapes = contextShapesInRegion(shapes, currentPageId, bounds)
    const fingerprint = regionFingerprint(members, contextShapes)
    if (!existing.find((r) => r.fingerprint === fingerprint)) return true
  }
  return false
}
