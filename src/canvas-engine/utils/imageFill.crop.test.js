import { describe, expect, it } from 'vitest'
import {
  computeImageFillLayout,
  framingPropsForEnter,
  imagePointAtViewportCenter,
  layoutFromShape,
  legacyPropsFromImageWorld,
  scaleImageFillForResize,
} from './imageFill.js'

function croppedSquare() {
  return {
    x: 100,
    y: 100,
    w: 200,
    h: 200,
    rotation: 0,
    props: {
      naturalW: 400,
      naturalH: 400,
      imageFillScale: 2,
      imagePanX: 50,
      imagePanY: 0,
    },
  }
}

describe('contain fit for a page fold', () => {
  it('keeps a 1440×900 screenshot inside a taller photo frame', () => {
    const cell = { w: 300, h: 216 }
    const contain = computeImageFillLayout(1440, 900, cell.w, cell.h, 1, 0, 0, 'contain')
    const cover = computeImageFillLayout(1440, 900, cell.w, cell.h, 1, 0, 0)
    expect(contain.imgW).toBeLessThanOrEqual(cell.w + 0.01)
    expect(contain.imgH).toBeLessThanOrEqual(cell.h + 0.01)
    expect(cover.imgW).toBeGreaterThan(cell.w)
    const shaped = layoutFromShape({
      w: 480,
      h: 300,
      props: { naturalW: 1440, naturalH: 900, fit: 'contain' },
    })
    expect(shaped.layout.imgW).toBeCloseTo(480, 5)
    expect(shaped.layout.imgH).toBeCloseTo(300, 5)
  })
})

describe('imagePointAtViewportCenter', () => {
  it('maps pan back to a stable natural-image point', () => {
    const pt = imagePointAtViewportCenter(croppedSquare())
    // cover = 200/400 = 0.5, s = 1, center = 200 - 50/1 = 150
    expect(pt.nx).toBeCloseTo(150, 5)
    expect(pt.ny).toBeCloseTo(200, 5)
  })
})

describe('scaleImageFillForResize', () => {
  it('scales pan with the frame so the crop subject does not slide', () => {
    const shape = croppedSquare()
    const before = imagePointAtViewportCenter(shape)
    const next = scaleImageFillForResize(shape, 400, 400)
    expect(next.imageFillScale).toBe(2)
    expect(next.imagePanX).toBeCloseTo(100, 5)
    expect(next.imagePanY).toBeCloseTo(0, 5)

    const after = imagePointAtViewportCenter({
      ...shape,
      w: 400,
      h: 400,
      props: { ...shape.props, ...next },
    })
    expect(after.nx).toBeCloseTo(before.nx, 5)
    expect(after.ny).toBeCloseTo(before.ny, 5)
  })

  it('leaves an uncropped image centered (pan stays 0)', () => {
    const shape = {
      w: 200,
      h: 200,
      props: { naturalW: 400, naturalH: 400, imageFillScale: 1, imagePanX: 0, imagePanY: 0 },
    }
    const next = scaleImageFillForResize(shape, 300, 300)
    expect(next.imagePanX).toBe(0)
    expect(next.imagePanY).toBe(0)
    expect(next.imageFillScale).toBe(1)
  })

  it('does not let unscaled pan drift the cover layout (the regression)', () => {
    const shape = croppedSquare()
    const unscaled = computeImageFillLayout(400, 400, 400, 400, 2, 50, 0)
    const scaled = layoutFromShape({
      ...shape,
      w: 400,
      h: 400,
      props: { ...shape.props, ...scaleImageFillForResize(shape, 400, 400) },
    }).layout
    // Unscaled pan is half of what the 2× frame needs — subject walks toward center.
    expect(unscaled.panX).toBe(50)
    expect(scaled.panX).toBeCloseTo(100, 5)
  })
})

describe('framingPropsForEnter', () => {
  it('stamps a page anchor on an unrotated cropped image', () => {
    const shape = croppedSquare()
    const props = framingPropsForEnter(shape)
    expect(props.imageWorldW).toBeGreaterThan(1)
    expect(props.imageWorldH).toBeGreaterThan(1)
    expect(Number.isFinite(props.imageWorldCX)).toBe(true)
  })

  it('skips the page anchor when the image is rotated', () => {
    const props = framingPropsForEnter({ ...croppedSquare(), rotation: 15 })
    expect(props.imageWorldW).toBeUndefined()
  })
})

/** A portrait sketch Em placed whole (fit: contain) in a square frame: white bands on the sides. */
function containedSketch() {
  return {
    x: 0,
    y: 0,
    w: 600,
    h: 600,
    rotation: 0,
    props: { naturalW: 1000, naturalH: 1400, fit: 'contain' },
  }
}

/** Where the bitmap sits on the page after a crop is committed. */
function bitmapOnPage(shape) {
  const { layout } = layoutFromShape(shape)
  return {
    w: layout.imgW,
    h: layout.imgH,
    cx: shape.x + shape.w / 2 + layout.panX,
    cy: shape.y + shape.h / 2 + layout.panY,
  }
}

describe('cropping a picture placed whole (fit: contain)', () => {
  it('keeps the crop where the edge was set, without zooming out', () => {
    const start = containedSketch()
    const entered = { ...start, props: framingPropsForEnter(start) }
    const before = bitmapOnPage(start)
    // Crop to the top-left of the drawing, inside the bitmap.
    const cropped = { ...entered, x: 100, y: 0, w: 242, h: 252 }
    const committed = { ...cropped, props: legacyPropsFromImageWorld(cropped) }
    expect(committed.props.fit).toBe('cover')
    const after = bitmapOnPage(committed)
    expect(after.w).toBeCloseTo(before.w, 5)
    expect(after.h).toBeCloseTo(before.h, 5)
    expect(after.cx).toBeCloseTo(before.cx, 5)
    expect(after.cy).toBeCloseTo(before.cy, 5)
  })

  it('stays whole when leaving crop without cutting into the picture', () => {
    const start = containedSketch()
    const entered = { ...start, props: framingPropsForEnter(start) }
    const committed = { ...entered, props: legacyPropsFromImageWorld(entered) }
    expect(committed.props.fit).toBe('contain')
    expect(bitmapOnPage(committed)).toEqual(bitmapOnPage(start))
  })

  it('stays whole when the picture already fills its frame and nothing was cut', () => {
    const start = { ...containedSketch(), w: 500, h: 700 }
    const entered = { ...start, props: framingPropsForEnter(start) }
    const committed = { ...entered, props: legacyPropsFromImageWorld(entered) }
    expect(committed.props.fit).toBe('contain')
    expect(bitmapOnPage(committed)).toEqual(bitmapOnPage(start))
  })
})
