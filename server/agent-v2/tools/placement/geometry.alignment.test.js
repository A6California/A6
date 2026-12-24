import { describe, expect, it } from 'vitest'
import { alignmentPenalty, findBestPackingRegion, packGrid } from './geometry.js'

describe('placement alignment (fit-and-finish)', () => {
  it('penalizes vertical drift more than a top-aligned pack on the right', () => {
    const align = { x: 120, y: 100, w: 420, h: 280 }
    const topAligned = { x: 1000, y: 100, w: 324, h: 672 }
    const floatingHigh = { x: 1000, y: -80, w: 324, h: 672 }
    expect(alignmentPenalty(topAligned, align, 'right'))
      .toBeLessThan(alignmentPenalty(floatingHigh, align, 'right'))
  })

  it('prefers a top-aligned free region beside a dense cluster', () => {
    const occupied = [
      { x: 120, y: 100, w: 420, h: 280 },
      { x: 560, y: 100, w: 360, h: 220 },
      { x: 120, y: 400, w: 360, h: 240 },
      { x: 500, y: 360, w: 400, h: 280 },
      { x: 120, y: 660, w: 780, h: 220 },
    ]
    const best = findBestPackingRegion(
      { x: -400, y: -400, w: 2800, h: 2000 },
      8,
      { w: 150, h: 150 },
      24,
      occupied,
      {
        anchor: { x: 330, y: 240 },
        layout: 'columns:2',
        preferredSide: 'right',
        alignBounds: { x: 120, y: 100, w: 420, h: 280 },
      },
    )
    const packed = packGrid(best.region, 8, { w: 150, h: 150 }, 24, best.layout)
    expect(Math.min(...packed.map(note => note.x))).toBeGreaterThanOrEqual(960)
    expect(best.region.y).toBe(100)
  })
})
