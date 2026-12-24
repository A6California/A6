import { describe, expect, it } from 'vitest'
import { newestFirst } from '../src/lib/board-order.js'

describe('newestFirst', () => {
  it('puts the newest board on top and keeps undated boards in their order below', () => {
    const boards = [
      { id: 'alpha' },
      { id: 'board', createdAt: 100 },
      { id: 'beta' },
      { id: 'board-2', createdAt: 200 },
    ]
    expect(newestFirst(boards).map((board) => board.id)).toEqual(['board-2', 'board', 'alpha', 'beta'])
  })
})
