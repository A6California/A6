/** Import PDF pages as movable native-canvas images backed by vault assets. */
import { useCanvasStore } from '../canvas-engine/core/store.js'
import { history } from '../canvas-engine/core/history.js'
import { uploadAndSwapImageSrc } from '../canvas-engine/utils/imageUpload.js'
import { blobToDataUrl } from './imageCompression.js'
import { pdfFileToImageBlobs, MAX_PAGES, MAX_FILE_SIZE_BYTES } from './pdfToImages.js'

const PDF_PAGE_GAP = 20
const PDF_COLUMN_GAP = 40
const MAX_STAGGER_STEPS = 50

function cloneShapeSnapshot(shape) {
  if (!shape) return shape
  try {
    return JSON.parse(JSON.stringify(shape))
  } catch {
    return { ...shape, props: { ...(shape.props || {}) }, meta: { ...(shape.meta || {}) } }
  }
}

function viewportStartPoint(getState) {
  const bounds = getState().getViewport()
  return { x: bounds.x + bounds.w / 2, y: bounds.y + 80 }
}

function rectsOverlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

function imageShapesOnPage(shapes, pageId) {
  return Object.values(shapes).filter((shape) => {
    if (!shape || shape.type !== 'image') return false
    return !pageId || !shape.pageId || shape.pageId === pageId
  })
}

/** Shift a PDF column right until it clears existing image shapes on the target page. */
export function resolvePdfStartPoint(basePoint, pages, shapes, pageId) {
  if (!shapes || typeof shapes !== 'object' || !pages.length) {
    return { x: basePoint.x, y: basePoint.y }
  }
  const colW = Math.max(...pages.map((p) => Number(p.w) || 0), 1)
  const colH = pages.reduce((sum, p) => sum + (Number(p.h) || 0), 0) + Math.max(0, pages.length - 1) * PDF_PAGE_GAP
  const existing = imageShapesOnPage(shapes, pageId).map((s) => ({
    left: s.x,
    top: s.y,
    right: s.x + (s.w || 0),
    bottom: s.y + (s.h || 0),
  }))
  let cx = basePoint.x
  const cy = basePoint.y
  for (let step = 0; step < MAX_STAGGER_STEPS; step += 1) {
    const candidate = { left: cx - colW / 2, top: cy, right: cx + colW / 2, bottom: cy + colH }
    const hits = existing.filter((box) => rectsOverlap(candidate, box))
    if (!hits.length) return { x: cx, y: cy }
    cx = Math.max(...hits.map((box) => box.right)) + PDF_COLUMN_GAP + colW / 2
  }
  return { x: cx, y: cy }
}

function deleteCreatedShapes(getState, ids) {
  if (!ids.length) return
  const state = getState?.()
  if (typeof state?.deleteShapes === 'function') {
    state.deleteShapes(ids)
    return
  }
  if (typeof state?.deleteShape === 'function') {
    for (const id of ids) state.deleteShape(id)
  }
}

function refreshSnapshots(getState, ids, current) {
  const shapes = getState?.()?.shapes
  if (!shapes) return current
  return current.map((snap, idx) => {
    const live = shapes[ids[idx]]
    return live ? cloneShapeSnapshot(live) : snap
  })
}

function restorePdfSnapshots(getState, snapshots) {
  const state = getState?.()
  const cloned = snapshots.map(cloneShapeSnapshot)
  if (typeof state?.restoreShapes === 'function' && cloned.every((s) => s?.zIndex != null)) {
    state.restoreShapes(cloned)
    return
  }
  for (const snap of cloned) state?.addShape?.(snap)
}

function recordPdfHistory(historyManager, getState, createdRecords) {
  if (!historyManager || !createdRecords.length) return
  const ids = createdRecords.map((r) => r.id)
  let snapshots = createdRecords.map(({ id, shapeData }) => {
    const live = getState?.()?.shapes?.[id]
    return cloneShapeSnapshot(live || { ...shapeData, id })
  })
  historyManager.push({
    label: 'Import PDF',
    apply() {
      restorePdfSnapshots(getState, snapshots)
    },
    revert() {
      snapshots = refreshSnapshots(getState, ids, snapshots)
      deleteCreatedShapes(getState, ids)
    },
  })
}

function scheduleSummary(id) {
  import('../canvas-engine/services/imageVisualSummaryQueue.js')
    .then(({ scheduleImageVisualSummary }) => scheduleImageVisualSummary(id))
    .catch(() => {})
}

async function placePdfPages(pages, { fileName, origin, targetPageId, isDemo, canvasId, getState }) {
  const createdRecords = []
  let y = origin.y
  try {
    for (const { blob, w, h } of pages) {
      const pageNum = createdRecords.length + 1
      const dataUrl = await blobToDataUrl(blob)
      const shapeData = {
        type: 'image',
        x: origin.x - w / 2,
        y,
        w,
        h,
        props: { src: dataUrl, alt: `${fileName} page ${pageNum}` },
        ...(targetPageId ? { pageId: targetPageId } : {}),
      }
      const id = getState().addShape(shapeData)
      createdRecords.push({ id, shapeData })
      if (!isDemo) {
        // The local upload endpoint stores content-addressed bytes in the vault.
        // On failure the data URL remains; normal canvas save still materializes it.
        await uploadAndSwapImageSrc(getState, id, dataUrl, `${fileName}-page-${pageNum}.jpg`, canvasId)
      }
      scheduleSummary(id)
      y += h + PDF_PAGE_GAP
    }
    return createdRecords
  } catch (error) {
    deleteCreatedShapes(getState, createdRecords.map((r) => r.id))
    throw error
  }
}

function pdfErrorMessage(error) {
  return /password/i.test(error?.message || '')
    ? 'This PDF is password-protected. Remove the password and try again.'
    : 'Could not read this PDF. Check that it is not corrupted or password-protected.'
}

function pdfSuccessMessage(added, numPages) {
  if (numPages > MAX_PAGES) {
    return `Added the first ${added} of ${numPages} pages. Import is limited to ${MAX_PAGES} pages.`
  }
  return `Added ${added} ${added === 1 ? 'page' : 'pages'} to the canvas.`
}

export async function runPdfImportToNativeCanvas(file, {
  showToast = () => {},
  canvasId,
  isDemo = false,
  startPoint,
  getState = useCanvasStore.getState,
  historyManager = history,
} = {}) {
  const toast = (title, message, variant = 'info') => showToast({ title, message, variant, duration: 7000 })
  if (file.size > MAX_FILE_SIZE_BYTES) {
    toast('PDF too large', 'Please split this PDF or choose a file under 50 MB.', 'error')
    return { added: 0, error: 'PDF too large' }
  }

  const fileName = file.name || 'PDF'
  const targetPageId = getState?.()?.currentPageId
  try {
    toast('Importing PDF…', `Rendering ${fileName} locally.`)
    const { pages, numPages } = await pdfFileToImageBlobs(file)
    if (!pages.length) {
      toast('PDF import', 'This PDF has no pages to import.', 'error')
      return { added: 0, error: 'PDF has no pages' }
    }

    const basePoint = startPoint || viewportStartPoint(getState)
    const origin = resolvePdfStartPoint(basePoint, pages, getState?.()?.shapes, targetPageId)
    const createdRecords = await placePdfPages(pages, { fileName, origin, targetPageId, isDemo, canvasId, getState })
    recordPdfHistory(historyManager, getState, createdRecords)
    toast('PDF added', pdfSuccessMessage(createdRecords.length, numPages))
    return { added: createdRecords.length, totalPages: numPages }
  } catch (error) {
    // Keep the real reason in the console; the toast stays plain.
    console.warn('[pdf-import] failed:', error)
    toast('PDF import failed', pdfErrorMessage(error), 'error')
    return { added: 0, error: error.message }
  }
}
