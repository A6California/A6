/**
 * Tracks which src each ImageShape is currently painting.
 *
 * Upload paths place a blob: preview, then upgrade to data:/https:.
 * Revoking the object URL before paint has moved off it blanks the shape
 * (especially under batch upload load when HTTPS decode is slow).
 */

/** @type {Map<string, string>} */
const paintedByShapeId = new Map()

/**
 * @param {string} shapeId
 * @param {string | null | undefined} src
 */
export function setImagePaintedSrc(shapeId, src) {
  if (!shapeId) return
  if (!src) {
    paintedByShapeId.delete(shapeId)
    return
  }
  paintedByShapeId.set(shapeId, src)
}

/**
 * @param {string} shapeId
 * @returns {string | null}
 */
export function getImagePaintedSrc(shapeId) {
  return paintedByShapeId.get(shapeId) ?? null
}

function anyShapeUsesUrl(getState, url) {
  if (typeof getState !== 'function') return false
  const shapes = getState()?.shapes
  if (!shapes) return false
  for (const shape of Object.values(shapes)) {
    if (shape?.props?.src === url) return true
  }
  return false
}

function anyPaintedUsesUrl(url) {
  for (const painted of paintedByShapeId.values()) {
    if (painted === url) return true
  }
  return false
}

function safeRevokeObjectUrl(url) {
  try { URL.revokeObjectURL(url) } catch { /* ignore */ }
}

/**
 * Revoke a blob:/object URL only after all shapes (and all painted bitmaps)
 * have moved on — never on a short fixed timer alone, and never at maxMs while
 * any live shape still points to it.
 *
 * @param {string} url
 * @param {object} [opts]
 * @param {() => { shapes?: Record<string, any> }} [opts.getState]
 * @param {string} [opts.shapeId]
 * @param {number} [opts.holdMs] - minimum wait after props.src leaves the URL
 * @param {number} [opts.maxMs] - absolute safety cap for orphaned painted entries
 */
export function revokeObjectUrlWhenUnused(url, opts = {}) {
  if (!url || typeof url !== 'string' || !url.startsWith('blob:')) return
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return

  const {
    getState,
    holdMs = 8_000,
    maxMs = 120_000,
  } = opts

  const started = Date.now()
  let propsLeftAt = null

  const attempt = () => {
    const elapsed = Date.now() - started
    const propsStillPointHere = anyShapeUsesUrl(getState, url)
    const paintedStillHere = anyPaintedUsesUrl(url)

    if (propsStillPointHere) {
      propsLeftAt = null
    } else if (propsLeftAt == null) {
      propsLeftAt = Date.now()
    }

    const heldLongEnough =
      propsLeftAt != null && Date.now() - propsLeftAt >= holdMs

    if (!propsStillPointHere && !paintedStillHere && heldLongEnough) {
      safeRevokeObjectUrl(url)
      return
    }

    if (elapsed >= maxMs) {
      if (!propsStillPointHere) safeRevokeObjectUrl(url)
      return
    }

    setTimeout(attempt, 500)
  }

  setTimeout(attempt, Math.min(holdMs, 1000))
}
