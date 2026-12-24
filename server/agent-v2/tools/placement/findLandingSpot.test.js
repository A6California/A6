import { describe, expect, it } from 'vitest'
import { findLandingSpot } from './findLandingSpot.js'
import { estimateMindmapFootprint, rootOriginForBox } from './mindmapFootprint.js'
import { rectsIntersect } from './geometry.js'

describe('findLandingSpot', () => {
  it('picks below the document when an image blocks the right side (Espen board scenario)', () => {
    const doc = { id: 'doc', x: 103, y: 248, w: 705, h: 876 }
    const image = { id: 'img', x: 843, y: 248, w: 600, h: 448 }
    const mapSize = { w: 760, h: 1050 }

    const spot = findLandingSpot({
      size: mapSize,
      occupied: [doc, image],
      anchor: doc,
      viewport: { x: 0, y: 150, w: 1500, h: 950 },
      gap: 64,
    })

    const landed = { x: spot.x, y: spot.y, ...mapSize }
    expect(spot.side).toBe('below')
    expect(spot.overlaps).toBe(false)
    expect(spot.confident).toBe(true)
    expect(rectsIntersect(landed, doc, 0)).toBe(false)
    expect(rectsIntersect(landed, image, 0)).toBe(false)
    expect(spot.x).toBe(doc.x)
    expect(spot.y).toBeGreaterThanOrEqual(doc.y + doc.h + 64)
  })

  it('picks left when both right and below are blocked', () => {
    const doc = { x: 400, y: 300, w: 500, h: 600 }
    const rightBlocker = { x: 940, y: 300, w: 500, h: 600 }
    const belowBlocker = { x: 400, y: 940, w: 500, h: 400 }
    const size = { w: 400, h: 400 }

    const spot = findLandingSpot({
      size,
      occupied: [doc, rightBlocker, belowBlocker],
      anchor: doc,
      gap: 48,
    })

    const landed = { x: spot.x, y: spot.y, ...size }
    expect(spot.side).toBe('left')
    expect(spot.overlaps).toBe(false)
    expect(rectsIntersect(landed, doc, 0)).toBe(false)
    expect(rectsIntersect(landed, rightBlocker, 0)).toBe(false)
    expect(rectsIntersect(landed, belowBlocker, 0)).toBe(false)
  })

  it('honors preferredSide "below" and steps past small notes already below instead of colliding', () => {
    const doc = { x: 100, y: 200, w: 700, h: 800 }
    const noteBelow = { x: 100, y: 1040, w: 220, h: 180 }
    const size = { w: 700, h: 500 }

    const spot = findLandingSpot({
      size,
      occupied: [doc, noteBelow],
      anchor: doc,
      preferredSide: 'below',
      gap: 48,
    })

    const landed = { x: spot.x, y: spot.y, ...size }
    expect(spot.side).toBe('below')
    expect(spot.overlaps).toBe(false)
    expect(rectsIntersect(landed, doc, 0)).toBe(false)
    expect(rectsIntersect(landed, noteBelow, 0)).toBe(false)
    expect(spot.y).toBeGreaterThanOrEqual(noteBelow.y + noteBelow.h + 48)
    expect(spot.note).toMatch(/stepped just past/i)
  })

  it('zooms out and flags confident:false when surrounded on all four sides', () => {
    const center = { x: 500, y: 500, w: 400, h: 400 }
    const occupied = [
      center,
      { x: 940, y: 400, w: 500, h: 600 },
      { x: -40, y: 400, w: 500, h: 600 },
      { x: 400, y: -40, w: 600, h: 500 },
      { x: 400, y: 940, w: 600, h: 500 },
    ]
    const size = { w: 400, h: 300 }

    const spot = findLandingSpot({ size, occupied, anchor: center, gap: 48 })
    const landed = { x: spot.x, y: spot.y, ...size }
    expect(spot.overlaps).toBe(false)
    expect(occupied.every((o) => !rectsIntersect(landed, o, 0))).toBe(true)
    expect(spot.zoomedOut).toBe(true)
    expect(spot.confident).toBe(false)
    expect(spot.note).toMatch(/ask/i)
  })

  it('finds an open pocket inside a crowded viewport instead of pushing work off-screen', () => {
    const view = { x: 0, y: 0, w: 1280, h: 800 }
    const coords = [
      [40, 40], [300, 40], [560, 40], [820, 40], [1080, 40],
      [40, 280], [300, 280], [560, 280], [1080, 280],
      [40, 520], [300, 520], [560, 520], [820, 520], [1080, 520],
    ]
    const occupied = coords.map(([x, y]) => ({ x, y, w: 200, h: 200 }))
    const spot = findLandingSpot({ size: { w: 200, h: 200 }, occupied, viewport: view, gap: 40 })
    const landed = { x: spot.x, y: spot.y, w: 200, h: 200 }
    expect(spot.overlaps).toBe(false)
    expect(spot.inViewport).toBe(true)
    expect(occupied.every((o) => !rectsIntersect(landed, o, 40))).toBe(true)
    expect(landed.x).toBeGreaterThanOrEqual(760)
    expect(landed.x).toBeLessThanOrEqual(840)
    expect(landed.y).toBe(280)
  })
})

describe('mindmapFootprint', () => {
  it('centers root vertically inside the bounding box for right-growing maps so top leaves do not intrude upward', () => {
    const tree = {
      label: 'A6 Em System Prompt',
      children: [
        { label: 'Three Modes', children: [{ label: 'Studio Manager' }, { label: 'Creative Partner' }, { label: 'Coach' }] },
        { label: 'Voice', children: [{ label: 'Warm and direct' }, { label: 'Match energy' }] },
      ],
    }
    const fp = estimateMindmapFootprint(tree, 'right')
    expect(fp.w).toBeGreaterThan(600)
    expect(fp.h).toBeGreaterThan(300)

    const root = rootOriginForBox({ x: 100, y: 1200 }, fp, 'right')
    expect(root.x).toBe(100)
    // Root sits halfway down the estimated height so leaves start at y ~= 1200, not y ~= 1000.
    expect(root.y).toBeGreaterThan(1200 + 100)
  })
})
