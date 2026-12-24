/**
 * A plain rasteriser for the SVG that Em's kit draws: filled and stroked
 * paths in flat colours, painted in order. It exists so the runtime, which
 * has no browser, can still say how close a redraw is to the picture it
 * redraws (shared/imageMeasure.js, compareImages). It is not a renderer:
 * no text, gradients, opacity, clipping or antialiasing. Hard-edged pixels
 * are enough for a comparison that forgives two pixels.
 *
 * Pure: markup in, RGBA out.
 */
import { flattenSeg, readSvgGeometry } from './svgGeometry.js'

const PAPER = [253, 252, 251]
const NAMED = { black: [0, 0, 0], white: [255, 255, 255], currentcolor: [26, 26, 26] }

/** A flat colour as [r, g, b], or null for none, transparent, or anything this does not read. */
export function parseColour(value) {
  const text = String(value ?? '').trim().toLowerCase()
  if (NAMED[text]) return NAMED[text]
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text)
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map(c => c + c).join('') : hex[1]
    return [0, 2, 4].map(i => parseInt(digits.slice(i, i + 2), 16))
  }
  const rgb = /^rgb\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*\)$/.exec(text)
  return rgb ? rgb.slice(1).map(Number) : null
}

/** A gradient fill as one flat colour, the mean of its stops: near enough to judge a redraw's shapes by. */
function gradientColour(markup, fill) {
  const id = /^url\(#([^)]+)\)$/.exec(String(fill ?? '').trim())?.[1]
  if (!id) return null
  const body = new RegExp(`<(linear|radial)Gradient[^>]*\\sid="${id.replace(/[^\w-]/g, '')}"[^>]*>([\\s\\S]*?)</\\1Gradient>`).exec(markup)?.[2]
  const stops = [...(body || '').matchAll(/stop-color="([^"]+)"/g)].map(match => parseColour(match[1])).filter(Boolean)
  return stops.length ? [0, 1, 2].map(c => Math.round(stops.reduce((sum, rgb) => sum + rgb[c], 0) / stops.length)) : null
}

/** Fill the inside of the rings on every scanline: even-odd, or by winding number. */
function fillRings(image, rings, colour, evenOdd) {
  const { width, height, data } = image
  let [top, bottom] = [Infinity, -Infinity]
  for (const ring of rings) for (const p of ring) { top = Math.min(top, p[1]); bottom = Math.max(bottom, p[1]) }
  for (let y = Math.max(0, Math.floor(top)); y <= Math.min(height - 1, Math.ceil(bottom)); y += 1) {
    const at = y + 0.5
    const hits = []
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i += 1) {
        const [a, b] = [ring[i], ring[(i + 1) % ring.length]]
        if ((a[1] <= at) === (b[1] <= at)) continue
        hits.push({ x: a[0] + ((at - a[1]) * (b[0] - a[0])) / (b[1] - a[1]), dir: b[1] > a[1] ? 1 : -1 })
      }
    }
    hits.sort((p, q) => p.x - q.x)
    let winding = 0
    for (let i = 0; i + 1 < hits.length; i += 1) {
      winding += hits[i].dir
      if (evenOdd ? i % 2 !== 0 : winding === 0) continue
      const [from, to] = [Math.max(0, Math.round(hits[i].x)), Math.min(width, Math.round(hits[i + 1].x))]
      for (let x = from; x < to; x += 1) data.set(colour, (y * width + x) * 4)
    }
  }
}

/** Paint every pixel within half the stroke width of the polyline. */
function strokeLine(image, points, half, colour) {
  const { width, height, data } = image
  const reach = Math.max(half, 0.5)
  for (let i = 0; i + 1 < points.length; i += 1) {
    const [a, b] = [points[i], points[i + 1]]
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
    const length2 = dx * dx + dy * dy || 1
    const [x0, x1] = [Math.max(0, Math.floor(Math.min(a[0], b[0]) - reach)), Math.min(width - 1, Math.ceil(Math.max(a[0], b[0]) + reach))]
    const [y0, y1] = [Math.max(0, Math.floor(Math.min(a[1], b[1]) - reach)), Math.min(height - 1, Math.ceil(Math.max(a[1], b[1]) + reach))]
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const t = Math.max(0, Math.min(1, ((x + 0.5 - a[0]) * dx + (y + 0.5 - a[1]) * dy) / length2))
        if (Math.hypot(x + 0.5 - a[0] - t * dx, y + 0.5 - a[1] - t * dy) <= reach) data.set(colour, (y * width + x) * 4)
      }
    }
  }
}

/**
 * @param {string} markup  one <svg>…</svg>
 * @param {{ width?: number, height?: number, background?: number[] }} [options]
 *   The picture is drawn `width` pixels wide (its own width when left out),
 *   its height in proportion unless given.
 * @returns {{ data: Uint8ClampedArray, width: number, height: number } | null} null when there is nothing to size it by
 */
/** One element's fill, then its stroke, in flat colours. */
function paintElement(image, markup, element, rings, k) {
  const fill = element.filled ? parseColour(element.fill) || gradientColour(markup, element.fill) : null
  if (fill) fillRings(image, rings.map(ring => ring.points), [...fill, 255], element.fillRule === 'evenodd')
  const stroke = element.stroked ? parseColour(element.stroke) : null
  if (!stroke) return
  const half = (element.strokeWidth * k) / 2
  for (const ring of rings) strokeLine(image, ring.closed ? [...ring.points, ring.points[0]] : ring.points, half, [...stroke, 255])
}

export function rasterSvg(markup, { width, height, background = PAPER } = {}) {
  const geometry = readSvgGeometry(markup)
  if (!geometry?.size) return null
  const w = Math.max(1, Math.round(width || geometry.size.w))
  const h = Math.max(1, Math.round(height || (w * geometry.size.h) / geometry.size.w))
  const [kx, ky] = [w / geometry.size.w, h / geometry.size.h]
  const image = { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }
  for (let i = 0; i < w * h; i += 1) image.data.set([...background, 255], i * 4)
  for (const element of geometry.elements) {
    const rings = element.subpaths.map(sub => ({
      closed: sub.closed,
      points: sub.segs.flatMap((seg, i) => (i === 0 ? flattenSeg(seg, 10) : flattenSeg(seg, 10).slice(1))).map(p => [p[0] * kx, p[1] * ky]),
    }))
    paintElement(image, markup, element, rings, Math.sqrt(kx * ky))
  }
  return image
}
