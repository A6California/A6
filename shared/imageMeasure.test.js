import { describe, expect, it } from 'vitest'
import { compareImages, crowding, hasNoLines, measureImage, measurementLines, scaleMeasurement } from './imageMeasure.js'

const PAPER = [253, 252, 251]
const INK = [26, 26, 26]
const RED = [239, 64, 44]
const BLUE = [2, 86, 191]

/** A blank picture and painters that fill a rectangle or a disc, the way a flat mark is built. */
function canvas(width, height, background = PAPER) {
  const data = new Uint8ClampedArray(width * height * 4)
  const put = (x, y, [r, g, b]) => data.set([r, g, b, 255], (y * width + x) * 4)
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) put(x, y, background)
  const image = {
    data,
    width,
    height,
    rect(x0, y0, w, h, colour) {
      for (let y = y0; y < y0 + h; y += 1) for (let x = x0; x < x0 + w; x += 1) put(x, y, colour)
      return image
    },
    disc(cx, cy, r, colour) {
      for (let y = Math.floor(cy - r); y <= cy + r; y += 1) {
        for (let x = Math.floor(cx - r); x <= cx + r; x += 1) if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) put(x, y, colour)
      }
      return image
    },
  }
  return image
}

describe('measureImage', () => {
  it('names the paper, the colours by share, and each patch largest first', () => {
    const picture = canvas(200, 120).rect(20, 30, 80, 60, INK).disc(150, 60, 25, BLUE)
    const measured = measureImage(picture)
    expect(measured).toMatchObject({ width: 200, height: 120, background: '#FDFCFB', moreRegions: 0 })
    expect(measured.colours.map(c => c.colour)).toEqual(['#FDFCFB', '#1A1A1A', '#0256BF'])
    expect(measured.colours[0].background).toBe(true)
    expect(measured.colours[1].share).toBe(20)
    const [box, dot] = measured.regions
    expect(box).toMatchObject({ colour: '#1A1A1A', area: 4800, box: { x: 20, y: 30, w: 80, h: 60 }, centre: [60, 60], fill: 1 })
    // A rectangle's outline is its four corners, wherever the walk happened to start.
    expect([...box.outline].sort((a, b) => a[0] - b[0] || a[1] - b[1])).toEqual([[20, 30], [20, 89], [99, 30], [99, 89]])
    expect(dot).toMatchObject({ colour: '#0256BF', centre: [150, 60], circle: { r: expect.closeTo(25, 0) } })
    expect(dot.outline).toBeUndefined()
  })

  it('keeps touching patches of different colours apart, and same-coloured patches that do not touch', () => {
    const picture = canvas(120, 60).rect(10, 10, 30, 30, INK).rect(40, 10, 30, 30, RED).rect(85, 10, 20, 20, INK)
    const regions = measureImage(picture).regions
    expect(regions.map(r => `${r.colour} ${r.box.x},${r.box.y} ${r.box.w}×${r.box.h}`)).toEqual([
      '#1A1A1A 10,10 30×30', '#EF402C 40,10 30×30', '#1A1A1A 85,10 20×20',
    ])
  })

  it('folds antialiased edge pixels into the colour they belong to, and drops specks', () => {
    const picture = canvas(100, 100).rect(20, 20, 40, 40, INK).rect(60, 20, 1, 15, [140, 139, 138]).rect(90, 90, 1, 1, RED)
    const measured = measureImage(picture)
    expect(measured.colours).toHaveLength(2)
    expect(measured.regions).toHaveLength(1)
  })

  it('reads a ring as line work: a low fill and an outline, not a circle', () => {
    const picture = canvas(120, 120).disc(60, 60, 50, INK).disc(60, 60, 42, PAPER)
    const [ring] = measureImage(picture).regions
    expect(ring.circle).toBeUndefined()
    expect(ring.fill).toBeLessThan(0.3)
    expect(ring.box).toMatchObject({ x: 10, y: 10, w: 100, h: 100 })
  })

  it('reads transparent pixels as paper', () => {
    const picture = canvas(40, 40)
    picture.data.fill(0)
    for (let y = 10; y < 30; y += 1) for (let x = 10; x < 30; x += 1) picture.data.set([26, 26, 26, 255], (y * 40 + x) * 4)
    expect(measureImage(picture)).toMatchObject({ background: '#FFFFFF', regions: [{ box: { x: 10, y: 10, w: 20, h: 20 } }] })
  })

  it('writes the measurement as short lines', () => {
    const lines = measurementLines(measureImage(canvas(200, 120).rect(20, 30, 80, 60, INK).disc(150, 60, 25, BLUE)))
    expect(lines[0]).toBe('picture 200×120, background #FDFCFB')
    expect(lines[1]).toBe('colours: #1A1A1A 20%, #0256BF 8.2%')
    expect(lines[2]).toMatch(/^r1 #1A1A1A box 20,30 80×60 centre 60,60 fill 1 outline /)
    expect(lines[3]).toMatch(/^r2 #0256BF box 125,35 50×50 centre 150,60 circle r 25/)
  })
})

describe('compareImages', () => {
  const reference = () => canvas(100, 100).rect(20, 20, 40, 40, INK)

  it('scores an identical redraw 100', () => {
    expect(compareImages(reference(), reference())).toMatchObject({ score: 100, shape: 100, colour: 100, missing: 0, extra: 0 })
  })

  it('says what share of the ink is missing and what is extra, and paints the misses', () => {
    // The redraw sits 10 px to the right: a quarter of the ink is missing on the left, a quarter extra on the right.
    const shifted = canvas(100, 100).rect(30, 20, 40, 40, INK)
    const result = compareImages(reference(), shifted)
    expect(result).toMatchObject({ shape: 60, missing: 25, extra: 25 })
    const at = (x, y) => [...result.diff.slice((y * 100 + x) * 4, (y * 100 + x) * 4 + 3)]
    expect(at(25, 40)).toEqual([225, 40, 40])
    expect(at(65, 40)).toEqual([40, 90, 225])
    expect(at(45, 40)).toEqual([150, 150, 150])
    expect(at(5, 5)).toEqual([255, 255, 255])
  })

  it('marks the right shape in the wrong colour down on colour, not on shape', () => {
    const result = compareImages(reference(), canvas(100, 100).rect(20, 20, 40, 40, RED))
    expect(result.shape).toBe(100)
    expect(result.colour).toBeLessThan(40)
    expect(result.score).toBeLessThan(80)
  })

  it('compares ink against each picture’s own paper, and refuses two sizes', () => {
    const onWhite = canvas(100, 100, [255, 255, 255]).rect(20, 20, 40, 40, INK)
    expect(compareImages(reference(), onWhite)).toMatchObject({ shape: 100, missing: 0, extra: 0 })
    expect(() => compareImages(reference(), canvas(50, 50))).toThrow(/one size/)
  })
})

describe('thin lines and shrunk copies', () => {
  it('counts a thin line one pixel off as the same line when a tolerance is given', () => {
    const line = y => canvas(120, 60).rect(10, y, 100, 2, INK)
    const strict = compareImages(line(30), line(32))
    expect(strict).toMatchObject({ shape: 0, missing: 100, extra: 100 })
    const tolerant = compareImages(line(30), line(32), { tolerance: 2 })
    expect(tolerant).toMatchObject({ shape: 100, missing: 0, extra: 0 })
    // Far enough away it is still a miss.
    expect(compareImages(line(30), line(40), { tolerance: 2 }).shape).toBe(0)
  })

  it('measures a line by its real width, hole rims included', () => {
    const ring = canvas(160, 160).disc(80, 80, 60, INK).disc(80, 80, 54, PAPER)
    const [region] = measureImage(ring).regions
    expect(region.lineWidth).toBeGreaterThan(4.5)
    expect(region.lineWidth).toBeLessThan(7.5)
  })

  it('reports a measurement taken on a half-size copy in the full picture\'s pixels', () => {
    const small = measureImage(canvas(100, 60).rect(10, 15, 40, 30, INK).disc(75, 30, 12, BLUE))
    const full = scaleMeasurement(small, 2)
    expect(full).toMatchObject({ width: 200, height: 120 })
    expect(full.regions[0]).toMatchObject({ area: 4800, box: { x: 20, y: 30, w: 80, h: 60 }, centre: [60, 60] })
    expect(full.regions[1].circle.r).toBeCloseTo(small.regions[1].circle.r * 2, 6)
    expect(scaleMeasurement(small, 1)).toBe(small)
  })
})

describe('a checkerboard behind the art', () => {
  it('is read as background, not as a colour of the drawing', () => {
    const [width, height] = [120, 120]
    const data = new Uint8ClampedArray(width * height * 4)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const tile = (Math.floor(x / 20) + Math.floor(y / 20)) % 2 ? 225 : 255
        const inDisc = Math.hypot(x - 60, y - 60) < 30
        data.set(inDisc ? [200, 40, 40, 255] : [tile, tile, tile, 255], (y * width + x) * 4)
      }
    }
    const measured = measureImage({ data, width, height })
    expect(measured.colours.filter(c => !c.background).map(c => c.colour)).toEqual(['#C82828'])
    expect(measured.regions).toHaveLength(1)
    expect(measurementLines(measured).join('\n')).toContain('checkerboard')
  })
})

describe('a pale area on pale paper', () => {
  it('is its own colour when both are big flat areas, not noise in one', () => {
    const [width, height] = [120, 120]
    const data = new Uint8ClampedArray(width * height * 4)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) data.set(Math.hypot(x - 60, y - 60) < 34 ? [255, 255, 255, 255] : [255, 254, 231, 255], (y * width + x) * 4)
    }
    const measured = measureImage({ data, width, height })
    expect(measured.background).toBe('#FFFEE7')
    expect(measured.colours.filter(c => !c.background).map(c => c.colour)).toEqual(['#FFFFFF'])
    expect(measured.regions).toHaveLength(1)
  })
})

describe('hasNoLines', () => {
  it('says a picture whose colours fill the palette is a photograph, and a drawing is not', () => {
    const colours = n => ({ colours: Array.from({ length: n }, () => ({})) })
    expect(hasNoLines(colours(12))).toBe(true)
    expect(hasNoLines(colours(5))).toBe(false)
  })
})

describe('crowding', () => {
  const picture = (background, shares) => ({ background, colours: [{ background: true, share: 0 }, ...shares.map(share => ({ share }))] })
  it('passes a subject on plain paper and names a filled scene', () => {
    expect(crowding(picture('#FFFFFF', [20, 10]))).toBeNull()
    expect(crowding(picture('#5A3A20', [20, 10]))).toMatch(/filled colour/)
    expect(crowding(picture('#FFFFFF', [40, 25]))).toMatch(/35% of it is plain paper/)
  })
})
