import { describe, it, expect } from 'vitest'
import {
  buildDocumentSearchRegion,
  researchJobPlacementSlot,
  resolveDocumentPlacement,
  snapshotDocumentPlacementContext,
} from './resolveDocumentPlacement.js'

function rectsOverlap(a, b, pad = 0) {
  return !(
    a.x + a.w + pad <= b.x
    || b.x + b.w + pad <= a.x
    || a.y + a.h + pad <= b.y
    || b.y + b.h + pad <= a.y
  )
}

describe('resolveDocumentPlacement', () => {
  it('avoids covering an occupied photo near focus instead of landing at (100,100)', () => {
    const photo = { x: 80, y: 80, w: 400, h: 500 }
    const ctx = {
      focusRegion: { x: 80, y: 80, w: 400, h: 500 },
      viewportCenter: { x: 400, y: 400 },
      contentBounds: { x: 80, y: 80, w: 400, h: 500 },
      occupied: [photo],
    }
    const placed = resolveDocumentPlacement(ctx, { w: 560, h: 720 })
    expect(placed.x).not.toBe(100)
    expect(placed.y).not.toBe(100)
    expect(rectsOverlap(placed, photo, 48)).toBe(false)
    expect(placed.overlapsAvoided).toBe(true)
  })

  it('keeps an explicit clear placement when the model names a free spot', () => {
    const photo = { x: 0, y: 0, w: 200, h: 200 }
    const placed = resolveDocumentPlacement(
      { occupied: [photo], viewportCenter: { x: 500, y: 500 } },
      { w: 400, h: 500 },
      { x: 800, y: 100 }
    )
    expect(placed).toMatchObject({ x: 800, y: 100, source: 'explicit', overlapsAvoided: false })
  })

  it('nudges an explicit placement that would cover existing content', () => {
    const photo = { x: 100, y: 100, w: 400, h: 400 }
    const placed = resolveDocumentPlacement(
      {
        occupied: [photo],
        focusRegion: photo,
        contentBounds: photo,
        viewportCenter: { x: 300, y: 300 },
      },
      { w: 400, h: 500 },
      { x: 120, y: 120 }
    )
    expect(placed.source).toBe('explicit-adjusted')
    expect(rectsOverlap(placed, photo, 48)).toBe(false)
  })

  it('cascades concurrent job slots without multi-thousand-pixel row jumps', () => {
    const ctx = {
      viewportCenter: { x: 1000, y: 800 },
      contentBounds: { x: 900, y: 700, w: 200, h: 200 },
      occupied: [],
    }
    const a = resolveDocumentPlacement(ctx, { w: 794, h: 1123 }, { jobSlot: 0 })
    const b = resolveDocumentPlacement(ctx, { w: 794, h: 1123 }, { jobSlot: 1 })
    expect(a.y).not.toBe(b.y)
    expect(Math.abs(b.y - a.y)).toBeLessThan(1123 + 48 + 8)
  })

  it('snapshots occupied rects from the live store for durable jobs', () => {
    const snap = snapshotDocumentPlacementContext({
      viewportCenter: { x: 10, y: 20 },
      focusRegion: { x: 0, y: 0, width: 100, height: 80 },
      getStoreState: () => ({
        shapes: {
          img1: { id: 'img1', x: 5, y: 5, w: 50, h: 60 },
        },
      }),
    })
    expect(snap.viewportCenter).toEqual({ x: 10, y: 20 })
    expect(snap.focusRegion).toMatchObject({ x: 0, y: 0, w: 100, h: 80 })
    expect(snap.occupied).toEqual([{ x: 5, y: 5, w: 50, h: 60 }])
  })

  it('builds a search region larger than the tight focus box', () => {
    const region = buildDocumentSearchRegion(
      { focusRegion: { x: 100, y: 100, w: 200, h: 200 }, occupied: [] },
      { w: 794, h: 1123 },
      48
    )
    expect(region.w).toBeGreaterThan(2000)
    expect(region.h).toBeGreaterThan(2000)
  })

  it('derives a stable job slot from job ids', () => {
    expect(researchJobPlacementSlot('job_1000')).toBe(0)
    expect(researchJobPlacementSlot('job_1001')).toBe(1)
    expect(researchJobPlacementSlot('')).toBe(0)
  })
})
