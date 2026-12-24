import { assetHrefFromUpload, resolveAssetSrc } from '../../lib/asset-src.js'
import { isCaptionableImageSrc, srcFingerprint } from '../services/imageVisualSummaryQueue.js'

/**
 * Background image upload — swap base64 data URLs for durable hashed assets.
 *
 * Called fire-and-forget after an image shape is added to the canvas.
 * If upload fails, base64 stays in place — no data loss, no UX impact.
 *
 * Before swapping props.src to the HTTPS URL we decode it in a detached Image
 * so the canvas never blanks waiting for the network round-trip (ImageShape
 * also holds the previous bitmap as a second line of defense).
 */

/**
 * Decode an image URL so the browser cache is warm before we paint it.
 * Resolves even on failure — caller may still swap (ImageShape holds prior src).
 * @param {string} url
 * @returns {Promise<boolean>} true if decode succeeded
 */
export function prefetchImageUrl(url) {
  if (!url || typeof Image === 'undefined') return Promise.resolve(false)
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve(true)
    img.onerror = () => resolve(false)
    img.src = url
    if (img.complete && img.naturalWidth > 0) resolve(true)
  })
}

/**
 * Upload a single image shape's base64 src to Vercel Blob, then swap the
 * shape's props.src to the returned HTTPS URL.
 *
 * @param {Function} getState - Zustand getState (e.g. useCanvasStore.getState)
 * @param {string}   shapeId  - The shape to update after upload
 * @param {string}   dataUrl  - The base64 data URL to upload
 * @param {string}   [fileName] - Original file name for storage path
 * @param {string}   [canvasId] - Optional canvas id for Blob metadata (parity with Tldraw uploads)
 */
export async function uploadAndSwapImageSrc(getState, shapeId, dataUrl, fileName, canvasId) {
  if (!dataUrl?.startsWith('data:image/')) return

  try {
    const mimeType = dataUrl.split(';')[0].split(':')[1] || 'image/jpeg'
    const body = {
      fileData: dataUrl,
      fileName: fileName || 'canvas-image.jpg',
      mimeType,
    }
    if (canvasId) body.canvasId = canvasId
    const res = await fetch('/api/images/upload', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

    if (!res.ok) throw new Error(`Upload ${res.status}`)
    const data = await res.json()
    const url = assetHrefFromUpload(data)
    if (!url) throw new Error('Upload missing url')

    // Warm decode before committing the src swap — eliminates the blank frame
    // between base64 paint and remote Blob paint.
    await prefetchImageUrl(resolveAssetSrc(url))

    const state = getState()
    const shape = state.shapes[shapeId]
    // Allow swap when still on the uploaded data URL, or still on a local
    // object-URL preview that was replaced by dataUrl mid-flight.
    const currentSrc = shape?.props?.src
    const canSwap =
      shape?.type === 'image' &&
      (currentSrc === dataUrl ||
        (typeof currentSrc === 'string' && currentSrc.startsWith('blob:')))
    if (canSwap) {
      state.updateShape(shapeId, { props: { ...shape.props, src: url } })
      console.log(`[ImageUpload] Swapped to Blob URL: ${shapeId}`)

      // Re-schedule visual summary with the new HTTPS URL so pass 2
      // (detailed analysis) runs against the stable src fingerprint.
      import('../services/imageVisualSummaryQueue.js').then((m) =>
        m.scheduleImageVisualSummary(shapeId)
      ).catch(() => {})
    }
  } catch (e) {
    console.warn(`[ImageUpload] Failed for ${shapeId}, keeping base64:`, e.message)
  }
}

/**
 * Scan all shapes on the canvas and upload any that still have base64 src.
 * Called once after canvas load to retroactively migrate existing images.
 *
 * @param {Function} getState - Zustand getState
 */
export function migrateExistingBase64Images(getState) {
  const { shapes } = getState()
  const allImages = Object.entries(shapes).filter(([, s]) => s.type === 'image')
  const toMigrate = allImages.filter(
    ([, s]) => s.props?.src?.startsWith('data:image/')
  )

  console.log(`[ImageUpload] Migration scan: ${allImages.length} image shape(s), ${toMigrate.length} need upload`, 
    allImages.map(([id, s]) => ({ id, srcPrefix: s.props?.src?.slice(0, 40) }))
  )

  if (!toMigrate.length) return
  console.log(`[ImageUpload] Migrating ${toMigrate.length} base64 image(s) to Blob...`)

  for (const [id, shape] of toMigrate) {
    uploadAndSwapImageSrc(getState, id, shape.props.src, shape.props.alt || 'migrated-image.jpg')
  }
}

/**
 * Backfill visual summaries for images that have stale or missing captions.
 * Handles images where the upload swap changed the src fingerprint after
 * pass 1 ran, leaving pass 2 (detailed) unwritten.
 * Called once after canvas load, staggered to avoid hammering the API.
 */
export function backfillVisualSummaries(getState) {
  const { shapes } = getState()
  const needsBackfill = Object.entries(shapes).filter(([, s]) => {
    if (s.type !== 'image') return false
    const src = s.props?.src
    if (!isCaptionableImageSrc(src)) return false
    const key = srcFingerprint(src)
    const meta = s.meta || {}
    const summaryStale = !meta.visualSummarySrcKey || meta.visualSummarySrcKey !== key
    const detailedMissing = !meta.visualSummaryDetailed || !meta.visualSummaryDetailedSrcKey || meta.visualSummaryDetailedSrcKey !== key
    return summaryStale || detailedMissing
  })

  if (!needsBackfill.length) return
  console.log(`[ImageUpload] Backfilling visual summaries for ${needsBackfill.length} image(s)`)

  import('../services/imageVisualSummaryQueue.js').then((m) => {
    for (let i = 0; i < needsBackfill.length; i++) {
      const [id] = needsBackfill[i]
      setTimeout(() => m.scheduleImageVisualSummary(id), i * 1200)
    }
  }).catch(() => {})
}

