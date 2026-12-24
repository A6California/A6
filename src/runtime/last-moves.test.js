import { describe, expect, it } from 'vitest'
import { buildBoardIndex } from '../../shared/boardIndex.js'
import { buildStoreState } from './store-state.js'
import { describeLastMoves, LAST_MOVES_HEADER, movesThisTurn } from './last-moves.js'

const note = (id, content, x, y, w = 240, h = 240) => ({ id, type: 'note', x, y, w, h, props: { content } })

describe('last moves', () => {
  it('lists what moved or resized from where to where, and nothing that stayed', () => {
    const start = buildBoardIndex(buildStoreState({ shapes: [note('a', 'Buy milk', 0, 280), note('b', 'Book venue', 0, 0), note('c', 'Fix bike', 280, 280)] }))
    const end = buildStoreState({ shapes: [note('a', 'Buy milk', 400, 280), note('b', 'Book venue', 0, 0, 320, 320), note('c', 'Fix bike', 281, 280)] })
    const moves = movesThisTurn(start, end)
    expect(moves.map((move) => move.id)).toEqual(['a', 'b'])
    expect(describeLastMoves(moves)).toEqual([
      LAST_MOVES_HEADER,
      '- "Buy milk" (a): from pos(0,280) 240×240 to pos(400,280) 240×240',
      '- "Book venue" (b): from pos(0,0) 240×240 to pos(0,0) 320×320',
    ])
  })

  it('keeps to the items Em named, when her copy says which they were', () => {
    const start = buildBoardIndex(buildStoreState({ shapes: [note('a', 'Buy milk', 0, 280), note('b', 'Book venue', 0, 0)] }))
    const end = buildStoreState({ shapes: [note('a', 'Buy milk', 400, 280), note('b', 'Book venue', 400, 0)] })
    expect(movesThisTurn(start, { ...end, namedByEm: ['a'] }).map((move) => move.id)).toEqual(['a'])
    expect(movesThisTurn(start, { ...end, namedByEm: [] })).toEqual([])
    expect(movesThisTurn(start, end).map((move) => move.id)).toEqual(['a', 'b'])
  })

  it('says nothing when nothing moved', () => {
    expect(describeLastMoves([])).toEqual([])
    expect(describeLastMoves(undefined)).toEqual([])
  })
})
