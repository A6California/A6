import { describe, expect, it } from 'vitest'
import { dailyLeafShapes, dailyLeafText, isoWeek, parseBoardDate, LEAF_W, LEAF_H } from './dailyLeaf.js'

describe('dailyLeaf', () => {
  it('spells out the board date', () => {
    expect(dailyLeafText('2026-12-06')).toEqual({
      month: 'December',
      day: '6',
      weekday: 'Sunday',
      week: 'Week 49 · 2026',
    })
  })

  it('uses the ISO week year at the turn of the year', () => {
    expect(isoWeek(parseBoardDate('2026-12-31'))).toEqual({ week: 53, year: 2026 })
    expect(isoWeek(parseBoardDate('2027-01-01'))).toEqual({ week: 53, year: 2026 })
    expect(isoWeek(parseBoardDate('2027-01-04'))).toEqual({ week: 1, year: 2027 })
  })

  it('refuses dates that are not real days', () => {
    expect(parseBoardDate('2026-02-31')).toBeNull()
    expect(parseBoardDate('today')).toBeNull()
    expect(dailyLeafShapes('nope')).toEqual([])
  })

  it('is an A6 card with serif writing and sans structure', () => {
    const shapes = dailyLeafShapes('2026-12-06')
    const card = shapes.find((s) => s.meta.dailyLeaf === 'card')
    expect([card.w, card.h]).toEqual([LEAF_W, LEAF_H])
    expect([LEAF_W, LEAF_H]).toEqual([340, 480])
    const byPart = Object.fromEntries(shapes.map((s) => [s.meta.dailyLeaf, s]))
    expect(byPart.day.props.fontFamily).toBe('serif')
    expect(byPart.weekday.props.fontFamily).toBe('serif')
    expect(byPart.month.props.fontFamily).toBe('sans')
    expect(byPart.week.props.fontFamily).toBe('sans')
    for (const s of shapes) {
      expect(s.x).toBeGreaterThanOrEqual(card.x)
      expect(s.y + s.h).toBeLessThanOrEqual(card.y + card.h)
    }
  })
})
