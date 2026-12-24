/**
 * A picture with its measured regions numbered on it.
 *
 * measurementLines() lists regions as r1, r2, … with boxes and centres. A
 * model that looks at the picture knows "that is the left eye" but has to
 * find which r-number that is by reading coordinates. regionKeyImage() draws
 * the same numbers on a faded copy of the picture, each tag touching its
 * region, so the model reads "the left eye is r3" straight off it.
 *
 * Pure: pixels and a measurement in (the measurement taken on these very
 * pixels, not scaled), pixels out.
 */

// 3×5 digits, one string of 15 cells per digit, rows top to bottom.
const DIGITS = ['111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001', '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111']
const FADE = 0.6 // how far the picture is washed toward white, so the tags lead
const TAG = [20, 60, 200] // the tags' blue: not a colour ink or paper usually has
const WHITE = [255, 255, 255]

function setPixel(image, x, y, rgb) {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return
  image.data.set([...rgb, 255], (y * image.width + x) * 4)
}

function fillRect(image, x0, y0, w, h, rgb) {
  for (let y = y0; y < y0 + h; y += 1) for (let x = x0; x < x0 + w; x += 1) setPixel(image, x, y, rgb)
}

/** A tag's size for a number, at `cell` pixels a font cell. */
function tagSize(number, cell) {
  const digits = String(number).length
  return { w: (digits * 4 + 1) * cell, h: 7 * cell }
}

function drawTag(image, number, x, y, cell) {
  const { w, h } = tagSize(number, cell)
  fillRect(image, x - 1, y - 1, w + 2, h + 2, WHITE)
  fillRect(image, x, y, w, h, TAG)
  String(number).split('').forEach((digit, at) => {
    const cells = DIGITS[Number(digit)]
    for (let i = 0; i < 15; i += 1) if (cells[i] === '1') fillRect(image, x + (1 + at * 4 + (i % 3)) * cell, y + (1 + Math.floor(i / 3)) * cell, cell, cell, WHITE)
  })
}

const overlaps = (a, b) => a.x < b.x + b.w + 2 && b.x < a.x + a.w + 2 && a.y < b.y + b.h + 2 && b.y < a.y + a.h + 2

/** Where a region's tag goes: touching the region's own ink, on its outer side, clear of the tags already placed. */
function placeTag(region, size, placed, image) {
  const mid = [image.width / 2, image.height / 2]
  const anchors = region.circle
    ? [[region.centre[0], region.centre[1] - region.circle.r], [region.centre[0] - region.circle.r, region.centre[1]], [region.centre[0] + region.circle.r, region.centre[1]], [region.centre[0], region.centre[1] + region.circle.r]]
    : [...region.outline].sort((a, b) => Math.hypot(b[0] - mid[0], b[1] - mid[1]) - Math.hypot(a[0] - mid[0], a[1] - mid[1]))
  const clamp = (v, max) => Math.max(1, Math.min(max, v))
  let fallback = null
  for (const [ax, ay] of anchors) {
    // Outward of the anchor: away from the region's own centre.
    const [dx, dy] = [ax - region.centre[0], ay - region.centre[1]]
    const spot = { x: clamp(Math.round(dx >= 0 ? ax + 2 : ax - size.w - 2), image.width - size.w - 1), y: clamp(Math.round(dy >= 0 ? ay + 2 : ay - size.h - 2), image.height - size.h - 1), ...size }
    fallback ??= spot
    if (!placed.some(other => overlaps(spot, other))) return spot
  }
  return fallback
}

/**
 * @param {{ data: ArrayLike<number>, width: number, height: number }} image RGBA
 * @param {{ regions: object[] }} measured measureImage(image)
 * @returns {{ data: Uint8ClampedArray, width: number, height: number }} the faded picture with a tag per region: tag n is region rn
 */
export function regionKeyImage(image, measured) {
  const out = { data: new Uint8ClampedArray(image.width * image.height * 4), width: image.width, height: image.height }
  for (let i = 0; i < image.width * image.height; i += 1) {
    const alpha = image.data[i * 4 + 3] / 255
    for (let c = 0; c < 3; c += 1) {
      const onWhite = image.data[i * 4 + c] * alpha + 255 * (1 - alpha)
      out.data[i * 4 + c] = Math.round(onWhite + (255 - onWhite) * FADE)
    }
    out.data[i * 4 + 3] = 255
  }
  const cell = Math.max(2, Math.round(Math.max(image.width, image.height) / 300))
  const placed = []
  measured.regions.forEach((region, index) => {
    const spot = placeTag(region, tagSize(index + 1, cell), placed, out)
    if (!spot) return
    placed.push(spot)
    drawTag(out, index + 1, spot.x, spot.y, cell)
  })
  return out
}
