/**
 * The Apply card's count when a list mixes mind map steps with other steps.
 * Each step is read on the board the steps before it leave, so a branch that
 * grew, shrank or moved earlier in the list counts as it is by then. The count
 * is held to the person's nodes that the board engine really takes.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { applyBoardBatch } from '../src/canvas-engine/core/boardEngine.js'
import { forgetGroupMemory } from '../src/canvas-engine/core/boardRules.js'
import { needsApproval, summarizeBatch } from '../src/runtime/bulk-approval.js'
import { choicesFor, madeUpMindMapShapes } from './support/madeUpMindMaps.js'

const base = (id, more) => ({ id, x: 0, y: 0, w: 168, h: 44, zIndex: 1, pageId: 'page-1', parentId: null, ...more })
const node = (id, parentId, more = {}) => base(id, {
  type: 'mindnode', props: { content: `Node ${id}` }, meta: { mindmap: { mapId: 'map', parentId, order: 1000 } }, ...more,
})
const note = (id, more = {}) => base(id, { type: 'note', props: { content: `Words ${id}` }, ...more })
const frame = (id) => base(id, { type: 'frame', w: 900, h: 700, props: { label: id } })
const boardOf = (list) => ({ shapes: Object.fromEntries(list.map((shape) => [shape.id, shape])), currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null })

const mindmap = (action, params) => ({ actionType: 'mindmap', params: { action, ...params } })
const remove = (nodeId) => mindmap('confirm_delete', { nodeId })
const reparent = (nodeId, newParentId) => mindmap('restructure', { moves: [{ nodeId, newParentId }] })
const manipulate = (operation, targets, params) => ({ actionType: 'manipulate', params: { operation, targets, params } })
const create = (config) => ({ actionType: 'create', params: { type: 'note', config } })

/** root > a > a1, a2 and root > b > b1 */
const MAP = [node('root', null), node('a', 'root'), node('a1', 'a'), node('a2', 'a'), node('b', 'root'), node('b1', 'b')]

/** Count the steps, then apply them: the summary, and the ids from the start that are gone. Lines do not count. */
function countAndApply(list, operations) {
  const board = boardOf(list)
  const summary = summarizeBatch({ operations }, board)
  const { board: after, receipt } = applyBoardBatch(board, { operations })
  expect(receipt.errors).toEqual([])
  const gone = Object.keys(board.shapes).filter((id) => !after.shapes[id] && board.shapes[id].type !== 'arrow')
  return { summary, gone: gone.toSorted() }
}

beforeEach(() => forgetGroupMemory())

describe('a mind map step after another step in the same list', () => {
  it.each([
    ['a branch moved in goes too', [reparent('b', 'a'), remove('a')], ['a', 'a1', 'a2', 'b', 'b1']],
    ['a branch moved out stays', [reparent('a1', 'b'), remove('a')], ['a', 'a2']],
    ['nodes grouped under a new one go with it', [mindmap('restructure', { group: { nodeIds: ['b1'], parentId: 'a', label: 'New' } }), remove('a')], ['a', 'a1', 'a2', 'b1']],
    ['nodes the list added are not a loss', [mindmap('create_nodes', { parentId: 'b1', labels: ['x', 'y', 'z'] }), remove('b')], ['b', 'b1']],
    ['a parent changed by a plain update', [{ actionType: 'update', params: { id: 'b1', config: { meta: { mindmap: { mapId: 'map', parentId: 'a', order: 1 } } } } }, remove('a')], ['a', 'a1', 'a2', 'b1']],
    ['two branches', [remove('a1'), remove('b')], ['a1', 'b', 'b1']],
  ])('%s', (_name, operations, expected) => {
    const { summary, gone } = countAndApply(MAP, operations)
    expect(gone).toEqual(expected)
    expect(summary.counts.delete).toBe(expected.length)
    expect(needsApproval(summary, 'deletes')).toBe(expected.length >= 3)
  })

  it('a branch and a frame of notes add up', () => {
    const { summary, gone } = countAndApply([...MAP, frame('plan'), note('n', { parentId: 'plan' })], [remove('b1'), manipulate('delete', ['plan'])])
    expect(gone).toEqual(['b1', 'n', 'plan'])
    expect(summary.counts.delete).toBe(3)
    expect(needsApproval(summary, 'deletes')).toBe(true)
  })

  it('a map in a frame: the branch that went first is not counted again with the frame', () => {
    const list = [frame('plan'), ...MAP.map((shape) => ({ ...shape, parentId: 'plan' }))]
    const { summary, gone } = countAndApply(list, [remove('a'), manipulate('delete', ['plan'])])
    expect(gone).toHaveLength(7)
    expect(summary.counts.delete).toBe(7)
  })

  it('a redraw that clears a frame counts the nodes in it', () => {
    const list = [frame('plan'), ...MAP.map((shape) => ({ ...shape, parentId: 'plan' }))]
    const redraw = [manipulate('delete', ['plan'], { reason: 'replace-layout-template' }), { actionType: 'create', params: { type: 'frame', config: { id: 'plan', label: 'Plan' } } }]
    const { summary } = countAndApply(list, redraw)
    expect(summary.counts).toMatchObject({ delete: 6, update: 1 })
  })
})

it('a note the list put in a frame with no id of its own is not a loss when the frame goes', () => {
  const { summary, gone } = countAndApply([frame('plan'), note('n', { parentId: 'plan' })], [create({ content: 'New', parentId: 'plan' }), manipulate('delete', ['plan'])])
  expect(gone).toEqual(['n', 'plan'])
  expect(summary.counts).toMatchObject({ create: 1, delete: 2 })
})

it('is the number of the person\'s nodes that go, over several steps on 500 made-up maps', () => {
  let taken = 0
  for (let seed = 1; seed <= 500; seed += 1) {
    const t = choicesFor(seed)
    const made = madeUpMindMapShapes(t)
    const board = { ...boardOf([]), shapes: Array.isArray(made) ? boardOf(made).shapes : made }
    const nodes = Object.values(board.shapes).filter((shape) => shape.type === 'mindnode')
    const some = () => t.pick(nodes).id
    const operations = [
      mindmap('create_nodes', { parentId: some(), labels: ['x', 'y'] }), reparent(some(), some()),
      remove(some()), reparent(some(), some()), remove(some()),
    ]
    forgetGroupMemory()
    const { board: after } = applyBoardBatch(board, { operations })
    const went = nodes.filter(({ id }) => !after.shapes[id]).length
    forgetGroupMemory()
    expect({ seed, count: summarizeBatch({ operations }, board).counts.delete }).toEqual({ seed, count: went })
    taken += went
  }
  expect(taken).toBeGreaterThan(500)
})
