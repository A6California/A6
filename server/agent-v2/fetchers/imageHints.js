/**
 * What the brief tells capture about the images to take.
 *
 *   graphics  the brief asks for crests, logos, icons or other marks: keep
 *             small square marks and icon-named files the photo filter drops.
 *   tokens    the brief's words: an image whose alt text, file name or
 *             caption names one is preferred over an equal one that does not.
 */

import { looksLikeLogoImage } from './captureSection.js'

const MAX_TOKENS = 12
// An image that names the brief counts double against one of the same size that does not.
const BRIEF_LIFT = 2

/** { graphics, tokens } from capture options; anything else is dropped. */
export function normalizeImageHints(options = {}) {
  const tokens = (Array.isArray(options?.tokens) ? options.tokens : [])
    .map((token) => String(token || '').toLowerCase().trim())
    .filter((token) => /^[a-z0-9]{4,}$/.test(token))
    .slice(0, MAX_TOKENS)
  return { graphics: options?.graphics === true, tokens }
}

/** "crests" → "crest": a plural brief word still finds the singular file name. */
function stem(token) {
  return token.length > 4 && token.endsWith('s') ? token.slice(0, -1) : token
}

function imageText(item) {
  let path = String(item?.url || item?.src || '')
  try {
    path = decodeURIComponent(path)
  } catch { /* keep the raw address */ }
  return `${item?.alt || ''} ${item?.near || ''} ${path}`.toLowerCase()
}

/** True when the image's alt text, caption or address names a brief word. */
export function imageNamesBrief(item, tokens = []) {
  const text = imageText(item)
  return tokens.some((token) => text.includes(stem(token)))
}

function stripShaped(item) {
  const w = Number(item?.width) || 0
  const h = Number(item?.height) || 0
  return w > 0 && h > 0 && (w / h > 3 || w / h < 1 / 3)
}

/**
 * Page images in the order capture should fetch them. Logos and icons are
 * dropped unless the brief asks for graphics (then only banner strips go).
 * The page's own ranking (`score`, else area) is kept, lifted for an image
 * that names the brief.
 */
export function orderAssetCandidates(found, hints = {}) {
  const { graphics, tokens } = normalizeImageHints(hints)
  const list = (Array.isArray(found) ? found : [])
    .filter((item) => (graphics ? !stripShaped(item) : !looksLikeLogoImage(item)))
  const value = (item) => {
    const base = Number(item.score) || Number(item.area) || 0
    return imageNamesBrief(item, tokens) ? base * BRIEF_LIFT : base
  }
  return list
    .map((item, index) => ({ item, index, value: value(item) }))
    .sort((a, b) => b.value - a.value || a.index - b.index)
    .map(({ item }) => item)
}
