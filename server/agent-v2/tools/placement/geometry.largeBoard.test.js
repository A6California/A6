import { describe, expect, it } from 'vitest'
import { findBestPackingRegion, rectsIntersect } from './geometry.js'

// Sixty notes in a block at the top-left of the board.
const notes = Array.from({ length: 60 }, (_, i) => ({ x: (i % 10) * 300, y: Math.floor(i / 10) * 300, w: 240, h: 240 }))
const note = { w: 240, h: 240 }
const boardOf = (span) => ({ x: -480, y: -480, w: span, h: span })

describe('finding free space on a very large board', () => {
  it('still finds a clear place on a board a million pixels across', () => {
    // Before the search was bounded this ran out of memory.
    const found = findBestPackingRegion(boardOf(1_000_000), 12, note, 24, notes, { anchor: { x: 100, y: 100 }, layout: 'auto' })

    expect(found.score).not.toBeNull()
    expect(notes.some((other) => rectsIntersect(found.region, other, 24))).toBe(false)
  })

  it('answers the same as before on an ordinary board', () => {
    // 5,000 px across is far under the limit, so the search step is unchanged.
    const found = findBestPackingRegion(boardOf(5000), 6, note, 24, notes, { anchor: { x: 100, y: 100 }, layout: 'columns:3' })

    expect(found.region).toEqual({ x: -272, y: 1840, w: 768, h: 504, layout: 'columns:3' })
  })

  it('keeps the first of equally good places, as it always did', () => {
    // An empty board with no anchor: every place scores alike, so the first one tried wins.
    const found = findBestPackingRegion({ x: 0, y: 0, w: 2000, h: 1000 }, 1, note, 24, [], { layout: 'row' })

    expect(found.region).toEqual({ x: 16, y: 16, w: 240, h: 240, layout: 'row' })
  })
})
