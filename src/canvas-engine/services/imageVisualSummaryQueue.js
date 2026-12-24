/**
 * Two-pass vision pipeline for image shapes:
 *
 * Pass 1 (fast, ~1s): 512px thumb → caption mode → meta.visualSummary (short, ~264 chars)
 * Pass 2 (deferred, ~3-5s): 1024px → detailed mode → meta.visualSummaryDetailed (~2200 chars)
 *
 * Design tradeoffs:
 * - The describe-image API only accepts data:image/* (no SSRF). The client
 *   fetches the live src (data, https, localhost, vault a6-asset, blob preview)
 *   and compresses it to a data URL before POST.
 * - One job at a time globally: prevents burst uploads from hammering OpenRouter.
 * - Debounce per shapeId: rapid replace/drag churn collapses to one describe.
 * - srcFingerprint skips work when meta already matches current pixels.
 * - Pass 2 only runs if pass 1 succeeds and the caption isn't "Unreadable or empty image."
 * - VITE_A6_IMAGE_VISUAL_SUMMARY=0 disables all client scheduling.
 */
import { resolveAssetSrc } from '../../lib/asset-src.js'
import { useCanvasStore } from '../core/store.js'
import {
  contentFirstFromCaption,
  refineVisualSummaryCaption,
} from '../utils/contentFirstImagePreview.js'
import {
  DESCRIBE_IMAGE_MAX_DATA_URL_CHARS,
  DESCRIBE_IMAGE_RETRY_PRESETS,
  DESCRIBE_IMAGE_TARGET_CHARS,
  VISUAL_SUMMARY_CAPTION_STORE_CHARS,
  clipDetailedCaption,
} from './imagePayloadBudgets.js'

const DEBOUNCE_MS = 780
const DETAIL_DELAY_MS = 3000

const pendingTimers = new Map()
let chain = Promise.resolve()

function isLocalHttpSrc(src) {
  try {
    const url = new URL(src)
    return (
      url.protocol === 'http:'
      && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]')
    )
  } catch {
    return false
  }
}

/** True when the client can fetch this src and compress it into a describe-image payload. */
export function isCaptionableImageSrc(src) {
  if (typeof src !== 'string' || !src) return false
  if (src.startsWith('data:image/')) return true
  if (src.startsWith('https://')) return true
  if (src.startsWith('a6-asset://') || src.startsWith('/a6-asset/')) return true
  if (src.startsWith('blob:')) return true
  return isLocalHttpSrc(src)
}

/** Browser-fetchable URL for a captionable src (`a6-asset://` → `/a6-asset/<hash>`). */
export function fetchableImageSrc(src) {
  if (!isCaptionableImageSrc(src)) return ''
  return resolveAssetSrc(src)
}

export function srcFingerprint(dataUrl) {
  const n = dataUrl.length
  if (n < 120) return String(n)
  return `${n}:${dataUrl.slice(30, 140)}:${dataUrl.slice(-100)}`
}

async function buildThumbDataUrl(dataUrl, options = {}) {
  const { compressImageBlob, blobToDataUrl } = await import('../../utils/imageCompression.js')
  const res = await fetch(dataUrl)
  const blob = await res.blob()
  const out = await compressImageBlob(blob, options)
  if (!out) return { dataUrl: null, binaryBytes: 0, chars: 0 }
  const payloadDataUrl = await blobToDataUrl(out)
  return {
    dataUrl: payloadDataUrl,
    binaryBytes: out.size,
    chars: payloadDataUrl.length,
  }
}

async function postDescribe(imageDataUrl, mode = 'caption') {
  const r = await fetch('/api/canvas/describe-image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ imageDataUrl, mode }),
  })
  if (!r.ok) {
    const err = await r.json().catch(() => ({}))
    return {
      ok: false,
      status: r.status,
      error: err?.error || `HTTP ${r.status}`,
      maxChars: err?.maxChars || null,
      receivedChars: err?.receivedChars || null,
    }
  }
  const j = await r.json().catch(() => ({}))
  return {
    ok: typeof j.summary === 'string' && j.summary.length > 0,
    status: r.status,
    summary: typeof j.summary === 'string' ? j.summary : null,
  }
}

async function buildBudgetedDescribePayload(dataUrl, mode) {
  const presets = DESCRIBE_IMAGE_RETRY_PRESETS[mode] || DESCRIBE_IMAGE_RETRY_PRESETS.caption
  const targetChars = DESCRIBE_IMAGE_TARGET_CHARS[mode] || DESCRIBE_IMAGE_TARGET_CHARS.caption
  let best = null

  for (const preset of presets) {
    const attempt = await buildThumbDataUrl(dataUrl, preset)
    if (!attempt?.dataUrl) continue
    const candidate = {
      dataUrl: attempt.dataUrl,
      chars: attempt.chars,
      binaryBytes: attempt.binaryBytes,
    }
    if (!best || candidate.chars < best.chars) best = candidate
    if (candidate.chars <= targetChars && candidate.chars <= DESCRIBE_IMAGE_MAX_DATA_URL_CHARS) {
      return candidate
    }
  }

  return best
}

function markSummaryFailure(shapeId, key, message, mode = 'caption') {
  const nowIso = new Date().toISOString()
  if (mode === 'detailed') {
    useCanvasStore.getState().updateShape(shapeId, {
      meta: {
        visualSummaryDetailed: message,
        visualSummaryDetailedAt: nowIso,
        visualSummaryDetailedSrcKey: key,
      },
    })
    return
  }

  useCanvasStore.getState().updateShape(shapeId, {
    meta: {
      visualSummary: message,
      visualSummaryAt: nowIso,
      visualSummarySrcKey: key,
    },
  })
}

function isStaleOrMissing(shape, key) {
  return !shape.meta?.visualSummarySrcKey || shape.meta.visualSummarySrcKey !== key || !shape.meta?.visualSummary
}

function stillValid(shapeId, key) {
  const latest = useCanvasStore.getState().shapes[shapeId]
  if (!latest || latest.type !== 'image') return false
  const liveSrc = latest.props?.src
  return typeof liveSrc === 'string' && srcFingerprint(liveSrc) === key
}

function enqueueOnChain(shapeId, task) {
  chain = chain
    .then(task)
    .catch((e) => {
      if (import.meta.env.DEV) console.warn('[imageVisualSummary]', shapeId, e?.message || e)
    })
}

function warnOverLimit(label, chars) {
  if (import.meta.env.DEV) {
    console.warn(`[imageVisualSummary] ${label} payload over hard limit: ${chars} chars > ${DESCRIBE_IMAGE_MAX_DATA_URL_CHARS}`)
  }
}

function isUnreadableCaption(caption) {
  const lower = caption.toLowerCase()
  return lower.includes('unreadable') || lower.includes('empty image')
}

function commitDetailedSummary(shapeId, key, caption, detailed) {
  const currentCaption = useCanvasStore.getState().shapes[shapeId]?.meta?.visualSummary || caption
  const refinedCaption = refineVisualSummaryCaption(
    currentCaption,
    detailed,
    VISUAL_SUMMARY_CAPTION_STORE_CHARS,
  )
  const nowIso = new Date().toISOString()
  useCanvasStore.getState().updateShape(shapeId, {
    meta: {
      visualSummaryDetailed: clipDetailedCaption(detailed),
      visualSummaryDetailedAt: nowIso,
      visualSummaryDetailedSrcKey: key,
      ...(refinedCaption && refinedCaption !== currentCaption
        ? {
            visualSummary: refinedCaption,
            visualSummaryAt: nowIso,
            visualSummarySrcKey: key,
          }
        : {}),
    },
  })
}

async function runDetailedJob(shapeId, fetchSrc, key, caption) {
  if (!stillValid(shapeId, key)) return
  const current = useCanvasStore.getState().shapes[shapeId]
  if (current?.meta?.visualSummaryDetailedSrcKey === key && current?.meta?.visualSummaryDetailed) return

  const hiRes = await buildBudgetedDescribePayload(fetchSrc, 'detailed')
  if (!hiRes?.dataUrl || !stillValid(shapeId, key)) return
  if (hiRes.chars > DESCRIBE_IMAGE_MAX_DATA_URL_CHARS) {
    warnOverLimit('detailed', hiRes.chars)
    markSummaryFailure(shapeId, key, 'Detailed summary skipped: image exceeds transport limits.', 'detailed')
    return
  }

  const detailedResult = await postDescribe(hiRes.dataUrl, 'detailed')
  if (!stillValid(shapeId, key)) return
  if (!detailedResult.ok) {
    if (detailedResult.status === 413) {
      markSummaryFailure(shapeId, key, 'Detailed summary skipped: payload too large.', 'detailed')
    }
    return
  }
  commitDetailedSummary(shapeId, key, caption, detailedResult.summary)
}

function scheduleDetailedPass(shapeId, fetchSrc, key, caption) {
  if (!stillValid(shapeId, key) || pendingTimers.has(shapeId)) return
  pendingTimers.set(
    shapeId,
    setTimeout(() => {
      pendingTimers.delete(shapeId)
      enqueueOnChain(shapeId, () => runDetailedJob(shapeId, fetchSrc, key, caption))
    }, DETAIL_DELAY_MS),
  )
}

async function runJob(shapeId) {
  const store = useCanvasStore.getState()
  const shape = store.shapes[shapeId]
  if (!shape || shape.type !== 'image') return

  const src = shape.props?.src
  const fetchSrc = fetchableImageSrc(src)
  if (!fetchSrc) return

  const key = srcFingerprint(src)
  if (!isStaleOrMissing(shape, key)) return

  // Pass 1: fast caption with bounded payload size.
  const thumb = await buildBudgetedDescribePayload(fetchSrc, 'caption')
  if (!thumb?.dataUrl || !stillValid(shapeId, key)) return
  if (thumb.chars > DESCRIBE_IMAGE_MAX_DATA_URL_CHARS) {
    warnOverLimit('caption', thumb.chars)
    markSummaryFailure(shapeId, key, 'Image is too detailed for automatic summary. Zoom in and try again.')
    return
  }

  const captionResult = await postDescribe(thumb.dataUrl, 'caption')
  if (!stillValid(shapeId, key)) return
  if (!captionResult.ok) {
    if (captionResult.status === 413) {
      markSummaryFailure(shapeId, key, 'Image is too large for summary at current zoom.')
    }
    return
  }
  const caption = contentFirstFromCaption(captionResult.summary).slice(
    0,
    VISUAL_SUMMARY_CAPTION_STORE_CHARS,
  )

  useCanvasStore.getState().updateShape(shapeId, {
    meta: {
      visualSummary: caption,
      visualSummaryAt: new Date().toISOString(),
      visualSummarySrcKey: key,
    },
  })

  if (isUnreadableCaption(caption)) return
  scheduleDetailedPass(shapeId, fetchSrc, key, caption)
}

/** Cancel any pending pass-1 or pass-2 timer for one shape. */
export function cancelImageVisualSummary(shapeId) {
  const existing = pendingTimers.get(shapeId)
  if (!existing) return
  clearTimeout(existing)
  pendingTimers.delete(shapeId)
}

/** Cancel all pending pass-1 and pass-2 visual summary timers. */
export function clearPendingImageVisualSummaries() {
  for (const timer of pendingTimers.values()) clearTimeout(timer)
  pendingTimers.clear()
}

/**
 * @param {string} shapeId
 */
export function scheduleImageVisualSummary(shapeId) {
  if (typeof window === 'undefined' || !shapeId) return
  if (import.meta.env.VITE_A6_IMAGE_VISUAL_SUMMARY === '0') return

  cancelImageVisualSummary(shapeId)
  pendingTimers.set(
    shapeId,
    setTimeout(() => {
      pendingTimers.delete(shapeId)
      enqueueOnChain(shapeId, () => runJob(shapeId))
    }, DEBOUNCE_MS),
  )
}
