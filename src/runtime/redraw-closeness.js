/**
 * How close a redraw is to the picture it redraws, said with the edit.
 *
 * A kit program that rebuilds a picture names it: drawing({ redraws: '<image
 * id>' }) writes data-redraws on the SVG. When an edit creates or changes such
 * a graphic, this compares it with that picture (both on the open board) and
 * adds one line to the edit's answer: the share of the picture's ink the
 * redraw matches, what is missing or extra, and where. Em then fixes the right
 * part without looking again.
 *
 * Runs in the runtime: the picture is decoded from the vault and the SVG is
 * rasterised by shared/svgRaster.js, so no window is needed.
 */
import { compareImages, worstAreas } from '../../shared/imageMeasure.js'
import { rasterSvg } from '../../shared/svgRaster.js'
import { withoutProgram } from '../../shared/svgKitProgram.js'
import { readSvgGeometry } from '../../shared/svgGeometry.js'
import { boardImagePixels } from './canvas-bash-script.js'

const COMPARE_SIDE = 420 // px on the longer side: enough to place a miss, cheap enough for every edit
const TOLERANCE = 2 // px: a thin line this close to the picture's is the same line

/** The id of the picture an SVG source says it redraws, or null. */
export function redrawTargetOf(source) {
  const root = /<svg\b[^>]*>/.exec(String(source ?? ''))
  const named = root && /\sdata-redraws="([^"]+)"/.exec(root[0])
  return named ? named[1] : null
}

/** The part of the picture a study redraws, { x, y, w, h } in picture pixels, or null for the whole picture. */
export function redrawCropOf(source) {
  const root = /<svg\b[^>]*>/.exec(String(source ?? ''))
  const named = root && /\sdata-redraws-crop="([^"]+)"/.exec(root[0])
  const [x, y, w, h] = named ? named[1].split(/[\s,]+/).map(Number) : []
  return [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0 ? { x, y, w, h } : null
}

function cropImage(image, box) {
  const [x0, y0] = [Math.max(0, Math.round(box.x)), Math.max(0, Math.round(box.y))]
  const [w, h] = [Math.min(image.width - x0, Math.round(box.w)), Math.min(image.height - y0, Math.round(box.h))]
  if (w < 4 || h < 4) return null
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y += 1) data.set(image.data.subarray(((y0 + y) * image.width + x0) * 4, ((y0 + y) * image.width + x0 + w) * 4), y * w * 4)
  return { data, width: w, height: h }
}

const PART_PAD = 3 // px around a part's box that still count as that part
const PART_MIN_INK = 40 // fewer ink pixels than this is too little to judge
const WEAK_PART = 80 // a part matching less than this is worth naming
const MAX_WEAK_PARTS = 3

/** "left-eye", "eye-2" and "eye" are one thing to a person: the eye. */
const partStem = id => id.replace(/^(left|right|l|r)[-_]/i, '').replace(/[-_](left|right|l|r|\d+)$/i, '')

/**
 * How each named part of the redraw does on its own: within the part's box,
 * the share of ink (the picture's and the redraw's) that matches. The whole
 * can look close while the eyes are wrong, because the eyes are few pixels.
 * @returns {{ name: string, match: number }[]} the weakest parts, worst first
 */
export function weakParts(source, diff, width, height) {
  const geometry = readSvgGeometry(source)
  if (!geometry?.size) return []
  const [kx, ky] = [width / geometry.size.w, height / geometry.size.h]
  const tallies = new Map()
  for (const element of geometry.elements) {
    const id = element.name.includes('#') ? element.name.split('#')[1] : null
    if (!id || id === 'background') continue
    const points = element.subpaths.flatMap(sub => sub.segs.flatMap(seg => [seg.a, seg.b, ...(seg.c1 ? [seg.c1, seg.c2] : [])]))
    const [xs, ys] = [points.map(p => p[0] * kx), points.map(p => p[1] * ky)]
    const [x0, x1] = [Math.max(0, Math.floor(Math.min(...xs)) - PART_PAD), Math.min(width, Math.ceil(Math.max(...xs)) + PART_PAD)]
    const [y0, y1] = [Math.max(0, Math.floor(Math.min(...ys)) - PART_PAD), Math.min(height, Math.ceil(Math.max(...ys)) + PART_PAD)]
    // A part that spans most of the picture is the whole, not a chunk of it.
    if ((x1 - x0) * (y1 - y0) > width * height * 0.75) continue
    const tally = tallies.get(partStem(id)) || { matched: 0, missed: 0 }
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const i = (y * width + x) * 4
        if (diff[i] === 150) tally.matched += 1
        else if (diff[i] !== 255) tally.missed += 1
      }
    }
    tallies.set(partStem(id), tally)
  }
  return [...tallies.entries()]
    .filter(([, tally]) => tally.matched + tally.missed >= PART_MIN_INK)
    .map(([name, tally]) => ({ name, match: Math.round((tally.matched / (tally.matched + tally.missed)) * 100) }))
    .filter(part => part.match < WEAK_PART)
    .sort((a, b) => a.match - b.match)
    .slice(0, MAX_WEAK_PARTS)
}

const svgSourceOf = shape => (shape?.type === 'computed' && shape.props?.renderer === 'svg' && typeof shape.props.source === 'string' ? shape.props.source : null)

function shrink(image, side) {
  const k = Math.max(1, Math.max(image.width, image.height) / side)
  if (k === 1) return image
  const [w, h] = [Math.max(1, Math.round(image.width / k)), Math.max(1, Math.round(image.height / k))]
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const from = (Math.min(image.height - 1, Math.floor((y + 0.5) * k)) * image.width + Math.min(image.width - 1, Math.floor((x + 0.5) * k))) * 4
      for (let c = 0; c < 4; c += 1) data[(y * w + x) * 4 + c] = image.data[from + c]
    }
  }
  return { data, width: w, height: h }
}

const where = area => (area ? `, most of it ${area}` : '')

/** One redraw against its picture, as the line Em reads. */
export function closenessLine(id, pictureId, result) {
  const parts = [`redraw ${id} against picture ${pictureId}: matches ${Math.round(result.shape)}% of the ink`]
  if (result.missing >= 1) parts.push(`${Math.round(result.missing)}% of the picture's ink is missing${where(result.areas.missing)}`)
  if (result.extra >= 1) parts.push(`${Math.round(result.extra)}% of the redraw's ink is not in the picture${where(result.areas.extra)}`)
  if (result.weak?.length) parts.push(`weakest parts: ${result.weak.map(part => `${part.name} ${part.match}%`).join(', ')}`)
  return parts.join('; ')
}

/**
 * @param {{ before: object, after: object, items: string[], vaultRoot: string|null }} input shape maps and the ids the edit touched
 * @returns {Promise<string[]>} one line per redraw the edit drew or changed
 */
/** One redraw compared with its picture, as the line for the edit's answer, or null when it cannot be compared. */
async function closenessOf(id, source, pictureId, picture, vaultRoot) {
  const pixels = await boardImagePixels(picture, vaultRoot)
  if (pixels.error) return null
  // A study redraws one part of the picture: compare with that part only. (`scale` maps picture pixels to the decoded copy.)
  const crop = redrawCropOf(source)
  const k = pixels.scale || 1
  const whole = crop ? cropImage(pixels, { x: crop.x / k, y: crop.y / k, w: crop.w / k, h: crop.h / k }) : pixels
  if (!whole) return null
  const reference = shrink(whole, COMPARE_SIDE)
  const markup = withoutProgram(source)
  const redraw = rasterSvg(markup, { width: reference.width, height: reference.height })
  if (!redraw) return null
  const result = compareImages(reference, redraw, { tolerance: TOLERANCE })
  const label = crop ? `${pictureId} (the part at ${crop.x},${crop.y} ${crop.w}×${crop.h})` : pictureId
  return closenessLine(id, label, {
    ...result,
    areas: worstAreas(result.diff, reference.width, reference.height),
    weak: weakParts(markup, result.diff, reference.width, reference.height),
  })
}

export async function redrawNotes({ before = {}, after = {}, items = [], vaultRoot = null }) {
  const lines = []
  for (const id of items) {
    const source = svgSourceOf(after[id])
    const pictureId = source && source !== svgSourceOf(before[id]) ? redrawTargetOf(source) : null
    const picture = pictureId ? after[pictureId] : null
    if (picture?.type !== 'image') continue
    const line = await closenessOf(id, source, pictureId, picture, vaultRoot).catch(() => null)
    // A comparison that cannot be made says nothing; the edit's answer stands without it.
    if (line) lines.push(line)
  }
  return lines
}
