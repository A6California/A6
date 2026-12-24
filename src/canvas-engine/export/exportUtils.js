/**
 * A6 Canvas Engine — Export Utilities
 *
 * Shared helpers for all export paths: bounds calculation, clipboard writes,
 * file downloads, and DOM cloning for offscreen capture.
 */
import { useCanvasStore } from '../core/store'
import { getContainerDescendants, isContainer } from '../core/groups'

// ── Bounds ──────────────────────────────────────────────────────────────────

/**
 * Compute the union bounding box for a set of shape IDs.
 * For frames, includes the frame's own bounds (children are inside).
 * For arrows, computes bounds from resolved endpoints.
 */
export function getUnionBounds(shapeIds, shapes) {
  if (!shapeIds?.length) return null
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity

  for (const id of shapeIds) {
    const s = shapes[id]
    if (!s) continue

    if (s.type === 'arrow') {
      const bounds = getArrowBounds(s, shapes)
      minX = Math.min(minX, bounds.x)
      minY = Math.min(minY, bounds.y)
      maxX = Math.max(maxX, bounds.x + bounds.w)
      maxY = Math.max(maxY, bounds.y + bounds.h)
    } else if (s.type === 'line') {
      const bleed = Math.max(4, (s.props?.strokeWidth ?? 2) / 2 + 2)
      minX = Math.min(minX, s.x - bleed)
      minY = Math.min(minY, s.y - bleed)
      maxX = Math.max(maxX, s.x + s.w + bleed)
      maxY = Math.max(maxY, s.y + s.h + bleed)
    } else {
      minX = Math.min(minX, s.x)
      minY = Math.min(minY, s.y)
      maxX = Math.max(maxX, s.x + s.w)
      maxY = Math.max(maxY, s.y + s.h)
    }
  }

  if (minX === Infinity) return null
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

/**
 * Compute approximate bounding box for an arrow shape.
 */
function getArrowBounds(arrow, shapes) {
  const p = arrow.props
  let x1 = arrow.x + (p.startX ?? 0)
  let y1 = arrow.y + (p.startY ?? 0)
  let x2 = arrow.x + (p.endX ?? 100)
  let y2 = arrow.y + (p.endY ?? 0)

  if (p.startBinding?.shapeId) {
    const target = shapes[p.startBinding.shapeId]
    if (target) { x1 = target.x + target.w / 2; y1 = target.y + target.h / 2 }
  }
  if (p.endBinding?.shapeId) {
    const target = shapes[p.endBinding.shapeId]
    if (target) { x2 = target.x + target.w / 2; y2 = target.y + target.h / 2 }
  }

  const minX = Math.min(x1, x2)
  const minY = Math.min(y1, y2)
  return { x: minX, y: minY, w: Math.abs(x2 - x1) || 1, h: Math.abs(y2 - y1) || 1 }
}

/**
 * For a frame or group selection, expand shape IDs to include everything it
 * holds (through nested frames and groups). Returns the expanded set of IDs.
 */
export function expandFrameSelection(selectedIds, shapes) {
  const expanded = new Set(selectedIds)

  for (const id of selectedIds) {
    if (!isContainer(shapes[id])) continue
    for (const child of getContainerDescendants(shapes, id)) expanded.add(child.id)
  }

  // Also include arrows that connect two selected shapes
  const allShapes = Object.values(shapes)
  for (const s of allShapes) {
    if (s.type !== 'arrow') continue
    const startBound = s.props.startBinding?.shapeId
    const endBound = s.props.endBinding?.shapeId
    if (startBound && endBound && expanded.has(startBound) && expanded.has(endBound)) {
      expanded.add(s.id)
    }
  }

  return [...expanded]
}

/**
 * Get all shapes and their IDs ready for export.
 * Handles frame expansion and returns { shapeIds, shapes, bounds }.
 */
export function resolveExportSet(selectedIds) {
  const store = useCanvasStore.getState()
  const shapes = store.shapes
  const expandedIds = expandFrameSelection([...selectedIds], shapes)
  const bounds = getUnionBounds(expandedIds, shapes)
  return { shapeIds: expandedIds, shapes, bounds }
}

// ── Clipboard ───────────────────────────────────────────────────────────────

/**
 * Write a PNG blob (or a promise of one) to the system clipboard.
 * Falls back to opening the image in a new tab if clipboard API is unavailable.
 */
export async function writeImageToClipboard(blobOrPromise) {
  try {
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': Promise.resolve(blobOrPromise).then(b => b || Promise.reject(new Error('No image'))) })
    ])
    return true
  } catch (e) {
    const blob = await blobOrPromise
    if (!blob) return false
    console.warn('[export] Clipboard write failed, opening in tab:', e.message)
    const url = URL.createObjectURL(blob)
    window.open(url, '_blank')
    return false
  }
}

/**
 * Write text (plain and/or HTML) to the system clipboard.
 */
export async function writeTextToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    console.warn('[export] Text clipboard write failed')
    return false
  }
}

/**
 * Write an SVG string to the clipboard as text/html + text/plain.
 */
export async function writeSvgToClipboard(svgString) {
  try {
    const htmlBlob = new Blob([svgString], { type: 'text/html' })
    const textBlob = new Blob([svgString], { type: 'text/plain' })
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': htmlBlob,
        'text/plain': textBlob,
      })
    ])
    return true
  } catch {
    return writeTextToClipboard(svgString)
  }
}

// ── File Download ───────────────────────────────────────────────────────────

/**
 * Trigger a file download in the browser.
 */
export function downloadFile(content, filename, mimeType = 'application/octet-stream') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

/**
 * Download a PNG blob as a file.
 */
export function downloadPng(blob, filename = 'a6-export.png') {
  downloadFile(blob, filename, 'image/png')
}

/**
 * Download an SVG string as a file.
 */
export function downloadSvg(svgString, filename = 'a6-export.svg') {
  downloadFile(svgString, filename, 'image/svg+xml')
}

// ── Toast feedback ──────────────────────────────────────────────────────────

const TOAST_DURATION = 2000

/**
 * Show a brief toast notification near the top-center of the viewport.
 */
export function showExportToast(message) {
  const existing = document.querySelector('.nce-export-toast')
  if (existing) existing.remove()

  const el = document.createElement('div')
  el.className = 'nce-export-toast'
  el.textContent = message
  document.body.appendChild(el)

  requestAnimationFrame(() => el.classList.add('nce-export-toast--visible'))
  setTimeout(() => {
    el.classList.remove('nce-export-toast--visible')
    setTimeout(() => el.remove(), 300)
  }, TOAST_DURATION)
}
