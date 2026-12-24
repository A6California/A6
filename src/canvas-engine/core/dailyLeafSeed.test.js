import { describe, expect, it } from 'vitest'
import { LEAF_H, LEAF_ORIGIN, LEAF_W } from '../utils/dailyLeaf.js'
import { leafDueOnOpen, wasGivenLeaf } from './dailyLeafSeed.js'

const TODAY = '2026-12-24'
const boardOf = (...shapes) => ({ shapes: Object.fromEntries(shapes.map((s) => [s.id, s])), currentPageId: 'page-1' })
const item = (id, box, type = 'note') => ({ id, type, pageId: 'page-1', parentId: null, zIndex: 1, props: {}, meta: {}, ...box })
const open = (board, vaultCopy = null, date = TODAY) => leafDueOnOpen({ date, today: TODAY, vaultCopy, board })
const cardOf = (leaf) => leaf.find((s) => s.meta.dailyLeaf === 'card')
const covers = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

describe('when a daily board is given its leaf', () => {
  it('gives a new board today its leaf, as one group at the usual spot', () => {
    const leaf = open(boardOf())
    const group = leaf.find((s) => s.type === 'group')
    expect(leaf).toHaveLength(7)
    expect(leaf.filter((s) => s.parentId === group.id)).toHaveLength(6)
    expect(cardOf(leaf)).toMatchObject({ ...LEAF_ORIGIN, w: LEAF_W, h: LEAF_H, pageId: 'page-1' })
  })

  it('gives an existing board without a mark or a leaf its leaf', () => {
    const board = boardOf(item('n', { x: 2000, y: 2000, w: 200, h: 200 }))
    expect(cardOf(open(board, { shapes: board.shapes }))).toMatchObject(LEAF_ORIGIN)
  })

  it('gives nothing to a board from before the mark that has its leaf', () => {
    const given = boardOf(...open(boardOf()))
    expect(open(given, { shapes: given.shapes })).toEqual([])
    // The window's copy lost it, the file still has it.
    expect(open(boardOf(), { shapes: given.shapes })).toEqual([])
  })

  it('gives nothing to a marked board whose leaf was deleted', () => {
    expect(open(boardOf(), { shapes: {}, dailyLeaf: true })).toEqual([])
  })

  it('gives nothing on another day, past or future', () => {
    expect(open(boardOf(), null, '2026-12-23')).toEqual([])
    expect(open(boardOf(), null, '2026-12-25')).toEqual([])
    expect(open(boardOf(), null, null)).toEqual([])
  })

  it('follows how the person starts their days', () => {
    const openWith = (dailyStart) => leafDueOnOpen({ date: TODAY, today: TODAY, dailyStart, vaultCopy: null, board: boardOf() })
    expect(openWith('calendar')).toHaveLength(7)
    expect(openWith('none')).toEqual([])
    expect(openWith(undefined)).toHaveLength(7)
  })

  it('reads the mark only when it is true', () => {
    expect(wasGivenLeaf(null)).toBe(false)
    expect(wasGivenLeaf({ dailyLeaf: false, shapes: {} })).toBe(false)
    expect(wasGivenLeaf({ dailyLeaf: true })).toBe(true)
  })
})

describe('where the leaf goes', () => {
  it.each([
    ['a note', item('a', { x: 160, y: 140, w: 220, h: 200 })],
    ['a frame', item('a', { x: 100, y: 100, w: 900, h: 700 }, 'frame')],
    ['a drawing', item('a', { x: 300, y: 300, w: 80, h: 80 }, 'draw')],
  ])('moves beside %s in the usual spot and leaves it where it is', (_name, inTheWay) => {
    const board = boardOf(inTheWay)
    const before = structuredClone(board)
    const card = cardOf(open(board))
    expect(covers(card, inTheWay)).toBe(false)
    expect(card.x).toBeGreaterThanOrEqual(0)
    expect(card.y).toBeGreaterThanOrEqual(0)
    expect(board).toEqual(before)
  })

  it('finds a free spot past a wide, full board', () => {
    const full = item('wall', { x: 0, y: 0, w: 4000, h: 5760 }, 'frame')
    expect(covers(cardOf(open(boardOf(full))), full)).toBe(false)
  })
})
