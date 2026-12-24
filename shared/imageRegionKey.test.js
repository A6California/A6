import { describe, expect, it } from 'vitest'
import { measureImage } from './imageMeasure.js'
import { regionKeyImage } from './imageRegionKey.js'

/** A white picture with dark filled rectangles on it. */
function painted(size, rects) {
  const data = new Uint8ClampedArray(size * size * 4).fill(255)
  for (const [x0, y0, w, h] of rects) for (let y = y0; y < y0 + h; y += 1) for (let x = x0; x < x0 + w; x += 1) data.set([20, 20, 20, 255], (y * size + x) * 4)
  return { data, width: size, height: size }
}
const isTag = (image, i) => image.data[i * 4] === 20 && image.data[i * 4 + 1] === 60 && image.data[i * 4 + 2] === 200
const tagPixels = image => Array.from({ length: image.width * image.height }, (_, i) => i).filter(i => isTag(image, i))

describe('regionKeyImage', () => {
  const picture = painted(200, [[30, 40, 60, 60], [120, 110, 40, 50]])
  const measured = measureImage(picture)
  const key = regionKeyImage(picture, measured)

  it('keeps the size and fades the picture so the tags lead', () => {
    expect([key.width, key.height]).toEqual([200, 200])
    const inside = (60 * 200 + 60) * 4
    expect(key.data[inside]).toBeGreaterThan(140)
    expect(key.data[inside]).toBeLessThan(200)
    expect(key.data[0]).toBe(255)
  })

  it('draws one tag for each measured region, each beside its own region', () => {
    expect(measured.regions).toHaveLength(2)
    const tags = tagPixels(key).map(i => [i % 200, Math.floor(i / 200)])
    expect(tags.length).toBeGreaterThan(0)
    for (const region of measured.regions) {
      const { x, y, w, h } = region.box
      expect(tags.some(([tx, ty]) => tx >= x - 20 && tx <= x + w + 20 && ty >= y - 20 && ty <= y + h + 20)).toBe(true)
    }
  })

  it('does not draw on the picture it was given', () => {
    expect(tagPixels(picture)).toHaveLength(0)
  })

  it('draws nothing but the faded picture when no region was measured', () => {
    const blank = painted(40, [])
    expect(tagPixels(regionKeyImage(blank, measureImage(blank)))).toHaveLength(0)
  })
})
