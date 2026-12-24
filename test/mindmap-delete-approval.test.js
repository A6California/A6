/**
 * Taking a mind map branch away asks like any other delete. Each list goes
 * through the approval guard to the real bridge and a real board, and the
 * card's count is held to the nodes that really went.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyBoardBatch } from '../src/canvas-engine/core/boardEngine.js'
import { forgetGroupMemory } from '../src/canvas-engine/core/boardRules.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { __resetActionRegistryForTests } from '../src/runtime/action-registry.js'
import { needsApproval, resolveApproval, summarizeBatch, withBulkApproval } from '../src/runtime/bulk-approval.js'
import { bridgeOnBoard, onWire, seedBoard } from './support/bridgeOnBoard.js'
import { choicesFor, madeUpMindMapShapes } from './support/madeUpMindMaps.js'

const node = (id, parentId, mindmap = {}, more = {}) => ({
  id, type: 'mindnode', x: 0, y: 0, w: 168, h: 44, props: { content: `Node ${id}` },
  meta: { mindmap: { mapId: 'map', parentId, order: 1000, ...mindmap } }, ...more,
})
const line = (from, to) => ({
  id: `line-${to}`, type: 'arrow', x: 0, y: 0, w: 10, h: 10,
  props: { startBinding: { shapeId: from }, endBinding: { shapeId: to } }, meta: { mindEdge: { mapId: 'map', childId: to } },
})
const step = (action, params) => ({ id: action, actionType: 'mindmap', params: { action, ...params } })
const remove = (nodeId) => step('confirm_delete', { nodeId })
const deleteItems = (...targets) => ({ id: 'del', actionType: 'manipulate', params: { operation: 'delete', targets } })
const byId = (list) => Object.fromEntries(list.map((shape) => [shape.id, shape]))
const count = (list, operations, options) => summarizeBatch({ operations }, { shapes: byId(list) }, options)

/** A branch `a` of `size` nodes: a, and the rest in a chain of fives under it. */
const branch = (size, meta = {}) => [
  node('root', null), node('b', 'root'), node('a', 'root', meta),
  ...Array.from({ length: size - 1 }, (_, i) => node(`a${i}`, i % 5 ? `a${i - 1}` : 'a')),
]

describe('what taking a branch away counts', () => {
  it.each([[2, false], [3, true], [21, true]])('a branch of %i nodes: asks is %s, under both rules that ask', (size, asks) => {
    const summary = count(branch(size), [remove('a')])
    expect(summary).toMatchObject({ counts: { create: 0, update: 0, move: 0, delete: size }, total: size })
    expect([needsApproval(summary, 'deletes'), needsApproval(summary, 'bulk'), needsApproval(summary, 'none')]).toEqual([asks, asks, false])
    expect(summary.labels[0]).toBe('Node a')
  })

  it('counts the nodes a collapsed branch hides', () => {
    expect(count(branch(21, { collapsed: true }), [remove('a')]).counts.delete).toBe(21)
  })

  it('leaves out the lines that go with the nodes', () => {
    const list = [node('root', null), node('a', 'root'), node('a1', 'a'), line('root', 'a'), line('a', 'a1')]
    expect(applyBoardBatch({ shapes: byId(list), selectedIds: new Set() }, { operations: [remove('a')] }).receipt.deletedIds).toHaveLength(4)
    expect(count(list, [remove('a')]).counts.delete).toBe(2)
  })

  it('leaves out a locked node and what hangs under it', () => {
    const list = [node('root', null), node('a', 'root'), node('a1', 'a'), node('kept', 'a', { collapsed: true }, { locked: true }), node('k1', 'kept'), node('k2', 'k1')]
    const summary = count(list, [remove('a')])
    expect(summary).toMatchObject({ counts: { delete: 2 }, labels: ['Node a', 'Node a1'] })
    expect(needsApproval(summary, 'deletes')).toBe(false)
  })

  it.each([
    ['a locked branch', [node('root', null), node('a', 'root', {}, { locked: true }), node('a1', 'a'), node('a2', 'a')], remove('a')],
    ['a node that is not there', branch(5), remove('ghost')],
    ['an item that is not a node', [{ id: 'a', type: 'note', props: {} }], remove('a')],
    ['no node named', branch(5), step('confirm_delete', {})],
    ['a proposal', branch(5), step('propose_delete', { nodeId: 'a' })],
    ['another action', branch(5), step('rename_node', { nodeId: 'a', label: 'x' })],
  ])('%s counts nothing', (_name, list, operation) => {
    expect(count(list, [operation])).toMatchObject({ total: 0, labels: [] })
  })

  it('a branch marked by a proposal still asks: the mark is no yes from the person', () => {
    const marked = branch(3).map((shape) => ({ ...shape, meta: { mindmap: { ...shape.meta.mindmap, pendingDelete: true } } }))
    expect(needsApproval(count(marked, [remove('a')]), 'deletes')).toBe(true)
  })

  it('counts a node once, however many steps of the list take it', () => {
    const list = branch(6)
    for (const operations of [
      [remove('a'), remove('a')],
      [remove('a0'), remove('a')],
      [remove('a'), deleteItems('a', 'a0')],
      [deleteItems('a4'), remove('a')],
    ]) expect(count(list, operations).counts.delete).toBe(6)
  })

  it('leaves out the nodes Em made, and counts the ones of the person under them', () => {
    const summary = count(branch(6), [remove('a')], { isOwn: (id) => ['a', 'a0', 'a1'].includes(id) })
    expect(summary).toMatchObject({ counts: { delete: 3 }, labels: ['Node a2', 'Node a3', 'Node a4'] })
  })

  it('is the number of nodes the board engine takes, on 1,000 made-up maps', () => {
    let taken = 0
    for (let seed = 1; seed <= 1000; seed += 1) {
      const t = choicesFor(seed)
      const made = madeUpMindMapShapes(t)
      const shapes = Array.isArray(made) ? byId(made) : made
      const nodes = Object.values(shapes).filter((shape) => shape.type === 'mindnode')
      const operations = [remove(t.pick(nodes).id)]
      forgetGroupMemory()
      const { receipt } = applyBoardBatch({ shapes, selectedIds: new Set() }, { operations })
      const went = receipt.deletedIds.filter((id) => shapes[id].type === 'mindnode')
      expect({ seed, count: summarizeBatch({ operations }, { shapes }).counts.delete }).toEqual({ seed, count: went.length })
      taken += went.length
    }
    expect(taken).toBeGreaterThan(1000)
  })
})

describe('the Apply card, on a real board', () => {
  const shapes = () => useCanvasStore.getState().shapes
  const nodesLeft = () => Object.values(shapes()).filter((shape) => shape.type === 'mindnode').map((shape) => shape.id).toSorted()

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    forgetGroupMemory()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    __resetActionRegistryForTests()
  })

  /** A turn of Em's on this board, whose card the person answers with `answer`. */
  function turn(list, answer) {
    seedBoard(list)
    history.clear()
    const { bridge, copy, sent } = bridgeOnBoard()
    const cards = []
    const toolCtx = { getStoreState: () => copy }
    const sseWriter = {
      write(event) {
        if (event.type !== 'approval_request') return
        cards.push(event)
        setTimeout(() => resolveApproval(event.approvalId, answer), 0)
      },
    }
    const run = withBulkApproval((call) => toolCtx.clientBridge.applyCanvasBatch({ goal: 'Em: map', operations: call.operations }), { toolCtx, sseWriter, rule: 'deletes' })
    toolCtx.clientBridge = run.guardBridge(bridge)
    return { cards, sent, send: (...operations) => run({ name: 'mind_map', arguments: {}, operations }) }
  }

  it('Apply takes the branch away, and one undo brings it back', async () => {
    const { cards, send } = turn(branch(21), true)
    const before = onWire(shapes())
    expect(await send(remove('a'))).toMatchObject({ confirmed: true })
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ total: 21, counts: { delete: 21 } })
    expect(cards[0].labels[0]).toBe('Node a')
    expect(nodesLeft()).toEqual(['b', 'root'])
    history.undo()
    expect(onWire(shapes())).toEqual(before)
  })

  it('Cancel sends nothing, and asking for it again shows the card again', async () => {
    const { cards, sent, send } = turn(branch(21), false)
    const before = onWire(shapes())
    expect(await send(remove('a'))).toMatchObject({ confirmed: false, declined: true, outcome: 'declined', applied: 0 })
    expect(await send(remove('a'))).toMatchObject({ declined: true })
    expect(cards).toHaveLength(2)
    expect(sent).toEqual([])
    expect(onWire(shapes())).toEqual(before)
  })

  it('asks once: a yes covers the rest of the step', async () => {
    const more = ['c', 'd', 'e'].map((id) => node(id, 'b'))
    const { cards, send } = turn([...branch(4), ...more], true)
    await send(remove('a'))
    expect(await send(remove('b'))).toMatchObject({ confirmed: true })
    expect(cards).toHaveLength(1)
    expect(nodesLeft()).toEqual(['root'])
  })

  it('small branches add up over calls, and a locked one that stays adds nothing', async () => {
    const list = [node('root', null), node('a', 'root'), node('a1', 'a'), node('b', 'root'), node('kept', 'root', {}, { locked: true })]
    const { cards, send } = turn(list, true)
    await send(remove('a'))
    await send(remove('kept'))
    expect(cards).toEqual([])
    await send(remove('b'))
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ counts: { delete: 3 }, alreadyApplied: 2 })
  })

  it('no card for a map Em made in this turn', async () => {
    const { cards, send } = turn([node('root', null)], true)
    const made = await send(step('create_map', { label: 'Trip', labels: ['Fly', 'Stay', 'Eat'] }))
    const { rootId } = made.operationResults[0].mindmap
    expect(await send(remove(rootId))).toMatchObject({ confirmed: true })
    expect(cards).toEqual([])
    expect(nodesLeft()).toEqual(['root'])
  })
})
