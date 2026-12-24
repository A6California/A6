import { describe, expect, it } from 'vitest'
import {
  formatViewportVisibilitySections,
  isShapeInViewport,
  normalizeViewportRect,
  partitionShapesByViewport,
  shapePageRect,
  visibilityTagForShape,
} from './viewportVisibility.js'

/** Matches A6-219 Riverlight UXR: VP stickies near origin, OFF far left. */
const VIEWPORT = { x: 0, y: 0, width: 1400, height: 900 }

const VP1 = { id: 's-vp1', type: 'note', x: 120, y: 200, w: 160, h: 120, content: 'RL-VP1' }
const VP2 = { id: 's-vp2', type: 'note', x: 300, y: 200, w: 160, h: 120, content: 'RL-VP2' }
const VP3 = { id: 's-vp3', type: 'note', x: 288, y: 400, w: 160, h: 120, content: 'RL-VP3' }
const OFF1 = { id: 's-off1', type: 'note', x: -2200, y: 100, w: 160, h: 120, content: 'RL-OFF-1' }
const OFF2 = { id: 's-off2', type: 'note', x: -2500, y: 100, w: 160, h: 120, content: 'RL-OFF-2' }
const GOV1 = { id: 's-gov1', type: 'note', x: -2100, y: 400, w: 160, h: 120, content: 'RL-GOV-1' }

describe('normalizeViewportRect', () => {
  it('accepts width/height and w/h aliases', () => {
    expect(normalizeViewportRect({ x: 1, y: 2, width: 3, height: 4 })).toEqual({ x: 1, y: 2, w: 3, h: 4 })
    expect(normalizeViewportRect({ x: 1, y: 2, w: 3, h: 4 })).toEqual({ x: 1, y: 2, w: 3, h: 4 })
  })

  it('rejects invalid rects', () => {
    expect(normalizeViewportRect(null)).toBeNull()
    expect(normalizeViewportRect({ x: 0, y: 0, width: 0, height: 10 })).toBeNull()
  })
})

describe('shapePageRect', () => {
  it('reads w/h or width/height', () => {
    expect(shapePageRect({ x: 10, y: 20, width: 30, height: 40 })).toEqual({ x: 10, y: 20, w: 30, h: 40 })
  })

  it('falls back to 1×1 when size missing but position present', () => {
    expect(shapePageRect({ x: 5, y: 6 })).toEqual({ x: 5, y: 6, w: 1, h: 1 })
  })
})

describe('isShapeInViewport (A6-219 fixture)', () => {
  it('marks VP stickies on-screen and far-left stickies off-screen', () => {
    expect(isShapeInViewport(VP1, VIEWPORT)).toBe(true)
    expect(isShapeInViewport(VP2, VIEWPORT)).toBe(true)
    expect(isShapeInViewport(VP3, VIEWPORT)).toBe(true)
    expect(isShapeInViewport(OFF1, VIEWPORT)).toBe(false)
    expect(isShapeInViewport(OFF2, VIEWPORT)).toBe(false)
    expect(isShapeInViewport(GOV1, VIEWPORT)).toBe(false)
  })

  it('treats partial overlap as on-screen', () => {
    const straddling = { id: 'edge', type: 'note', x: 1350, y: 100, w: 100, h: 80 }
    expect(isShapeInViewport(straddling, VIEWPORT)).toBe(true)
  })
})

describe('partitionShapesByViewport', () => {
  it('splits A6-219 continuity fixture correctly', () => {
    const { onScreen, offScreen, unknown } = partitionShapesByViewport(
      [VP1, VP2, VP3, OFF1, OFF2, GOV1],
      VIEWPORT,
    )
    expect(onScreen.map((s) => s.content)).toEqual(['RL-VP1', 'RL-VP2', 'RL-VP3'])
    expect(offScreen.map((s) => s.content)).toEqual(['RL-OFF-1', 'RL-OFF-2', 'RL-GOV-1'])
    expect(unknown).toEqual([])
  })

  it('puts everything in unknown when viewport is missing', () => {
    const { onScreen, offScreen, unknown } = partitionShapesByViewport([VP1, OFF1], null)
    expect(onScreen).toEqual([])
    expect(offScreen).toEqual([])
    expect(unknown).toHaveLength(2)
  })
})

describe('formatViewportVisibilitySections', () => {
  it('emits authoritative on/off lists for continuity prompts', () => {
    const lines = formatViewportVisibilitySections(
      [VP1, VP2, VP3, OFF1, OFF2, GOV1],
      VIEWPORT,
    ).join('\n')

    expect(lines).toContain('Viewport membership (authoritative')
    expect(lines).toContain('On-screen now (3): RL-VP1; RL-VP2; RL-VP3')
    expect(lines).toContain('Off-screen now (3): RL-OFF-1; RL-OFF-2; RL-GOV-1')
    expect(lines).toContain('do not invent membership from raw coordinates')
  })

  it('returns empty when viewport missing', () => {
    expect(formatViewportVisibilitySections([VP1], null)).toEqual([])
  })
})

describe('visibilityTagForShape', () => {
  it('tags index lines', () => {
    expect(visibilityTagForShape(VP1, VIEWPORT)).toBe('on-screen')
    expect(visibilityTagForShape(OFF1, VIEWPORT)).toBe('off-screen')
    expect(visibilityTagForShape(VP1, null)).toBe('unknown')
  })
})
