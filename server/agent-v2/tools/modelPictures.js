/**
 * Pictures that ride back to the model on a tool result.
 * At most two, each a complete JPEG or PNG under a tight budget.
 * A data URL is never cut short, and a non-raster file is never sent.
 */

import { fitImageForVision } from './visionImage.js'
import { modelRasterMime } from '../fetchers/rasterImage.js'

export const MODEL_PICTURE_CAP = 2
export const MODEL_PICTURE_CHARS = 160_000

export function modelPictures(shots, { limit = MODEL_PICTURE_CAP, maxChars = MODEL_PICTURE_CHARS } = {}) {
  const out = []
  const cap = Math.max(0, Math.min(MODEL_PICTURE_CAP, Number(limit) || MODEL_PICTURE_CAP))
  for (const shot of shots || []) {
    if (out.length >= cap) break
    const bytes = shot?.bytes
    const mime = modelRasterMime(bytes)
    if (!mime) continue
    const dataUrl = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
    try {
      const fitted = fitImageForVision(dataUrl, { maxChars })
      if (!/^data:image\/(png|jpeg);base64,/.test(fitted)) continue
      out.push({ dataUrl: fitted, key: shot.url || shot.imageUrl || shot.key || '' })
    } catch {
      /* skip a file we cannot shrink into a real image */
    }
  }
  return out
}
