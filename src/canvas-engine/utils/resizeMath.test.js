import { describe, expect, it } from 'vitest'
import {
  centerProportionalCornerBbox,
  centerProportionalEdgeBbox,
  centerResizeBbox,
  computeResizeBbox,
  computeRotatedResizeBbox,
  freeResizeBbox,
  isNonZeroRotation,
  proportionalCornerBbox,
  proportionalEdgeBbox,
} from './resizeMath.js'

const BOX = { x: 100, y: 100, w: 200, h: 200 }

describe('centerResizeBbox (Option / Alt)', () => {
  it('insets a corner from all four sides so the center holds', () => {
    const next = centerResizeBbox('se', BOX, -40, -40)
    expect(next.w).toBe(120)
    expect(next.h).toBe(120)
    expect(next.x).toBe(140)
    expect(next.y).toBe(140)
    expect(next.x + next.w / 2).toBe(200)
    expect(next.y + next.h / 2).toBe(200)
  })

  it('insets an edge on both sides of that axis', () => {
    const next = centerResizeBbox('e', BOX, -30, 0)
    expect(next.w).toBe(140)
    expect(next.h).toBe(200)
    expect(next.x).toBe(130)
    expect(next.y).toBe(100)
  })
})

describe('computeResizeBbox', () => {
  it('uses free resize by default', () => {
    expect(computeResizeBbox({
      anchor: 'se',
      origBbox: BOX,
      totalDx: 40,
      totalDy: 20,
    })).toEqual(freeResizeBbox('se', BOX, 40, 20))
  })

  it('Option+corner is center-anchored (crop inset)', () => {
    const next = computeResizeBbox({
      anchor: 'se',
      origBbox: BOX,
      totalDx: -40,
      totalDy: -40,
      fromCenter: true,
    })
    expect(next).toEqual(centerResizeBbox('se', BOX, -40, -40))
  })

  it('Shift+corner stays on the diagonal from the opposite corner', () => {
    const next = computeResizeBbox({
      anchor: 'se',
      origBbox: BOX,
      totalDx: 80,
      totalDy: 20,
      pageX: 380,
      pageY: 320,
      proportional: true,
    })
    expect(next.w).toBe(next.h)
    expect(next).toEqual(proportionalCornerBbox('se', BOX, 380, 320))
  })

  it('Option+Shift+corner scales about the center', () => {
    const next = computeResizeBbox({
      anchor: 'se',
      origBbox: BOX,
      totalDx: 0,
      totalDy: 0,
      pageX: 350,
      pageY: 350,
      proportional: true,
      fromCenter: true,
    })
    expect(next.w).toBeCloseTo(300, 5)
    expect(next.h).toBeCloseTo(300, 5)
    expect(next.x + next.w / 2).toBeCloseTo(200, 5)
    expect(next.y + next.h / 2).toBeCloseTo(200, 5)
  })
})

describe('UX-01: edge clamping, aspect preservation, and signed center diagonal', () => {
  it('freeResizeBbox pins the opposite edge when clamped to MIN_DIM on w/nw/sw/n/ne', () => {
    for (const anchor of ['w', 'nw', 'sw']) {
      const next = freeResizeBbox(anchor, BOX, 500, 0)
      expect(next.w).toBe(20)
      expect(next.x + next.w).toBe(BOX.x + BOX.w)
    }
    for (const anchor of ['n', 'nw', 'ne']) {
      const next = freeResizeBbox(anchor, BOX, 0, 500)
      expect(next.h).toBe(20)
      expect(next.y + next.h).toBe(BOX.y + BOX.h)
    }
  })

  it('proportionalEdgeBbox preserves aspect ratio and pins opposite edge at clamp', () => {
    const wide = { x: 100, y: 100, w: 400, h: 100 }
    const fromW = proportionalEdgeBbox('w', wide, 600, 0)
    expect(fromW.h).toBe(20)
    expect(fromW.w).toBe(80)
    expect(fromW.x + fromW.w).toBe(wide.x + wide.w)
    expect(fromW.w / fromW.h).toBeCloseTo(4, 6)

    const tall = { x: 100, y: 100, w: 100, h: 400 }
    const fromN = proportionalEdgeBbox('n', tall, 0, 600)
    expect(fromN.w).toBe(20)
    expect(fromN.h).toBe(80)
    expect(fromN.y + fromN.h).toBe(tall.y + tall.h)
    expect(fromN.h / fromN.w).toBeCloseTo(4, 6)
  })

  it('centerProportionalEdgeBbox preserves aspect ratio and center at clamp', () => {
    const wide = { x: 100, y: 100, w: 400, h: 100 }
    const next = centerProportionalEdgeBbox('e', wide, -500, 0)
    expect(next.h).toBe(20)
    expect(next.w).toBe(80)
    expect(next.w / next.h).toBeCloseTo(4, 6)
    expect(next.x + next.w / 2).toBeCloseTo(300, 6)
    expect(next.y + next.h / 2).toBeCloseTo(150, 6)
  })

  it('centerProportionalCornerBbox clamps at MIN_DIM when dragged past center for every corner', () => {
    const pastByCorner = {
      se: [50, 50],
      nw: [350, 350],
      ne: [50, 350],
      sw: [350, 50],
    }
    for (const [anchor, [px, py]] of Object.entries(pastByCorner)) {
      const next = centerProportionalCornerBbox(anchor, BOX, px, py)
      expect(next.w).toBe(20)
      expect(next.h).toBe(20)
      expect(next.x + next.w / 2).toBeCloseTo(200, 6)
      expect(next.y + next.h / 2).toBeCloseTo(200, 6)
    }
  })
})

describe('UX-03: computeRotatedResizeBbox', () => {
  function worldCorner(box, rotDeg, corner) {
    const cx = box.x + box.w / 2
    const cy = box.y + box.h / 2
    const lx = (corner.includes('e') ? 1 : -1) * (box.w / 2)
    const ly = (corner.includes('s') ? 1 : -1) * (box.h / 2)
    const r = (rotDeg * Math.PI) / 180
    return { x: cx + lx * Math.cos(r) - ly * Math.sin(r), y: cy + lx * Math.sin(r) + ly * Math.cos(r) }
  }

  it('detects non-zero rotations modulo 360', () => {
    expect(isNonZeroRotation(0)).toBe(false)
    expect(isNonZeroRotation(360)).toBe(false)
    expect(isNonZeroRotation(90)).toBe(true)
    expect(isNonZeroRotation(-45)).toBe(true)
  })

  it.each([90, 180, 45])('keeps the opposite corner stationary in world space at %d°', (rot) => {
    const ob = { x: 100, y: 120, w: 200, h: 100 }
    const origNw = worldCorner(ob, rot, 'nw')
    const origSe = worldCorner(ob, rot, 'se')
    const targetSe = { x: origSe.x + 60, y: origSe.y + 40 }
    const next = computeRotatedResizeBbox({
      anchor: 'se',
      origBbox: ob,
      rotationDeg: rot,
      totalDx: 60,
      totalDy: 40,
      pageX: targetSe.x,
      pageY: targetSe.y,
    })
    const nextNw = worldCorner(next, rot, 'nw')
    const nextSe = worldCorner(next, rot, 'se')
    expect(nextNw.x).toBeCloseTo(origNw.x, 5)
    expect(nextNw.y).toBeCloseTo(origNw.y, 5)
    expect(nextSe.x).toBeCloseTo(targetSe.x, 5)
    expect(nextSe.y).toBeCloseTo(targetSe.y, 5)
  })

  it('preserves center when resizing a rotated shape with fromCenter and proportional', () => {
    const ob = { x: 100, y: 100, w: 200, h: 100 }
    const next = computeRotatedResizeBbox({
      anchor: 'se',
      origBbox: ob,
      rotationDeg: 90,
      totalDx: 0,
      totalDy: 60,
      pageX: 250,
      pageY: 310,
      proportional: true,
      fromCenter: true,
    })
    expect(next.x + next.w / 2).toBeCloseTo(200, 5)
    expect(next.y + next.h / 2).toBeCloseTo(150, 5)
    expect(next.w / next.h).toBeCloseTo(2, 5)
  })
})
