/**
 * Cached image caption projection for Tier-0 Em context (A6-303).
 *
 * Background describe writes meta.visualSummary; this module projects a compact
 * ID → short-caption map into the system prompt so Em can do coarse thematic
 * clustering without re-running see_image on every image.
 */

/** Short caption slice for the always-on Tier-0 caption map. */
export const IMAGE_CAPTION_INDEX_CHARS = 120

/** Max images listed in the dedicated caption section (27-sketch boards + headroom). */
export const IMAGE_CAPTION_INDEX_MAX = 64

/**
 * Normalize a cached caption for prompt projection.
 * @param {unknown} value
 * @param {number} [maxChars]
 * @returns {string|null}
 */
export function shortImageCaption(value, maxChars = IMAGE_CAPTION_INDEX_CHARS) {
  if (typeof value !== 'string') return null
  const trimmed = value.replace(/\s+/g, ' ').trim()
  if (!trimmed) return null
  if (trimmed.length <= maxChars) return trimmed
  return `${trimmed.slice(0, Math.max(0, maxChars - 1))}…`
}

/**
 * Collect image shapes that need (or have) semantic captions.
 * @param {Array<{ id?: string, type?: string, visualSummary?: string, summary?: string, alt?: string, meta?: object }>} shapes
 */
export function listSceneImages(shapes) {
  return (shapes || []).filter((s) => s && s.type === 'image' && typeof s.id === 'string')
}

/**
 * Resolve the best available cached caption on a scene-serialized image shape.
 * Supports standard (visualSummary) and compact (summary / residual visualSummary) forms.
 */
export function resolveImageCaption(shape) {
  if (!shape || shape.type !== 'image') return null
  return (
    shortImageCaption(shape.visualSummary)
    || shortImageCaption(shape.meta?.visualSummary)
    || null
  )
}

/**
 * Required semantic coverage for summaryComplete: every image has a cached caption.
 * Non-image scenes are vacuously covered.
 *
 * @param {{ shapes?: Array, _compacted?: boolean, shapeCount?: number }|null|undefined} scene
 * @param {{ maxShapeCount?: number }} [opts]
 * @returns {{ complete: boolean, imageCount: number, captionedCount: number, missingIds: string[] }}
 */
export function computeImageSemanticCoverage(scene, opts = {}) {
  const maxShapeCount = opts.maxShapeCount ?? 40
  const shapes = scene?.shapes || []
  const images = listSceneImages(shapes)
  const missingIds = []
  let captionedCount = 0

  for (const img of images) {
    const caption = resolveImageCaption(img)
    if (caption) captionedCount += 1
    else missingIds.push(img.id)
  }

  const complete = Boolean(
    scene
    && !scene._compacted
    && Number(scene.shapeCount ?? shapes.length) <= maxShapeCount
    && missingIds.length === 0,
  )

  return {
    complete,
    imageCount: images.length,
    captionedCount,
    missingIds,
  }
}

/**
 * Whether the prompt scene summaries are complete enough to skip observe_canvas
 * for small boards (A6-303: requires image caption coverage, not just shape count).
 */
export function computeSummaryComplete(scene) {
  return computeImageSemanticCoverage(scene).complete
}

/**
 * Build Tier-0 prompt lines: compact ID → caption map for every relevant image.
 *
 * `look` is how Em reads an image's pixels: 'see_image' (default), 'glance'
 * (glance on one image's id, the lean profiles), or 'none' (no tool can look).
 *
 * @param {Array} shapes - scene.shapes
 * @param {{ look?: 'see_image'|'glance'|'none' }} [opts]
 * @returns {string[]}
 */
export function buildImageCaptionIndexLines(shapes, { look = 'see_image' } = {}) {
  const images = listSceneImages(shapes)
  if (!images.length) return []

  const howToLook = {
    see_image: 'Use these ID → caption pairs for thematic grouping/clustering. Do NOT call `see_image` on every image when captions cover the set. Default `see_image` returns the cached caption; set `deep: true` only for missing captions, OCR/text extraction, or captions too ambiguous for the question.',
    glance: 'Use these ID → caption pairs for thematic grouping/clustering. To read what is in one image (missing caption, its text, a diagram), call `glance` with target "shapeIds" and that one image\'s id; do not look at every image when captions cover the set.',
    none: 'Use these ID → caption pairs for thematic grouping/clustering. They are all you can know about an image this turn.',
  }[look] || ''
  const eligible = { see_image: 'eligible for see_image', glance: 'glance on its id can read it', none: 'nothing more is known' }[look]
  const lines = [
    '',
    '### Image captions (cached — prefer for coarse themes)',
    howToLook,
  ]

  const listed = images.slice(0, IMAGE_CAPTION_INDEX_MAX)
  for (const img of listed) {
    const caption = resolveImageCaption(img)
    if (caption) {
      lines.push(`${img.id}: ${caption}`)
    } else {
      lines.push(`${img.id}: (no cached caption — ${eligible})`)
    }
  }

  if (images.length > IMAGE_CAPTION_INDEX_MAX) {
    lines.push(`... ${images.length - IMAGE_CAPTION_INDEX_MAX} more images not listed.${look === 'see_image' ? ' Use observe_canvas / see_image selectively.' : ''}`)
  }

  const missing = images.filter((img) => !resolveImageCaption(img)).length
  if (missing > 0 && missing < images.length) {
    lines.push(`Caption coverage: ${images.length - missing}/${images.length} cached; ${missing} missing.`)
  } else if (missing === 0) {
    lines.push(`Caption coverage: ${images.length}/${images.length} cached.`)
  }

  return lines
}

export function appendImageCaptionIndex(parts, shapes, opts) {
  for (const line of buildImageCaptionIndexLines(shapes, opts)) {
    parts.push(line)
  }
}
