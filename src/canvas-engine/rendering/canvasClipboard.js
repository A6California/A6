/**
 * A6 Canvas Engine — Canvas Clipboard & Paste Helpers
 *
 * Handles internal + shared + system clipboard copy/paste (shapes, images,
 * plain text, and rich HTML) plus off-screen paste camera reveal.
 */
import { useCanvasStore } from '../core/store'
import { history, addShapeCommand } from '../core/history'
import { pasteShapeCopies } from '../utils/pasteShapeCopies'
import { getUnionBounds, showExportToast } from '../export/exportUtils'
import { canvasClipboard } from './NativeContextMenu'
import { DEFAULT_IMAGE_PLACE_MAX } from '../utils/imageFill'
import { clearSpotInView } from '../utils/clearPlacement'
import { parseA6ShapesPayload } from '../utils/a6ClipboardPayload'
import { publishSharedClipboard, readSharedClipboardShapes } from '../utils/sharedClipboard'
import { clipboardHtmlLooksRich, unwrapClipboardHtml } from '../utils/clipboardHtml'
import { normalizeRichHtml } from '../utils/normalizeRichHtml'
import { fitHtmlToInlineEditor } from '../shapes/inlineRichSchema.js'
import { inertHtmlBody } from '../utils/inertHtml'
import { getContainerDescendants, isGroup } from '../core/groups'

const PASTE_CAMERA_PADDING = 96
const PASTE_VISIBLE_RATIO = 0.55
const PASTE_ZOOM_OUT_RATIO = 0.8
const PASTE_CAMERA_MS = 900

function intersectionArea(a, b) {
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.w, b.x + b.w)
  const bottom = Math.min(a.y + a.h, b.y + b.h)
  return Math.max(0, right - left) * Math.max(0, bottom - top)
}

function isBoundsSufficientlyVisible(bounds, viewport) {
  if (!bounds || !viewport) return true
  const boundsArea = Math.max(1, bounds.w * bounds.h)
  const viewportArea = Math.max(1, viewport.w * viewport.h)
  const visibleArea = intersectionArea(bounds, viewport)
  return visibleArea / Math.min(boundsArea, viewportArea) >= PASTE_VISIBLE_RATIO
}

/** Shapes to copy / duplicate: the picks, and everything each picked group holds. */
export function withGroupContents(shapes, ids) {
  const out = new Map()
  for (const id of ids) {
    if (!shapes[id]) continue
    out.set(id, shapes[id])
    if (!isGroup(shapes[id])) continue
    for (const child of getContainerDescendants(shapes, id)) out.set(child.id, child)
  }
  return [...out.values()]
}

/** Pasted ids to select: a group's copied contents ride along with the group. */
export function selectableTopIds(shapes, ids) {
  const set = new Set(ids)
  return ids.filter((id) => !(set.has(shapes[id]?.parentId) && isGroup(shapes[shapes[id].parentId])))
}

export const LARGE_COPY_SHAPE_COUNT = 5
export const LARGE_COPY_JSON_CHARS = 64 * 1024
export const SLOW_COPY_TOAST_DELAY_MS = 250

let copyToastSeq = 0

function serializeShapes(shapes) {
  try { return JSON.stringify(shapes) } catch { return null }
}

function copyToastLabel(count, inProgress) {
  if (inProgress) return count === 1 ? 'Copying to clipboard…' : `Copying ${count} items…`
  return count === 1 ? 'Copied to clipboard' : `Copied ${count} items`
}

function dismissMatchingToast(expectedText) {
  if (typeof document === 'undefined') return
  const el = document.querySelector('.nce-export-toast')
  if (el && el.textContent === expectedText) el.remove()
}

function notifyCopyToClipboard(count, rawChars, writePromise, seq) {
  if (typeof document === 'undefined') return
  if (!writePromise || typeof writePromise.then !== 'function') return
  const isLarge = count >= LARGE_COPY_SHAPE_COUNT || rawChars >= LARGE_COPY_JSON_CHARS
  const progressText = copyToastLabel(count, true)
  const doneText = copyToastLabel(count, false)
  let showedProgress = false
  const timer = setTimeout(() => {
    if (seq !== copyToastSeq) return
    showedProgress = true
    showExportToast(progressText)
  }, SLOW_COPY_TOAST_DELAY_MS)
  writePromise.then(
    () => {
      clearTimeout(timer)
      if (seq !== copyToastSeq) return
      if (isLarge || showedProgress) showExportToast(doneText)
    },
    () => {
      clearTimeout(timer)
      if (seq === copyToastSeq && showedProgress) dismissMatchingToast(progressText)
    },
  )
}

/** Write shapes to system clipboard as JSON (best-effort; no throw on denial). */
export function writeSystemClipboard(shapes, preSerializedShapes = null) {
  let writePromise = null
  try {
    const text = typeof preSerializedShapes === 'string'
      ? `{"__a6_shapes__":${preSerializedShapes}}`
      : JSON.stringify({ __a6_shapes__: shapes })
    writePromise = navigator.clipboard?.writeText?.(text) ?? null
    writePromise?.catch?.(() => {/* permission denied — silent */})
  } catch { /* circular ref or oversized payload — silent */ }
  publishSharedClipboard(shapes)
  return writePromise
}

/** Paste plain or rich text from the clipboard as a text shape at viewport center. */
export function pasteClipboardText(text, html) {
  const unwrapped = unwrapClipboardHtml(html)
  let content = String(text || '').trim()
  if (!content && unwrapped && typeof document !== 'undefined') {
    content = String(inertHtmlBody(unwrapped).textContent || '').trim()
  }
  if (!content) return false

  const rich = clipboardHtmlLooksRich(unwrapped)
    ? normalizeRichHtml(fitHtmlToInlineEditor(normalizeRichHtml(unwrapped)))
    : ''
  const store = useCanvasStore.getState()
  const center = store.getViewportCenter()
  const lineCount = content.split(/\r\n|\r|\n/).length
  // Rough seed only — TextShape auto-height remeasures after mount. Avoid a
  // hard cap so long pasted blocks aren't born clipped (A6-317).
  const estimatedHeight = Math.max(40, Math.min(2400, lineCount * 28))
  const cmd = addShapeCommand(store, {
    type: 'text',
    x: center.x - 180,
    y: center.y - estimatedHeight / 2,
    w: 360,
    h: estimatedHeight,
    props: {
      content,
      ...(rich ? { htmlContent: rich } : {}),
      fontSize: 18,
      color: 'rgba(0,0,0,0.85)',
      fontFamily: 'sans',
      textAlign: 'left',
    },
  })
  history.execute(cmd)
  if (cmd.id) store.setSelection([cmd.id])
  return Boolean(cmd.id)
}

/** Select pasted shapes and ease camera into view when they land off-screen. */
export function confirmPastedShapes(newIds, dimensions) {
  if (!newIds?.length) return
  const store = useCanvasStore.getState()
  store.setSelection(selectableTopIds(store.shapes, newIds))

  const bounds = getUnionBounds(newIds, store.shapes)
  if (!bounds) return

  const viewport = store.getViewport(dimensions.w, dimensions.h)
  if (isBoundsSufficientlyVisible(bounds, viewport)) return

  showExportToast(newIds.length === 1
    ? 'Pasted item outside view'
    : `Pasted ${newIds.length} items outside view`)

  const centerX = bounds.x + bounds.w / 2
  const centerY = bounds.y + bounds.h / 2
  const { camera } = store
  const fitW = Math.max(1, dimensions.w - PASTE_CAMERA_PADDING * 2)
  const fitH = Math.max(1, dimensions.h - PASTE_CAMERA_PADDING * 2)
  const fitZ = Math.min(camera.z, fitW / Math.max(bounds.w, 1), fitH / Math.max(bounds.h, 1))
  const shouldZoomOut =
    fitZ < camera.z
    && (bounds.w > viewport.w * PASTE_ZOOM_OUT_RATIO || bounds.h > viewport.h * PASTE_ZOOM_OUT_RATIO)

  if (shouldZoomOut) {
    const targetX = dimensions.w / 2 / fitZ - centerX
    const targetY = dimensions.h / 2 / fitZ - centerY
    store.animateToViewportRect(targetX, targetY, fitZ, PASTE_CAMERA_MS, dimensions.w, dimensions.h)
  } else {
    store.centerOnPoint(centerX, centerY, dimensions.w, dimensions.h, PASTE_CAMERA_MS)
  }
}

/**
 * Paste a batch of source shapes, returning new ids. Cross-board safe: strips
 * pageId/zIndex/parentId so shapes attach to the destination page and stack on
 * top. Paste preserves canvas-space position; if the result is offscreen, the
 * camera gently moves toward it after creation rather than rewriting placement.
 */
export function pasteShapes(sources, offset, options = {}) {
  const { recenterIfCrossPage = true, dimensions, pasteOffsetRef } = options
  if (!sources?.length) return []
  copyToastSeq += 1
  const store = useCanvasStore.getState()
  const currentPageId = store.currentPageId

  const isCrossPage =
    recenterIfCrossPage && sources.some(s => s.pageId && s.pageId !== currentPageId)

  const dx = offset
  const dy = offset

  // One undo step for the whole paste, mind-map edges and frame children included.
  const { newIds } = pasteShapeCopies(useCanvasStore, sources, { dx, dy, label: 'Paste' })

  // After a cross-page paste, mutate the clipboard sources in-place so subsequent
  // same-page pastes staircase from the new translated location instead of
  // re-centering on top of themselves.
  if (isCrossPage) {
    for (const s of sources) {
      s.pageId = currentPageId
      s.x = s.x + dx
      s.y = s.y + dy
    }
    if (pasteOffsetRef) pasteOffsetRef.current = 0
  }

  confirmPastedShapes(newIds, dimensions)
  return newIds
}

const clipboardSignatures = new WeakMap()

function shapesSignature(shapes) {
  return serializeShapes(shapes)
}

function rememberClipboardSignature(clipboardRef, sig) {
  clipboardSignatures.set(clipboardRef, { shapesRef: clipboardRef.current, sig })
}

function currentClipboardSignature(clipboardRef) {
  if (!clipboardRef.current?.length) return null
  const entry = clipboardSignatures.get(clipboardRef)
  if (entry && entry.shapesRef === clipboardRef.current) return entry.sig
  return shapesSignature(clipboardRef.current)
}

/** Copy selected shapes into internal, shared, and system clipboards. */
export function copySelectedShapes({ clipboardRef, pasteOffsetRef, gs }) {
  const ids = [...gs().selectedIds]
  if (!ids.length) return
  const liveShapes = withGroupContents(gs().shapes, ids)
  const rawJson = serializeShapes(liveShapes)
  let shapes = liveShapes
  if (rawJson !== null) {
    try { shapes = JSON.parse(rawJson) } catch { shapes = liveShapes }
  }
  clipboardRef.current = shapes
  rememberClipboardSignature(clipboardRef, rawJson)
  canvasClipboard.shapes = shapes
  pasteOffsetRef.current = 0
  const writePromise = writeSystemClipboard(shapes, rawJson)
  const seq = ++copyToastSeq
  notifyCopyToClipboard(shapes.length, rawJson?.length ?? 0, writePromise, seq)
}

function seedLocalClipboard(clipboardRef, pasteOffsetRef) {
  // Seed local ref from the module-level shared clipboard so a fresh
  // CanvasRoot (after navigating across boards) can paste even if the system
  // clipboard read is denied or empty.
  if (!clipboardRef.current.length && canvasClipboard.shapes.length) {
    clipboardRef.current = canvasClipboard.shapes
    rememberClipboardSignature(clipboardRef, shapesSignature(clipboardRef.current))
    pasteOffsetRef.current = 0
  }
  if (!clipboardRef.current.length) {
    const shared = readSharedClipboardShapes()
    if (shared.length) {
      clipboardRef.current = shared
      rememberClipboardSignature(clipboardRef, shapesSignature(clipboardRef.current))
      canvasClipboard.shapes = shared
      pasteOffsetRef.current = 0
    }
  }
}

function pasteFromInternalRef(clipboardRef, pasteOffsetRef, dimensions) {
  if (!clipboardRef.current.length) return
  pasteOffsetRef.current += 24
  pasteShapes(clipboardRef.current, pasteOffsetRef.current, { dimensions, pasteOffsetRef })
}

export function applyPastedTextOrShapes(text, html, { clipboardRef, pasteOffsetRef, dimensions }) {
  const shapesPayload = parseA6ShapesPayload(text)
  if (shapesPayload?.__a6_shapes__?.length) {
    const incoming = shapesPayload.__a6_shapes__
    const incomingSig = shapesSignature(incoming)
    const currentSig = currentClipboardSignature(clipboardRef)
    if (!incomingSig || incomingSig !== currentSig) {
      clipboardRef.current = incoming
      rememberClipboardSignature(clipboardRef, incomingSig)
      pasteOffsetRef.current = 0
    } else {
      rememberClipboardSignature(clipboardRef, incomingSig)
    }
  } else if (pasteClipboardText(text, html)) {
    clipboardRef.current = []
    clipboardSignatures.delete(clipboardRef)
    canvasClipboard.shapes = []
    pasteOffsetRef.current = 0
    return
  }
  pasteFromInternalRef(clipboardRef, pasteOffsetRef, dimensions)
}

async function upgradePastedImage(gs, shapeId, previewUrl, blob) {
  try {
    const { compressAndConvertImage } = await import('../../utils/imageCompression')
    const dataUrl = await compressAndConvertImage(blob)
    if (!dataUrl) return
    const still = gs().shapes[shapeId]
    if (still?.type === 'image' && still.props?.src === previewUrl) {
      gs().updateShape(shapeId, { props: { ...still.props, src: dataUrl } })
      import('../services/imageVisualSummaryQueue').then((m) =>
        m.scheduleImageVisualSummary(shapeId),
      )
    }
    const { revokeObjectUrlWhenUnused } = await import('../utils/imagePaintRegistry')
    revokeObjectUrlWhenUnused(previewUrl, {
      getState: useCanvasStore.getState,
      shapeId,
      holdMs: 8_000,
    })
    const { uploadAndSwapImageSrc } = await import('../utils/imageUpload')
    await uploadAndSwapImageSrc(useCanvasStore.getState, shapeId, dataUrl, 'Pasted image')
  } catch (e) {
    console.warn('[ImageUpload] Paste upgrade failed:', e?.message || e)
  }
}

function schedulePastedImage(gs, blob) {
  const previewUrl = URL.createObjectURL(blob)
  const previewImg = new Image()
  previewImg.onload = async () => {
    const scale = Math.min(1, DEFAULT_IMAGE_PLACE_MAX / Math.max(previewImg.width, previewImg.height))
    const w = Math.round(previewImg.width * scale)
    const h = Math.round(previewImg.height * scale)
    const spot = clearSpotInView(gs(), { w, h })
    const cmd = addShapeCommand(useCanvasStore.getState(), {
      type: 'image',
      x: spot.x,
      y: spot.y,
      w,
      h,
      props: {
        src: previewUrl,
        alt: 'Pasted image',
        naturalW: previewImg.width,
        naturalH: previewImg.height,
      },
    })
    history.execute(cmd)
    if (!cmd.id) return
    gs().setSelection([cmd.id])
    import('../services/imageVisualSummaryQueue').then((m) =>
      m.scheduleImageVisualSummary(cmd.id),
    )
    await upgradePastedImage(gs, cmd.id, previewUrl, blob)
  }
  previewImg.onerror = () => {
    try { URL.revokeObjectURL(previewUrl) } catch { /* ignore */ }
  }
  previewImg.src = previewUrl
}

async function pasteImageClipboardItem(items, gs) {
  for (const item of items) {
    const imageType = item.types.find(t => t.startsWith('image/'))
    if (!imageType) continue
    try {
      const blob = await item.getType(imageType)
      schedulePastedImage(gs, blob)
      return true
    } catch {
      /* try next item or fall through to text / internal clipboard */
    }
  }
  return false
}

async function readPlainAndHtmlFromItems(items) {
  let pastedText = ''
  let pastedHtml = ''
  for (const item of items) {
    if (!pastedText && item.types.includes('text/plain')) {
      pastedText = await item.getType('text/plain').then(b => b.text()).catch(() => '')
    }
    if (!pastedHtml && item.types.includes('text/html')) {
      pastedHtml = await item.getType('text/html').then(b => b.text()).catch(() => '')
    }
  }
  return { pastedText, pastedHtml }
}

function fallbackReadText(clipboardRef, pasteOffsetRef, dimensions) {
  if (!navigator.clipboard?.readText) {
    pasteFromInternalRef(clipboardRef, pasteOffsetRef, dimensions)
    return
  }
  navigator.clipboard.readText()
    .then((text) => applyPastedTextOrShapes(text, undefined, { clipboardRef, pasteOffsetRef, dimensions }))
    .catch(() => pasteFromInternalRef(clipboardRef, pasteOffsetRef, dimensions))
}

/** Paste image, text/HTML, A6 shape JSON, or internal clipboard on Cmd+V. */
export function runClipboardPaste({ clipboardRef, pasteOffsetRef, dimensions, gs }) {
  seedLocalClipboard(clipboardRef, pasteOffsetRef)

  if (navigator.clipboard?.read) {
    navigator.clipboard.read().then(async (items) => {
      if (await pasteImageClipboardItem(items, gs)) return
      const { pastedText, pastedHtml } = await readPlainAndHtmlFromItems(items)
      applyPastedTextOrShapes(pastedText, pastedHtml, { clipboardRef, pasteOffsetRef, dimensions })
    }).catch(() => fallbackReadText(clipboardRef, pasteOffsetRef, dimensions))
    return
  }

  fallbackReadText(clipboardRef, pasteOffsetRef, dimensions)
}
