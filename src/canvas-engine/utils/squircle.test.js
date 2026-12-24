import { describe, it, expect } from 'vitest'
import {
  SQUIRCLE_SMOOTHING,
  squircleCorner,
  squirclePath,
  squircleRadiusFor,
} from './squircle'

/**
 * Walk a path's commands, tracking the pen, so tests can assert where the
 * outline actually goes rather than trusting the string.
 */
function penPositions(d) {
  const tokens = d.match(/[MmLlHhVvCcAaZz][^MmLlHhVvCcAaZz]*/g) ?? []
  let x = 0
  let y = 0
  const points = []
  for (const token of tokens) {
    const cmd = token[0]
    const nums = (token.slice(1).match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number)
    switch (cmd) {
      case 'M': [x, y] = nums.slice(-2); break
      case 'L': [x, y] = nums.slice(-2); break
      case 'H': x = nums[nums.length - 1]; break
      case 'V': y = nums[nums.length - 1]; break
      case 'C': [x, y] = nums.slice(-2); break
      case 'c': x += nums[nums.length - 2]; y += nums[nums.length - 1]; break
      case 'a': x += nums[nums.length - 2]; y += nums[nums.length - 1]; break
      case 'Z': case 'z': break
      default: throw new Error(`unhandled command ${cmd}`)
    }
    if (cmd !== 'Z' && cmd !== 'z') points.push({ cmd, x, y })
  }
  return points
}

describe('squircleCorner', () => {
  it('spends exactly its edge run on the arc and the smoothing curves', () => {
    // The invariant the whole construction rests on: a + b + c + d + arc = p,
    // so every corner lands precisely on the next edge.
    for (const smoothing of [0, 0.25, 0.6, 0.9, 1]) {
      for (const radius of [4, 20, 50]) {
        const { a, b, c, d, p, arcSection } = squircleCorner(200, 200, radius, smoothing)
        expect(a + b + c + d + arcSection, `s=${smoothing} r=${radius}`).toBeCloseTo(p, 6)
      }
    }
  })

  it('degenerates to a plain circular corner at zero smoothing', () => {
    const { r, a, b, c, d, p, arcSection } = squircleCorner(200, 200, 40, 0)
    expect({ a, b, c, d }).toEqual({ a: 0, b: 0, c: 0, d: 0 })
    expect(arcSection).toBeCloseTo(r, 6)
    expect(p).toBeCloseTo(r, 6)
  })

  it('shrinks the radius rather than the smoothing when the corner will not fit', () => {
    // A corner may consume at most half the shorter side; asking for the full
    // half at full smoothing has to give somewhere, and it gives on radius.
    const { r, p } = squircleCorner(100, 100, 50, 1)
    expect(p).toBeLessThanOrEqual(50 + 1e-9)
    expect(r).toBeLessThan(50)
    expect(r).toBeCloseTo(25, 6)
  })

  it('is governed by the shorter side on a lopsided box', () => {
    const { p } = squircleCorner(600, 80, 40, 1)
    expect(p).toBeLessThanOrEqual(40 + 1e-9)
  })

  it('treats the default ratio as the roundest a full-smoothing squircle gets', () => {
    // Anything past a quarter of the shorter side clamps to the same shape, so
    // the default must already sit at that ceiling and not pretend otherwise.
    const atDefault = squircleCorner(200, 200, squircleRadiusFor(200, 200), SQUIRCLE_SMOOTHING)
    const beyond = squircleCorner(200, 200, 200, SQUIRCLE_SMOOTHING)
    expect(atDefault.r).toBeCloseTo(50, 6)
    expect(beyond.r).toBeCloseTo(atDefault.r, 6)
  })
})

describe('squirclePath', () => {
  const W = 240
  const H = 160

  it('closes exactly on the box corners it was given', () => {
    const points = penPositions(squirclePath({ w: W, h: H }))
    const { p } = squircleCorner(W, H, squircleRadiusFor(W, H), SQUIRCLE_SMOOTHING)

    // After each corner triplet the pen must sit on an edge, at the exact
    // offset the next straight run starts from.
    const corners = [
      { after: 3, x: W, y: p },
      { after: 7, x: W - p, y: H },
      { after: 11, x: 0, y: H - p },
    ]
    for (const { after, x, y } of corners) {
      expect(points[after].x).toBeCloseTo(x, 3)
      expect(points[after].y).toBeCloseTo(y, 3)
    }
    // The outline ends where the top edge begins; Z draws that last straight
    // run back to the start point, so the top edge is never emitted explicitly.
    const last = points[points.length - 1]
    expect(last.x).toBeCloseTo(p, 3)
    expect(last.y).toBeCloseTo(0, 3)
    expect(points[0]).toMatchObject({ cmd: 'M' })
    expect(points[0].x).toBeCloseTo(W - p, 3)
    expect(points[0].y).toBeCloseTo(0, 3)
  })

  it('never leaves the box, at any smoothing or aspect ratio', () => {
    for (const [w, h] of [[240, 160], [160, 240], [600, 80], [120, 120]]) {
      for (const smoothing of [0, 0.5, 1]) {
        for (const point of penPositions(squirclePath({ w, h, smoothing }))) {
          expect(point.x).toBeGreaterThanOrEqual(-0.01)
          expect(point.x).toBeLessThanOrEqual(w + 0.01)
          expect(point.y).toBeGreaterThanOrEqual(-0.01)
          expect(point.y).toBeLessThanOrEqual(h + 0.01)
        }
      }
    }
  })

  it('honours an x/y inset so a stroke can sit inside the box', () => {
    const points = penPositions(squirclePath({ w: 100, h: 100, x: 5, y: 5 }))
    for (const point of points) {
      expect(point.x).toBeGreaterThanOrEqual(4.99)
      expect(point.y).toBeGreaterThanOrEqual(4.99)
      expect(point.x).toBeLessThanOrEqual(105.01)
      expect(point.y).toBeLessThanOrEqual(105.01)
    }
  })

  it('reaches further along each edge than a circular corner would', () => {
    // The visible difference from a rounded rect: the corner starts earlier and
    // eases in, instead of turning on the spot.
    const round = squircleCorner(200, 200, 40, 0)
    const smooth = squircleCorner(200, 200, 40, 1)
    expect(smooth.p).toBeGreaterThan(round.p * 1.9)
    expect(smooth.arcSection).toBeLessThan(round.arcSection)
  })

  it('falls back to a plain rectangle when there is no radius', () => {
    expect(squirclePath({ w: 80, h: 40, radius: 0 })).toBe('M 0 0 H 80 V 40 H 0 Z')
  })

  it('returns nothing for a degenerate box rather than emitting broken path data', () => {
    expect(squirclePath({ w: 0, h: 50 })).toBe('')
    expect(squirclePath({ w: 50, h: -1 })).toBe('')
  })

  it('is symmetric — the shape reads the same flipped in either axis', () => {
    const points = penPositions(squirclePath({ w: 200, h: 200 }))
    const xs = points.map(pt => pt.x)
    const ys = points.map(pt => pt.y)
    // Mirroring x should reproduce the same multiset of coordinates.
    expect([...xs].map(v => 200 - v).sort((m, k) => m - k).map(v => v.toFixed(3)))
      .toEqual([...xs].sort((m, k) => m - k).map(v => v.toFixed(3)))
    expect([...ys].map(v => 200 - v).sort((m, k) => m - k).map(v => v.toFixed(3)))
      .toEqual([...ys].sort((m, k) => m - k).map(v => v.toFixed(3)))
  })
})
