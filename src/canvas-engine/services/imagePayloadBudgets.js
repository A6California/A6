export const DESCRIBE_IMAGE_MAX_DATA_URL_CHARS = 500_000

/** Describe-image output limits (+10% vs 2026-06 baseline). Shared by API, client queue, scene contract. */
export const VISUAL_SUMMARY_CAPTION_PROMPT_CHARS = 264
export const VISUAL_SUMMARY_CAPTION_OUTPUT_CHARS = 352
export const VISUAL_SUMMARY_CAPTION_STORE_CHARS = 440
export const VISUAL_SUMMARY_CAPTION_MAX_TOKENS = 132
export const VISUAL_SUMMARY_DETAILED_OUTPUT_CHARS = 2200
export const VISUAL_SUMMARY_DETAILED_STORE_CHARS = 2200
export const VISUAL_SUMMARY_DETAILED_MAX_TOKENS = 880
export const VISUAL_SUMMARY_DETAILED_SCENE_CHARS = 1100
export const VISUAL_SUMMARY_DETAILED_WATCHER_CHARS = 550
/** On-demand see_image tool (separate from background describe). */
export const SEE_IMAGE_MAX_RESPONSE_CHARS = 3300

// Leave headroom for JSON envelope and transport variance.
export const DESCRIBE_IMAGE_TARGET_CHARS = {
  caption: 230_000,
  detailed: 430_000,
}

export const DESCRIBE_IMAGE_RETRY_PRESETS = {
  caption: [
    { maxDimension: 640, quality: 0.88, maxSizeBinary: 180 * 1024, mimeType: 'image/webp', allowTransparencyLoss: true },
    { maxDimension: 560, quality: 0.82, maxSizeBinary: 140 * 1024, mimeType: 'image/jpeg', allowTransparencyLoss: true },
    { maxDimension: 480, quality: 0.75, maxSizeBinary: 115 * 1024, mimeType: 'image/jpeg', allowTransparencyLoss: true },
  ],
  detailed: [
    { maxDimension: 1024, quality: 0.9, maxSizeBinary: 320 * 1024, mimeType: 'image/webp', allowTransparencyLoss: true },
    { maxDimension: 920, quality: 0.86, maxSizeBinary: 270 * 1024, mimeType: 'image/jpeg', allowTransparencyLoss: true },
    { maxDimension: 820, quality: 0.8, maxSizeBinary: 220 * 1024, mimeType: 'image/jpeg', allowTransparencyLoss: true },
  ],
}

/** Ends a detailed caption that was stored cut short, so a reader knows the image goes on. */
export const CAPTION_CUT_NOTE = '… (cut off: the cached caption stops here; the image goes on)'

/** A detailed caption cut to VISUAL_SUMMARY_DETAILED_STORE_CHARS, marked when it was cut. */
export function clipDetailedCaption(text) {
  const value = String(text ?? '')
  if (value.length <= VISUAL_SUMMARY_DETAILED_STORE_CHARS) return value
  return `${value.slice(0, VISUAL_SUMMARY_DETAILED_STORE_CHARS - CAPTION_CUT_NOTE.length).trimEnd()}${CAPTION_CUT_NOTE}`
}

/**
 * A stored detailed caption as a reader gets it, at most `maxChars` long.
 * Marked cut when this slice cuts it, or when it was stored before marks and
 * fills the store cap (the describe call stops at the same 2,200 characters,
 * so one that ends exactly there is taken as cut).
 */
export function detailedCaptionForReading(text, maxChars = VISUAL_SUMMARY_DETAILED_STORE_CHARS) {
  const value = String(text ?? '').trim()
  if (!value) return ''
  if (value.endsWith(CAPTION_CUT_NOTE)) {
    if (value.length <= maxChars) return value
  } else if (value.length <= maxChars && String(text).length < VISUAL_SUMMARY_DETAILED_STORE_CHARS) {
    return value
  }
  const body = value.endsWith(CAPTION_CUT_NOTE) ? value.slice(0, -CAPTION_CUT_NOTE.length) : value
  return `${body.slice(0, Math.max(0, maxChars - CAPTION_CUT_NOTE.length)).trimEnd()}${CAPTION_CUT_NOTE}`
}
