/**
 * mapOnBoard: the mind map rules' holder over a plain board.
 *
 * Each write must do what the store's own action does on the same board, must
 * leave the board it was given untouched, and must show at once in `shapes`
 * and `board`. The made-up boards and the chains of writes come from the same
 * seeded source as the other mind map comparisons.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetGroupMemory } from '../core/boardRules.js'
import { useCanvasStore } from '../core/store.js'
import { choicesFor, madeUpMindMapShapes } from '../../../test/support/madeUpMindMaps.js'
import { mapOnBoard } from './mapBoard.js'
import { estimatedNodeMeasure } from './measureCore.js'

const madeIds = vi.hoisted(() => ({ count: 0 }))
vi.mock('../utils/nanoid', async (original) => ({ ...(await original()), nanoid: () => `made${++madeIds.count}` }))

const BOARDS = 400
const plain = (value) => JSON.parse(JSON.stringify(value))
const facts = ({ shapes, selectedIds, activeGroupId }) => plain({ shapes, selectedIds: [...selectedIds], activeGroupId: activeGroupId ?? null })

/** Nothing in it can be changed any more. A Set cannot be frozen: its values are compared instead. */
function frozen(value) {
  if (value && typeof value === 'object' && !(value instanceof Set) && !Object.isFrozen(value)) {
    Object.freeze(value)
    Object.values(value).forEach(frozen)
  }
  return value
}

function madeUpBoard(t) {
  const shapes = madeUpMindMapShapes(t)
  const ids = Object.keys(shapes)
  return {
    shapes,
    currentPageId: 'page-1',
    selectedIds: new Set(t.chance(0.6) ? [t.pick(ids), t.pick(ids)] : []),
    activeGroupId: shapes.group && t.chance(0.5) ? 'group' : null,
  }
}

/** One made-up write: `[name, ...arguments]`, on the shapes as they are by then. */
function madeUpWrite(t, shapes) {
  const ids = Object.keys(shapes)
  const id = () => (ids.length && !t.chance(0.05) ? t.pick(ids) : 'not-on-the-board')
  const patch = () => t.pick([
    { x: t.int(-50, 900), y: t.int(-50, 900) },
    { w: t.int(40, 300) },
    { props: { label: t.pick(['A', 'Longer words', '']) } },
    { parentId: t.pick([null, 'frame', 'group']) },
    { locked: t.chance(0.5) },
  ])
  return t.pick([
    () => ['addShape', { type: 'note', x: t.int(0, 900), y: t.int(0, 900), w: 120, h: 80, props: { text: 'new' }, ...(t.chance(0.3) ? { parentId: t.pick(['frame', 'group']) } : {}) }],
    () => ['updateShape', id(), patch()],
    () => ['updateShapes', [{ id: id(), ...patch() }, { id: id(), ...patch() }]],
    () => ['deleteShapes', [id(), ...(t.chance(0.4) ? [id()] : [])]],
  ])()
}

function startTheStoreOn(board) {
  madeIds.count = 0
  forgetGroupMemory()
  useCanvasStore.setState({ ...board, shapes: structuredClone(board.shapes), selectedIds: new Set(board.selectedIds) })
}

beforeEach(() => {
  useCanvasStore.getState().reset()
  forgetGroupMemory()
})

describe('mapOnBoard', () => {
  it(`each write does what the store's own action does, on ${BOARDS} made-up boards, and the board given is never changed`, () => {
    const done = { addShape: 0, updateShape: 0, updateShapes: 0, deleteShapes: 0, changed: 0 }
    for (let seed = 1; seed <= BOARDS; seed += 1) {
      const t = choicesFor(seed)
      const board = madeUpBoard(t)
      const given = frozen({ ...board, shapes: structuredClone(board.shapes) })
      const before = facts(given)

      startTheStoreOn(board)
      const writes = Array.from({ length: t.int(1, 5) }, () => {
        const [name, ...args] = plain(madeUpWrite(t, useCanvasStore.getState().shapes))
        const answer = useCanvasStore.getState()[name](...structuredClone(args))
        return { name, args, answer, after: facts(useCanvasStore.getState()) }
      })

      madeIds.count = 0
      forgetGroupMemory()
      const at = mapOnBoard(given)
      writes.forEach(({ name, args, answer, after }, i) => {
        const where = `board ${seed}, write ${i + 1} (${name})`
        const was = at.board
        expect(at[name](...structuredClone(args)), where).toEqual(answer)
        expect(facts(at.board), where).toEqual(after)
        expect(at.shapes, where).toBe(at.board.shapes)
        done[name] += 1
        if (at.board !== was) done.changed += 1
      })
      expect(facts(given), `the board given, board ${seed}`).toEqual(before)
    }
    for (const name of ['addShape', 'updateShape', 'updateShapes', 'deleteShapes']) expect(done[name], name).toBeGreaterThan(150)
    expect(done.changed).toBeGreaterThan(800)
  })

  it('a new shape is on the board at once, under the id it answers with', () => {
    const at = mapOnBoard({ shapes: {}, currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null })
    const id = at.addShape({ type: 'note', x: 1, y: 2, w: 100, h: 80, props: {} })
    expect(at.shapes[id]).toMatchObject({ id, type: 'note', x: 1, y: 2 })
  })

  it('a deleted shape is gone at once, and the board from before still has it', () => {
    const board = { shapes: { a: { id: 'a', type: 'note', x: 0, y: 0, w: 10, h: 10, props: {} } }, currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null }
    const at = mapOnBoard(board)
    at.deleteShapes(['a'])
    expect(at.shapes.a).toBeUndefined()
    expect(board.shapes.a).toBeDefined()
    expect(at.board).not.toBe(board)
  })

  it('sizes a node by the estimate unless it is given a measure, and works at zoom 1', () => {
    const board = { shapes: {}, currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null }
    expect(mapOnBoard(board).measureNodeSize).toBe(estimatedNodeMeasure.measureNodeSize)
    const measure = () => ({ w: 1, h: 1 })
    expect(mapOnBoard(board, measure).measureNodeSize).toBe(measure)
    expect(mapOnBoard(board).zoom).toBe(1)
  })
})
