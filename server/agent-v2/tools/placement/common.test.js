import { describe, expect, it } from 'vitest'
import { DEFAULT_PLACEMENT_VIEW, expandToPlacementView } from './geometry.js'

describe('placement working view (zoomed-out default)', () => {
  it('expands a tight camera around its center to the default working size', () => {
    const tight = { x: 360, y: 200, w: 300, h: 260 }
    const working = expandToPlacementView(tight)
    expect(working.w).toBe(DEFAULT_PLACEMENT_VIEW.w)
    expect(working.h).toBe(DEFAULT_PLACEMENT_VIEW.h)
    expect(working.x + working.w / 2).toBeCloseTo(tight.x + tight.w / 2)
    expect(working.y + working.h / 2).toBeCloseTo(tight.y + tight.h / 2)
  })

  it('leaves an already-wide viewport alone', () => {
    const wide = { x: 0, y: 0, w: 2000, h: 1400 }
    expect(expandToPlacementView(wide)).toMatchObject(wide)
  })
})
