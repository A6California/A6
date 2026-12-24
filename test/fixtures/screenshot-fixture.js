import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'

export const FIXTURE_PATH = fileURLToPath(new URL('./journal-summary.png', import.meta.url))

/** Strings printed in journal-summary.png. */
export const FIXTURE_TEXT = [
  'Journal summary',
  'Heron count: 47',
  'Ferry leaves at 9:15',
  'Budget left: 3,820 NOK',
  'Ingrid',
  'zine draft',
]

/** The phrases Em used when it could not read Espen's pasted screenshot. */
export const FAILURE_PHRASES = [/blank/i, /grey rectangle/i, /gray rectangle/i, /read failed/i, /finished loading/i]

/**
 * The fixture at 2× with faint sensor-like noise: a retina screenshot whose
 * PNG is well over the 480,000-character vision budget, like a real paste.
 */
export function retinaScreenshotPng() {
  const src = PNG.sync.read(readFileSync(FIXTURE_PATH))
  const out = new PNG({ width: src.width * 2, height: src.height * 2 })
  let seed = 7
  const noise = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return (seed % 7) - 3
  }
  for (let y = 0; y < out.height; y += 1) {
    for (let x = 0; x < out.width; x += 1) {
      const i = ((y >> 1) * src.width + (x >> 1)) * 4
      const o = (y * out.width + x) * 4
      for (let c = 0; c < 3; c += 1) out.data[o + c] = Math.max(0, Math.min(255, src.data[i + c] + noise()))
      out.data[o + 3] = 255
    }
  }
  return PNG.sync.write(out)
}

/**
 * Decode a PNG or JPEG data URL and measure it. Throws when it does not
 * decode (a cut-off base64 payload throws here).
 */
export function imageStats(dataUrl) {
  const [, mime, b64] = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl) || []
  if (!mime) throw new Error('not a base64 data URL')
  const bytes = Buffer.from(b64, 'base64')
  const img = /jpe?g/.test(mime) ? jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true }) : PNG.sync.read(bytes)
  let sum = 0
  let sumSq = 0
  let dark = 0
  const n = img.width * img.height
  for (let i = 0; i < img.data.length; i += 4) {
    const lum = 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2]
    sum += lum
    sumSq += lum * lum
    if (lum < 80) dark += 1
  }
  const mean = sum / n
  return { mime, width: img.width, height: img.height, stddev: Math.sqrt(sumSq / n - mean * mean), darkShare: dark / n }
}
