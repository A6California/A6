import { describe, expect, it } from 'vitest'
import { traceCentrelines } from './imageCentreline.js'
import { labelPicture } from './imageMeasure.js'

const PAPER = [254, 254, 254]
const INK = [10, 10, 10]
const GREY = [240, 236, 233]
const CORAL = [242, 121, 99]

/** A pale grey box with an ink outline on white paper, 600×600: a paper toy, say. */
function toy() {
  const [width, height] = [600, 600]
  const data = new Uint8ClampedArray(width * height * 4)
  const put = (x, y, rgb) => data.set([...rgb, 255], (y * width + x) * 4)
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) put(x, y, PAPER)
  for (let y = 100; y < 500; y += 1) for (let x = 100; x < 500; x += 1) put(x, y, x < 106 || x >= 494 || y < 106 || y >= 494 ? INK : GREY)
  const image = {
    data, width, height,
    spot(cx, cy, r, rgb) {
      for (let y = cy - r; y <= cy + r; y += 1) for (let x = cx - r; x <= cx + r; x += 1) if (Math.hypot(x - cx, y - cy) <= r) put(x, y, rgb)
      return image
    },
  }
  return image
}

const near = (palette, rgb) => palette.find(entry => Math.hypot(...entry.rgb.map((v, i) => v - rgb[i])) < 20)

describe('a small spot of colour of its own', () => {
  it('is one of the picture\'s colours although it is a thousandth of it, and an area of the redraw', () => {
    // Two cheeks: about 0.1% of the picture together.
    const image = toy().spot(250, 320, 8, CORAL).spot(350, 320, 8, CORAL)
    const { palette } = labelPicture(image)
    expect(near(palette, CORAL)?.accent).toBe(true)
    const cheeks = traceCentrelines(image).fills.filter(area => area.accent)
    expect(cheeks).toHaveLength(2)
    for (const cheek of cheeks) {
      expect(cheek.box.w).toBeGreaterThan(12)
      expect(cheek.box.w).toBeLessThan(20)
    }
  })

  it('is not kept when the same colour is scattered as single pixels, as noise is', () => {
    const image = toy()
    for (let i = 0; i < 400; i += 1) image.spot(110 + ((i * 37) % 380), 110 + ((i * 91) % 380), 0, CORAL)
    const { palette } = labelPicture(image)
    expect(near(palette, CORAL)).toBeUndefined()
    expect(traceCentrelines(image).fills.some(area => area.accent)).toBe(false)
  })

  it('is not kept when it is a grey, however small and neat', () => {
    const image = toy().spot(250, 320, 8, [150, 150, 150]).spot(350, 320, 8, [150, 150, 150])
    expect(labelPicture(image).palette.some(entry => entry.accent)).toBe(false)
  })
})

describe('a solid shape among lines of another colour', () => {
  it('keeps its own colour: a navy dress beside brass line work', () => {
    const [width, height] = [600, 600]
    const data = new Uint8ClampedArray(width * height * 4)
    const put = (x, y, rgb) => data.set([...rgb, 255], (y * width + x) * 4)
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) put(x, y, PAPER)
    const [navy, brass] = [[30, 46, 68], [150, 120, 60]]
    for (let y = 330; y < 560; y += 1) for (let x = 200; x < 400; x += 1) put(x, y, navy)
    // Far more line than dress edge, all of it brass.
    for (let row = 0; row < 9; row += 1) for (let x = 40; x < 560; x += 1) for (let t = 0; t < 4; t += 1) put(x, 40 + row * 30 + t, brass)
    const study = traceCentrelines({ data, width, height })
    expect(study.solids).toHaveLength(1)
    const [r, g, b] = [1, 3, 5].map(at => parseInt(study.solids[0].colour.slice(at, at + 2), 16))
    expect(b).toBeGreaterThan(r)
    expect(Math.hypot(r - navy[0], g - navy[1], b - navy[2])).toBeLessThan(30)
  })
})
