import { describe, expect, it } from 'vitest'
import jpeg from 'jpeg-js'
import { FRAME_ASPECT } from './frames.js'
import { MAX_UPSCALE, TRAY_CELL_PX, fitSection, fitSquare, fitToFrame, fitWhole, padSmall, SUBJECT_FILL, subjectSquare, withBrowserBar } from './frameFit.js'

function solid(width, height, rgb) {
  const data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgb[0]
    data[i + 1] = rgb[1]
    data[i + 2] = rgb[2]
    data[i + 3] = 255
  }
  return { width, height, data }
}

const px = (img, x, y) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3)]

describe('frame fit', () => {
  it('keeps the top of a tall section at full width', () => {
    const tall = solid(200, 400, [10, 10, 10])
    tall.data.fill(255, 0, 200 * 4 * 10)
    const out = fitSection(tall, 0.625)
    expect([out.width, out.height]).toEqual([200, 125])
    expect(px(out, 5, 2)[0]).toBe(255)
  })

  it('pads a short section with its own edge colours, centred', () => {
    const band = solid(200, 50, [0, 0, 120])
    // A red top strip, 10 rows deep: the page colour above the section.
    for (let x = 0; x < 200 * 10; x += 1) {
      band.data[x * 4] = 200
      band.data[x * 4 + 2] = 0
    }
    const out = fitSection(band, 0.625)
    expect([out.width, out.height]).toEqual([200, 125])
    expect(px(out, 10, 0)).toEqual([200, 0, 0])
    expect(px(out, 10, 124)).toEqual([0, 0, 120])
    expect(px(out, 10, 60)).toEqual([0, 0, 120])
  })

  it('pads a band with its page colour, not the hairline border on its edge', () => {
    const footer = solid(200, 60, [250, 250, 250])
    footer.data.fill(0, 0, 200 * 4)
    for (let i = 3; i < 200 * 4; i += 4) footer.data[i] = 255
    const out = fitSection(footer, 0.625)
    expect(px(out, 10, 5)).toEqual([250, 250, 250])
  })

  it('centre-crops a near-square image and pads a far-from-square one on white', () => {
    expect(fitSquare(solid(400, 300, [9, 9, 9]))).toMatchObject({ width: 300, height: 300 })
    const wide = fitSquare(solid(400, 100, [9, 9, 9]))
    expect([wide.width, wide.height]).toEqual([400, 400])
    expect(px(wide, 5, 5)).toEqual([255, 255, 255])
    expect(px(wide, 200, 200)).toEqual([9, 9, 9])
  })

  it('draws a light browser bar with three dots above the first screen', () => {
    const out = withBrowserBar(solid(1440, 900, [0, 0, 0]))
    expect([out.width, out.height]).toEqual([1440, 940])
    expect(out.height / out.width).toBeCloseTo(FRAME_ASPECT.window, 5)
    expect(px(out, 700, 10)).toEqual([233, 233, 236])
    expect(px(out, 22, 20)).toEqual([255, 95, 87])
    expect(px(out, 700, 600)).toEqual([0, 0, 0])
  })

  it('stores every frame at its frame aspect', () => {
    const shape = (bytes) => {
      const img = jpeg.decode(bytes)
      return img.height / img.width
    }
    const shot = solid(1440, 700, [40, 80, 120])
    expect(shape(fitToFrame({ frame: 'window', image: shot }))).toBeCloseTo(FRAME_ASPECT.window, 2)
    expect(shape(fitToFrame({ frame: 'window', image: shot, held: false }))).toBeCloseTo(FRAME_ASPECT.window, 2)
    expect(shape(fitToFrame({ frame: 'section', image: shot }))).toBeCloseTo(FRAME_ASPECT.section, 2)
    expect(shape(fitToFrame({ frame: 'image', image: solid(1200, 900, [1, 2, 3]) }))).toBe(1)
    expect(jpeg.decode(fitToFrame({ frame: 'image', image: solid(1600, 1600, [1, 2, 3]) })).width).toBe(1000)
    const full = Buffer.from(jpeg.encode(solid(1440, 3000, [5, 5, 5]), 80).data)
    expect(shape(fitToFrame({ frame: 'full-page', bytes: full }))).toBeCloseTo(FRAME_ASPECT['full-page'], 2)
    expect(fitToFrame({ frame: 'section', image: null })).toBeNull()
  })

  it('shows a tall pricing section whole instead of cutting its table', () => {
    // 1440×1600: a pricing table whose last row is red.
    const table = solid(1440, 1600, [250, 250, 250])
    table.data.fill(0, 1440 * 4 * 1590)
    for (let i = 1440 * 4 * 1590; i < table.data.length; i += 4) {
      table.data[i] = 220
      table.data[i + 3] = 255
    }
    const img = jpeg.decode(fitToFrame({ frame: 'section', image: table }))
    expect(img.height / img.width).toBeCloseTo(FRAME_ASPECT.section, 2)
    // The bottom row survives: it is in the stored picture, centred.
    const bottom = px(img, Math.round(img.width / 2), img.height - 2)
    expect(bottom[0]).toBeGreaterThan(150)
    expect(bottom[1]).toBeLessThan(80)
  })

  it('keeps the whole subject: a tall crop is padded at the sides, not cut', () => {
    const crest = solid(200, 200, [0, 0, 0])
    crest.data.fill(255, 0, 200 * 4)
    const out = fitWhole(crest, 0.625)
    expect([out.width, out.height]).toEqual([320, 200])
    expect(px(out, 160, 100)).toEqual([0, 0, 0])
    expect(px(out, 160, 0)).toEqual([255, 255, 255])
    expect(fitWhole(solid(400, 100, [3, 3, 3]), 0.625)).toMatchObject({ width: 400, height: 250 })
  })

  it('pads a small graphic so the tray never shows it past twice its size', () => {
    const crest = { width: 150, height: 150, data: Buffer.alloc(150 * 150 * 4, 40) }
    const padded = padSmall(crest)
    expect(Math.min(padded.width, padded.height)).toBe(TRAY_CELL_PX / MAX_UPSCALE)
    expect(padded.width / padded.height).toBe(1)
    const big = { width: 600, height: 400, data: Buffer.alloc(600 * 400 * 4, 40) }
    expect(padSmall(big)).toBe(big)
    const stored = jpeg.decode(fitToFrame({ frame: 'image', image: crest }))
    expect(stored.width).toBe(200)
    expect(stored.width / crest.width).toBeLessThanOrEqual(MAX_UPSCALE)
  })
})

describe('subjectSquare', () => {
  function shotWithShoeAtBottom() {
    // 200×300 off-white backdrop, a dark 100×40 "shoe" near the bottom edge.
    const width = 200
    const height = 300
    const data = Buffer.alloc(width * height * 4)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4
        const shoe = x >= 50 && x < 150 && y >= 240 && y < 280
        data[i] = shoe ? 40 : 238
        data[i + 1] = shoe ? 60 : 236
        data[i + 2] = shoe ? 90 : 230
        data[i + 3] = 255
      }
    }
    return { width, height, data }
  }

  it('centres the product and gives it the same share of the square', () => {
    const out = subjectSquare(shotWithShoeAtBottom())
    expect(out.width).toBe(out.height)
    // A small product is not blown up: the square is the picture's short side, not 100 / SUBJECT_FILL.
    expect(out.width).toBe(200)
    const centre = (Math.floor(out.height / 2) * out.width + Math.floor(out.width / 2)) * 4
    expect(out.data[centre]).toBe(40)
    // The padding past the picture edge is the backdrop, not white.
    expect(out.data[(out.height - 1) * out.width * 4]).toBe(238)
  })

  it('leaves a full-bleed photo to the centre square', () => {
    const photo = shotWithShoeAtBottom()
    for (let y = 0; y < 30; y += 1) {
      for (let x = 0; x < 30; x += 1) photo.data.fill(0, (y * photo.width + x) * 4, (y * photo.width + x) * 4 + 3)
    }
    expect(subjectSquare(photo)).toBeNull()
  })
})

describe('subjectSquare edge cases', () => {
  function plain(width, height, rgb) {
    const data = Buffer.alloc(width * height * 4)
    for (let i = 0; i < data.length; i += 4) {
      data[i] = rgb[0]
      data[i + 1] = rgb[1]
      data[i + 2] = rgb[2]
      data[i + 3] = 255
    }
    return { width, height, data }
  }
  const paint = (img, x0, y0, x1, y1, rgb) => {
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const i = (y * img.width + x) * 4
        img.data[i] = rgb[0]
        img.data[i + 1] = rgb[1]
        img.data[i + 2] = rgb[2]
      }
    }
  }

  it('ignores a stray watermark pixel when boxing the product', () => {
    const img = plain(1000, 1000, [240, 240, 240])
    paint(img, 200, 400, 800, 600, [30, 30, 30])
    paint(img, 8, 980, 10, 982, [0, 0, 0])
    const out = subjectSquare(img)
    // The 600px product fills SUBJECT_FILL of the side (within the sampling step); the stray pixel is ignored.
    expect(Math.abs(out.width - 600 / SUBJECT_FILL)).toBeLessThan(8)
  })

  it('leaves a picture whose subject fills nearly all of it to the centre square', () => {
    const img = plain(300, 300, [240, 240, 240])
    paint(img, 4, 4, 296, 296, [30, 30, 30])
    expect(subjectSquare(img)).toBeNull()
  })
})
