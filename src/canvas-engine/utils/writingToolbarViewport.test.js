import { describe, expect, it } from 'vitest'
import {
  clampWritingToolbarPlacement,
  getWritingToolbarViewportSize,
  isWritingToolbarShapeOffscreen,
  WRITING_TOOLBAR_ESTIMATED_WIDTH,
} from './writingToolbarViewport.js'

function fakeRoot(w, h) {
  return {
    parentElement: {
      clientWidth: w,
      clientHeight: h,
    },
  }
}

describe('getWritingToolbarViewportSize', () => {
  it('reads canvas client size from toolbar root parent', () => {
    expect(getWritingToolbarViewportSize(fakeRoot(900, 700))).toEqual({ w: 900, h: 700 })
  })
})

describe('clampWritingToolbarPlacement', () => {
  it('keeps centered left when there is room on both sides', () => {
    const { left, top } = clampWritingToolbarPlacement({
      idealLeft: 450,
      idealTop: 40,
      toolbarRoot: fakeRoot(900, 700),
      estimatedWidth: 280,
    })
    expect(left).toBe(450)
    expect(top).toBe(40)
  })

  it('clamps left when ideal center is near the right edge (sidebar squeeze)', () => {
    const vw = 800
    const tw = 280
    const { left, toolbarWidth } = clampWritingToolbarPlacement({
      idealLeft: 780, // almost at right edge
      idealTop: 20,
      toolbarRoot: fakeRoot(vw, 600),
      estimatedWidth: tw,
      padX: 8,
    })
    expect(toolbarWidth).toBe(tw)
    // Center must leave half width + pad inside the viewport
    expect(left).toBe(vw - 8 - tw / 2)
    expect(left + tw / 2).toBeLessThanOrEqual(vw - 8)
  })

  it('clamps left when ideal center is near the left edge', () => {
    const tw = 280
    const { left } = clampWritingToolbarPlacement({
      idealLeft: 12,
      idealTop: 20,
      toolbarRoot: fakeRoot(800, 600),
      estimatedWidth: tw,
      padX: 8,
    })
    expect(left).toBe(8 + tw / 2)
    expect(left - tw / 2).toBeGreaterThanOrEqual(8)
  })

  it('uses measured toolbar width when provided', () => {
    const toolbarEl = { offsetWidth: 320 }
    const vw = 500
    const { left } = clampWritingToolbarPlacement({
      idealLeft: 490,
      idealTop: 10,
      toolbarRoot: fakeRoot(vw, 400),
      toolbarEl,
      padX: 8,
    })
    expect(left).toBe(vw - 8 - 160)
  })

  it('centers when toolbar is wider than the viewport', () => {
    const { left } = clampWritingToolbarPlacement({
      idealLeft: 100,
      idealTop: 10,
      toolbarRoot: fakeRoot(200, 400),
      estimatedWidth: 280,
      padX: 8,
    })
    expect(left).toBe(100) // vw / 2
  })

  it('clamps top into vertical padding band', () => {
    const { top: high } = clampWritingToolbarPlacement({
      idealLeft: 200,
      idealTop: -40,
      toolbarRoot: fakeRoot(800, 600),
    })
    expect(high).toBe(8)

    const { top: low } = clampWritingToolbarPlacement({
      idealLeft: 200,
      idealTop: 900,
      toolbarRoot: fakeRoot(800, 600),
      padBottom: 72,
    })
    expect(low).toBe(600 - 72)
  })

  it('exports a stable estimated width for first paint', () => {
    expect(WRITING_TOOLBAR_ESTIMATED_WIDTH).toBeGreaterThan(200)
  })
})

describe('isWritingToolbarShapeOffscreen', () => {
  it('detects shapes fully above or below the canvas', () => {
    const root = fakeRoot(800, 600)
    expect(isWritingToolbarShapeOffscreen(-100, -10, root)).toBe(true)
    expect(isWritingToolbarShapeOffscreen(700, 800, root)).toBe(true)
    expect(isWritingToolbarShapeOffscreen(100, 200, root)).toBe(false)
  })
})
