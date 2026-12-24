/**
 * Fit a board image into the vision request budget without breaking it.
 *
 * Small data URLs pass through. Larger PNG/JPEG images are decoded, shrunk
 * so the longer side is at most `maxSide`, flattened onto white and encoded
 * as JPEG until the data URL fits `maxChars`. A data URL is never cut short:
 * a truncated base64 payload is a corrupt image the model cannot read.
 */

import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'

export const VISION_MAX_DATA_URL_CHARS = 480_000
export const VISION_MAX_SIDE = 1536
const STEPS = [
  { side: VISION_MAX_SIDE, quality: 85 },
  { side: 1280, quality: 80 },
  { side: 1024, quality: 75 },
  { side: 768, quality: 70 },
]

export function parseDataUrl(dataUrl) {
  const match = /^data:([^;,]+)(;base64)?,/.exec(dataUrl || '')
  if (!match || !match[2]) return null
  return { mime: match[1].toLowerCase(), bytes: Buffer.from(dataUrl.slice(match[0].length), 'base64') }
}

/** Read EXIF Orientation tag (1..8) from a JPEG buffer, or 1 if absent. */
export function readJpegExifOrientation(buf) {
  if (!buf || buf.length < 12 || buf[0] !== 0xff || buf[1] !== 0xd8) return 1
  let off = 2
  while (off + 4 <= buf.length && buf[off] === 0xff) {
    const marker = buf[off + 1]
    if (marker === 0xda || marker === 0xd9) break
    const len = buf.readUInt16BE(off + 2)
    if (len < 2 || off + 2 + len > buf.length) break
    if (marker === 0xe1 && buf.subarray(off + 4, off + 10).toString('ascii') === 'Exif\0\0') {
      return parseTiffOrientation(buf, off + 10)
    }
    off += 2 + len
  }
  return 1
}

function parseTiffOrientation(buf, tiff) {
  if (tiff + 8 > buf.length) return 1
  const le = buf.subarray(tiff, tiff + 2).toString('ascii') === 'II'
  const u16 = (p) => (le ? buf.readUInt16LE(p) : buf.readUInt16BE(p))
  const u32 = (p) => (le ? buf.readUInt32LE(p) : buf.readUInt32BE(p))
  const ifd = tiff + u32(tiff + 4)
  if (ifd + 2 > buf.length) return 1
  const count = u16(ifd)
  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + i * 12
    if (entry + 12 > buf.length) break
    if (u16(entry) === 0x0112) {
      const val = u16(entry + 8)
      return val >= 1 && val <= 8 ? val : 1
    }
  }
  return 1
}

function mapOrientedCoord(x, y, w, h, orientation) {
  if (orientation === 2) return [w - 1 - x, y]
  if (orientation === 3) return [w - 1 - x, h - 1 - y]
  if (orientation === 4) return [x, h - 1 - y]
  if (orientation === 5) return [y, x]
  if (orientation === 6) return [h - 1 - y, x]
  if (orientation === 7) return [h - 1 - y, w - 1 - x]
  if (orientation === 8) return [y, w - 1 - x]
  return [x, y]
}

/** Apply EXIF orientation (1..8) to a decoded RGBA buffer so vision sees upright pixels. */
export function orientRgba(src, orientation) {
  if (!orientation || orientation === 1) return src
  const swapped = orientation >= 5 && orientation <= 8
  const outW = swapped ? src.height : src.width
  const outH = swapped ? src.width : src.height
  const out = Buffer.alloc(outW * outH * 4)
  for (let y = 0; y < src.height; y += 1) {
    for (let x = 0; x < src.width; x += 1) {
      const [dx, dy] = mapOrientedCoord(x, y, src.width, src.height, orientation)
      const si = (y * src.width + x) * 4
      const di = (dy * outW + dx) * 4
      out[di] = src.data[si]
      out[di + 1] = src.data[si + 1]
      out[di + 2] = src.data[si + 2]
      out[di + 3] = src.data[si + 3]
    }
  }
  return { width: outW, height: outH, data: out }
}

/** RGBA pixels for a PNG or JPEG (upright after EXIF orientation), or null when decode fails. */
export function decodeRgba(bytes, mime) {
  try {
    if (/jpe?g/.test(mime)) {
      const orientation = readJpegExifOrientation(bytes)
      const img = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024 })
      return orientRgba({ width: img.width, height: img.height, data: img.data }, orientation)
    }
    if (/png/.test(mime)) return PNG.sync.read(bytes)
  } catch {
    return null
  }
  return null
}

/** Box-filter down so the longer side is at most `max`, composited onto white. */
export function shrinkOntoWhite(src, max) {
  const k = Math.max(1, Math.max(src.width, src.height) / max)
  const w = Math.max(1, Math.round(src.width / k))
  const h = Math.max(1, Math.round(src.height / k))
  const out = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y += 1) {
    const sy0 = Math.floor(y * k)
    const sy1 = Math.min(src.height, Math.max(sy0 + 1, Math.floor((y + 1) * k)))
    for (let x = 0; x < w; x += 1) {
      const sx0 = Math.floor(x * k)
      const sx1 = Math.min(src.width, Math.max(sx0 + 1, Math.floor((x + 1) * k)))
      let r = 0
      let g = 0
      let b = 0
      let n = 0
      for (let sy = sy0; sy < sy1; sy += 1) {
        for (let sx = sx0; sx < sx1; sx += 1) {
          const i = (sy * src.width + sx) * 4
          const a = src.data[i + 3] / 255
          r += src.data[i] * a + 255 * (1 - a)
          g += src.data[i + 1] * a + 255 * (1 - a)
          b += src.data[i + 2] * a + 255 * (1 - a)
          n += 1
        }
      }
      const o = (y * w + x) * 4
      out[o] = Math.round(r / n)
      out[o + 1] = Math.round(g / n)
      out[o + 2] = Math.round(b / n)
      out[o + 3] = 255
    }
  }
  return { width: w, height: h, data: out }
}

/**
 * @returns {string} a complete data URL no longer than `maxChars`
 * @throws when the image is too large and cannot be decoded or shrunk enough
 */
export function fitImageForVision(dataUrl, { maxChars = VISION_MAX_DATA_URL_CHARS } = {}) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    throw new Error('Expected an image data URL')
  }
  if (dataUrl.length <= maxChars) return dataUrl
  const parsed = parseDataUrl(dataUrl)
  const pixels = parsed ? decodeRgba(parsed.bytes, parsed.mime) : null
  if (!pixels) throw new Error(`Image is too large to send and ${parsed?.mime || 'its format'} cannot be resized here`)
  for (const { side, quality } of STEPS) {
    const small = shrinkOntoWhite(pixels, side)
    const encoded = jpeg.encode(small, quality).data
    const url = `data:image/jpeg;base64,${Buffer.from(encoded).toString('base64')}`
    if (url.length <= maxChars) return url
  }
  throw new Error('Image is still too large to send after resizing')
}

const ASSET_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }

/**
 * A board image's own pixels as a data URL that fits a vision request, or
 * `{ error }`. Uses the original kept in `storeState.imageSources` (the
 * scene's copy is cut to '[image]'), reading `a6-asset://` refs from the vault.
 */
export async function boardImageForVision(storeState, shapeId, { vaultRoot = null } = {}) {
  const shape = storeState?.shapes?.[shapeId]
  if (!shape) return { error: `${shapeId} is not on the board` }
  if (shape.type !== 'image') return { error: `${shapeId} is a ${shape.type}, not an image` }
  let src = storeState?.imageSources?.[shapeId] || shape.props?.src
  if (typeof src !== 'string' || !src) return { error: 'the image has no picture data' }
  if (src.startsWith('a6-asset://')) {
    if (!vaultRoot) return { error: 'the image file is not reachable here' }
    const { readAsset, parseAssetHref } = await import('../../../src/vault/assets.js')
    const hash = parseAssetHref(src)
    const asset = hash ? await readAsset(vaultRoot, hash).catch(() => null) : null
    const mime = ASSET_MIME[String(asset?.abs || '').split('.').pop()?.toLowerCase()]
    if (!asset?.bytes || !mime) return { error: 'the image file is missing or in a format that cannot be read' }
    src = `data:${mime};base64,${asset.bytes.toString('base64')}`
  }
  if (/^https?:\/\//i.test(src)) return { dataUrl: src, mime: null }
  if (!src.startsWith('data:image/')) return { error: 'the image file is not reachable here' }
  try {
    const dataUrl = fitImageForVision(src)
    return { dataUrl, mime: parseDataUrl(dataUrl)?.mime || null }
  } catch (error) {
    return { error: String(error?.message || 'the image could not be resized').slice(0, 120) }
  }
}
