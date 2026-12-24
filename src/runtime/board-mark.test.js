import { describe, it, expect } from 'vitest'
import { buildBoardIndex } from '../../shared/boardIndex.js'
import { buildStoreState } from './store-state.js'
import { sanitizeBoardIndex } from './board-mark.js'

describe('board index geometry', () => {
  const shapes = [
    { id: 'f1', type: 'frame', x: 0, y: 0, w: 800.4, h: 600, props: { label: 'Trip' } },
    { id: 'n1', type: 'note', x: 10, y: 10, props: { content: 'Flights', w: 200, h: 180 }, parentId: 'f1' },
    { id: 'a1', type: 'arrow', x: 0, y: 0, props: { startBinding: { shapeId: 'n1' }, endBinding: 'f1' } },
  ]

  it('keeps size, parent frame and connector ends', () => {
    const index = buildBoardIndex(buildStoreState({ shapes }))
    expect(index.shapes.f1).toMatchObject({ w: 800, h: 600 })
    expect(index.shapes.f1).not.toHaveProperty('parentId')
    expect(index.shapes.n1).toMatchObject({ w: 200, h: 180, parentId: 'f1' })
    expect(index.shapes.a1).toMatchObject({ from: 'n1', to: 'f1' })
  })

  it('sanitizes the new fields with bounds, and keeps old marks as they were', () => {
    const clean = sanitizeBoardIndex({
      shapes: {
        n1: { type: 'note', x: 1, y: 2, label: 'x', words: 1, contentHash: 'h', w: 'nope', h: -5, parentId: 'p'.repeat(500), from: { shapeId: 7 }, extra: 'dropped' },
        old: { type: 'note', x: 1, y: 2, label: 'y', words: 1, contentHash: 'h2' },
      },
      selectedIds: [],
    })
    expect(clean.shapes.n1).toEqual({ type: 'note', x: 1, y: 2, label: 'x', words: 1, contentHash: 'h', parentId: 'p'.repeat(200) })
    expect(clean.shapes.old).toEqual({ type: 'note', x: 1, y: 2, label: 'y', words: 1, contentHash: 'h2' })
  })
})
