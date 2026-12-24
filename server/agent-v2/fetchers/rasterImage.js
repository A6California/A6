/**
 * Which captured bytes are a photo the model can read.
 * SVG and AVIF never qualify. WebP stays on the board, but this path cannot
 * resize it, so it is not sent. Line art and tiny icons are dropped.
 */

import { decodeRgba } from '../tools/visionImage.js'

export function sniffImageMime(bytes) {
  if (!bytes || bytes.length < 12) return ''
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'image/jpeg'
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return 'image/png'
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif'
  if (bytes.slice(0, 4).toString('ascii') === 'RIFF' && bytes.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return ''
}

/** PNG and JPEG only. Everything else is left off the model payload. */
export function modelRasterMime(bytes) {
  const mime = sniffImageMime(bytes)
  return mime === 'image/jpeg' || mime === 'image/png' ? mime : ''
}

/**
 * Flat artwork: a handful of colors on a mostly empty field, or a tiny bitmap.
 * A product photo, even on a white field, has many color buckets.
 */
export function looksLikeLineArt(bytes, mime) {
  const kind = mime || sniffImageMime(bytes)
  if (kind !== 'image/jpeg' && kind !== 'image/png') return false
  const pixels = decodeRgba(bytes, kind)
  if (!pixels || pixels.width < 2 || pixels.height < 2) return false
  // A square under 96px is an icon. A 72×96 file can still be a real picture
  // shown large on the page, so one short side is not enough to drop it.
  if (pixels.width < 96 && pixels.height < 96) return true
  const { data, width, height } = pixels
  const step = Math.max(4, Math.floor((width * height) / 2500) * 4)
  const buckets = new Set()
  let n = 0
  let blank = 0
  for (let i = 0; i < data.length; i += step) {
    n += 1
    const a = data[i + 3]
    if (a < 16) { blank += 1; continue }
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    if (r > 248 && g > 248 && b > 248) { blank += 1; continue }
    buckets.add(`${r >> 5},${g >> 5},${b >> 5}`)
  }
  if (!n) return false
  return buckets.size <= 5 && blank / n > 0.55
}
