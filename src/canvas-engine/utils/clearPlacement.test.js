import { describe, it, expect } from 'vitest'
import { clearSpotInView, findClearPlacement, obstacleRects } from './clearPlacement.js'

const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

describe('findClearPlacement', () => {
  it('lands on the centre when the board is empty', () => {
    expect(findClearPlacement([], { w: 200, h: 100 }, { x: 500, y: 300 })).toEqual({ x: 400, y: 250 })
  })

  it('moves off an image already at the centre', () => {
    const size = { w: 200, h: 100 }
    const first = { x: 400, y: 250, w: 200, h: 100 }
    const p = findClearPlacement([first], size, { x: 500, y: 300 })
    expect(overlap({ ...p, ...size }, first)).toBe(false)
  })

  it('keeps a run of adds clear of one another', () => {
    const size = { w: 240, h: 180 }
    const placed = []
    for (let i = 0; i < 6; i++) {
      const p = findClearPlacement(placed, size, { x: 500, y: 300 })
      const box = { ...p, ...size }
      for (const other of placed) expect(overlap(box, other)).toBe(false)
      placed.push(box)
    }
  })

  it('ignores arrows, strokes and frames as obstacles', () => {
    const rects = obstacleRects({
      a: { type: 'arrow', x: 0, y: 0, w: 900, h: 900 },
      f: { type: 'frame', x: 0, y: 0, w: 900, h: 900 },
      i: { type: 'image', x: 10, y: 10, w: 50, h: 50 },
    })
    expect(rects).toEqual([{ x: 10, y: 10, w: 50, h: 50 }])
  })
})

describe('findClearPlacement within the visible board', () => {
  it('prefers a free spot on screen over a nearer one off screen', () => {
    const view = { x: 0, y: 0, w: 1000, h: 700 }
    const size = { w: 300, h: 200 }
    const first = { x: 350, y: 250, w: 300, h: 200 }
    const p = findClearPlacement([first], size, { x: 500, y: 350 }, { within: view })
    expect(p.x).toBeGreaterThanOrEqual(0)
    expect(p.y).toBeGreaterThanOrEqual(0)
    expect(p.x + size.w).toBeLessThanOrEqual(1000)
    expect(p.y + size.h).toBeLessThanOrEqual(700)
    expect(overlap({ ...p, ...size }, first)).toBe(false)
  })

  it('falls back to a spot off screen when the view is full', () => {
    const view = { x: 0, y: 0, w: 400, h: 300 }
    const size = { w: 300, h: 200 }
    const first = { x: 50, y: 50, w: 300, h: 200 }
    const p = findClearPlacement([first], size, { x: 200, y: 150 }, { within: view })
    expect(overlap({ ...p, ...size }, first)).toBe(false)
  })
})

describe('clearSpotInView (paste and toolbar adds)', () => {
  const store = (shapes) => ({
    shapes,
    camera: { z: 1 },
    getViewport: () => ({ x: 0, y: 0, w: 1000, h: 800 }),
    getViewportCenter: () => ({ x: 500, y: 400 }),
  })

  it('uses the centre of the view when it is clear', () => {
    expect(clearSpotInView(store({}), { w: 200, h: 100 })).toEqual({ x: 400, y: 350 })
  })

  it('moves off an image at the centre and stays in view', () => {
    const size = { w: 200, h: 100 }
    const first = { id: 'a', type: 'image', x: 400, y: 350, w: 200, h: 100 }
    const spot = clearSpotInView(store({ a: first }), size)
    expect(overlap({ ...spot, ...size }, first)).toBe(false)
    expect(spot.x).toBeGreaterThanOrEqual(16)
    expect(spot.y + size.h).toBeLessThanOrEqual(800 - 96)
  })
})
