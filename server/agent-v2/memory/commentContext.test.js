import { describe, expect, it } from 'vitest'
import { buildBoardIndex } from '../../../shared/boardIndex.js'
import { planGlance } from '../../../shared/boardGlance.js'
import { applyCommentToUserMessage, describeCommentPin } from './commentContext.js'
import { createGlanceTurn } from './boardGlance.js'

const shape = (id, type, x, y, w, h, props = {}, extra = {}) => ({ id, type, x, y, w, h, props, ...extra })
const board = buildBoardIndex({
  shapes: {
    trip: shape('trip', 'frame', 0, 0, 900, 600, { label: 'Trip' }),
    budget: shape('budget', 'note', 100, 100, 200, 120, { content: 'Budget' }, { parentId: 'trip' }),
    flights: shape('flights', 'note', 340, 100, 200, 120, { content: 'Flights' }, { parentId: 'trip' }),
    hotel: shape('hotel', 'note', 100, 260, 200, 120, { content: 'Hotel' }, { parentId: 'trip' }),
    far: shape('far', 'note', 3000, 3000, 200, 120, { content: 'Far away' }),
    ink: shape('ink', 'draw', 2000, 0, 200, 200, { points: [] }),
  },
})

describe('describeCommentPin', () => {
  it('on a labeled shape inside a frame, with the nearest labeled neighbours', () => {
    expect(describeCommentPin({ point: { x: 180.4, y: 150 }, shapeId: 'budget', index: board }))
      .toBe('[Comment pinned at (180, 150) on "Budget" (note), inside frame "Trip"; nearby: "Hotel", "Flights"]')
  })

  it('on an empty spot inside a frame', () => {
    expect(describeCommentPin({ point: { x: 600, y: 300 }, index: board }))
      .toBe('[Comment pinned at (600, 300) on an empty spot, inside frame "Trip"; nearby: "Flights"]')
  })

  it('on an unlabeled drawing, nothing near', () => {
    expect(describeCommentPin({ point: { x: 2100, y: 100 }, shapeId: 'ink', index: board }))
      .toBe('[Comment pinned at (2100, 100) on a drawing]')
  })

  it('a shape id that is not on the board reads as the point', () => {
    expect(describeCommentPin({ point: { x: 5000, y: 5000 }, shapeId: 'gone', index: board }))
      .toBe('[Comment pinned at (5000, 5000) on an empty spot]')
  })

  it('goes ahead of everything else in the user turn', () => {
    expect(applyCommentToUserMessage('[Observed…]\n\nwhat about this?', '[Comment pinned at (1, 2) on an empty spot]'))
      .toBe('[Comment pinned at (1, 2) on an empty spot]\n\n[Observed…]\n\nwhat about this?')
    expect(applyCommentToUserMessage('hi', '')).toBe('hi')
  })
})

describe('glance centred on a comment pin', () => {
  it('crops around the pin, tags the pinned shape first and carries the marker', () => {
    const planned = planGlance({ target: 'point', current: board, point: { x: 180, y: 150 }, shapeIds: ['budget'] })
    expect(planned.ok).toBe(true)
    const { plan } = planned
    expect(plan.marker).toEqual({ x: 180, y: 150 })
    expect(plan.crop).toEqual({ x: -180, y: -90, w: 720, h: 480 })
    expect(plan.tags[0]).toMatchObject({ n: 1, id: 'budget' })
    expect(plan.key.split('\n')[0]).toBe('[Glance: where the user pinned this comment, area around "Budget". 1024×683px. Blue pin = the exact spot the user pointed at. Outlined = changed since your last reply; grey dashed box = removed; pink dashed box = where a moved shape was.]')
    expect(planGlance({ target: 'point', current: board }).ok).toBe(false)
    // The marker is part of the fingerprint.
    const other = planGlance({ target: 'point', current: board, point: { x: 181, y: 150 }, shapeIds: ['budget'] })
    expect(other.plan.fingerprint).not.toBe(plan.fingerprint)
  })

  it('the auto glance uses the pin in place of the changes glance', async () => {
    const plans = []
    const turn = createGlanceTurn({
      enabled: true,
      current: board,
      focus: { point: { x: 180, y: 150 }, shapeId: 'budget' },
      render: async (plan) => { plans.push(plan); return { dataUrl: 'data:image/png;base64,AA', bytes: 2, ms: 1 } },
    })
    expect(turn.wantsAuto()).toBe(true)
    const seen = await turn.auto()
    expect(plans[0].target).toBe('point')
    expect(seen.key).toContain('Blue pin')
    expect(turn.counts()).toMatchObject({ auto: 1 })
    expect(turn.historyLine()).toBe('(looked at: area around "Budget")')
    // Without a model that sees images, nothing is drawn.
    const off = createGlanceTurn({ enabled: false, current: board, focus: { point: { x: 1, y: 1 } }, render: async () => ({}) })
    expect(await off.auto()).toBeNull()
  })
})
