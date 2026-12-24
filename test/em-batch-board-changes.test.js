/**
 * The window's answer to a list carries the items as they now are
 * (`boardChanges`), for the runtime's copy of the board. The bridge takes them
 * off, so no caller is told anything new.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { __resetActionRegistryForTests } from '../src/runtime/action-registry.js'
import { movesThisTurn } from '../src/runtime/last-moves.js'
import { buildBoardIndex } from '../shared/boardIndex.js'
import { executeLocalAction } from '../src/services/museLocalClient.js'
import { boardForEm, bridgeOnBoard, onWire } from './support/bridgeOnBoard.js'

// Drawing makes the diagram taller, as a real render may.
vi.mock('../src/canvas-engine/computed/renderComputed.js', async (original) => ({
  ...(await original()),
  buildComputedRenderPatch: async () => ({ ok: true, patch: { h: 555, props: { lastGoodOutput: '<svg/>' } }, receipt: {} }),
}))

const store = () => useCanvasStore.getState()
const manipulate = (operation, targets, params = {}) => ({ id: operation, actionType: 'manipulate', params: { operation, targets, params } })
const update = (id, config) => ({ id: 'update', actionType: 'update', params: { id, config } })
const create = (type, config) => ({ id: 'create', actionType: 'create', params: { type, config } })

const LIST = [
  create('note', { id: 'fresh', x: 900, y: 0, content: '- a\n- b' }),
  update('loose', { content: 'New words' }),
  manipulate('move', ['box'], { dx: 50, dy: 0 }),
  manipulate('delete', ['pair-a']),
  manipulate('render', ['diagram']),
]

function seed() {
  store().reset()
  history.clear()
  const note = (id, x, y, more = {}) => store().addShape({ id, type: 'note', x, y, w: 200, h: 200, props: { content: id }, ...more })
  store().addShape({ id: 'box', type: 'frame', x: 0, y: 0, w: 600, h: 400, props: { label: 'Box' } })
  note('inside', 20.4, 20, { parentId: 'box' })
  note('loose', 0, 600)
  note('untouched', 300, 600)
  note('pair-a', 0, 1000)
  note('pair-b', 300, 1000)
  store().groupShapes(['pair-a', 'pair-b'], { id: 'pair' })
  store().addShape({ id: 'diagram', type: 'computed', x: 0, y: 1400, w: 300, h: 200, props: { renderer: 'mermaid', source: 'graph TD; A-->B' } })
  note('caption', 400, 1400)
  store().groupShapes(['diagram', 'caption'], { id: 'figure' })
  history.clear()
}

/** A window that answers with no items. */
const noItems = { window: ({ withItems: _withItems, ...params }) => params }

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z'), toFake: ['Date'] })
  seed()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  __resetActionRegistryForTests()
})

describe('the items in the window\'s answer to a list', () => {
  it('holds every item the list touched as the board now holds it, and the ids that are gone', async () => {
    const answer = await executeLocalAction(createCanvasAdapter(null), 'batch', { batch: { operations: LIST }, withItems: true })
    expect(answer).toMatchObject({ createdIds: ['fresh'], updatedIds: ['loose'], deletedIds: ['pair-a'] })
    const { items, removedIds } = answer.boardChanges
    // Beside what was named: what the frame carried along, what the dissolved group let go, the group the drawing refit.
    expect(items.map((item) => item.id).sort()).toEqual(['box', 'diagram', 'figure', 'fresh', 'inside', 'loose', 'pair-b'])
    expect(removedIds.sort()).toEqual(['pair', 'pair-a'])
    for (const item of items) expect(item).toEqual(store().shapes[item.id])
    // After the drawing, not before it.
    expect(items.find((item) => item.id === 'diagram')).toMatchObject({ h: 555, props: { lastGoodOutput: '<svg/>' } })
    expect(items.find((item) => item.id === 'inside').x).toBe(70.4)
  })

  it('is there only when asked for', async () => {
    const answer = await executeLocalAction(createCanvasAdapter(null), 'batch', { batch: { operations: LIST } })
    expect(answer).not.toHaveProperty('boardChanges')
  })

  it('never leaves the bridge: a caller gets the same bytes as from a window that sends none', async () => {
    const batch = { id: 'tx', goal: 'Tidy', operations: [...LIST, manipulate('style', ['loose'], { matteFrame: true })] }
    const now = bridgeOnBoard()
    const told = await now.bridge.applyCanvasBatch(batch)
    expect(now.answers[0].boardChanges.items.length).toBeGreaterThan(0)

    seed()
    const without = bridgeOnBoard(noItems)
    const toldWithout = await without.bridge.applyCanvasBatch(batch)
    expect(without.answers[0]).not.toHaveProperty('boardChanges')

    expect(told).not.toHaveProperty('boardChanges')
    expect(JSON.stringify(told)).toBe(JSON.stringify(toldWithout))
  })
})

describe('Em\'s copy of the board after a list', () => {
  it('is the board, after one round trip', async () => {
    const { bridge, copy, sent } = bridgeOnBoard()
    const selected = copy.shapes.loose
    await bridge.applyCanvasBatch({ operations: [...LIST, manipulate('style', ['loose'], { fill: '#A8DAFF' })] })
    expect(sent).toEqual(['batch'])
    expect(onWire(copy.shapes)).toEqual(boardForEm().shapes)
    // The turn's selected items point at the objects in the copy: they stay the same objects.
    expect(copy.shapes.loose).toBe(selected)
    expect(selected.props.content).toBe('New words')
  })

  it('has an item deleted and made again under its id in the place the board gives it', async () => {
    const { bridge, copy } = bridgeOnBoard()
    await bridge.applyCanvasBatch({ operations: [manipulate('delete', ['loose']), create('note', { id: 'loose', content: 'Again' })] })
    expect(copy.shapes.loose.props.content).toBe('Again')
    expect(Object.keys(copy.shapes)).toEqual(Object.keys(store().shapes))
  })

  it('does not take in what the person changed on other items while a diagram was drawn', async () => {
    const { bridge, copy } = bridgeOnBoard()
    const answered = bridge.applyCanvasBatch({ operations: [manipulate('render', ['diagram'])] })
    store().updateShape('untouched', { x: 3000 })
    await answered
    expect(copy.shapes.diagram.h).toBe(555)
    expect(copy.shapes.untouched.x).toBe(300)
  })

  it('keeps the "what your last reply moved" note to the items Em named, though the copy also holds what was carried along', async () => {
    const { bridge, copy } = bridgeOnBoard()
    const start = buildBoardIndex(copy)
    await bridge.applyCanvasBatch({ operations: [manipulate('move', ['box'], { dx: 50, dy: 0 })] })
    await bridge.applyCanvasBatch({ operations: [manipulate('move', ['pair-a'], { dx: 0, dy: 700 })] })
    // The frame carried its note along, and the group around pair-a refit: both are right in the copy.
    expect(copy.shapes.inside.x).toBe(store().shapes.inside.x)
    expect(copy.shapes.inside.x).not.toBe(20.4)
    expect(copy.shapes.pair.h).toBe(store().shapes.pair.h)
    expect(movesThisTurn(start, copy).map((move) => move.id).sort()).toEqual(['box', 'pair-a'])
  })

  it('stays as it was when the answer carries no items, and the window is not asked again', async () => {
    const { bridge, copy, sent } = bridgeOnBoard(noItems)
    const before = onWire(copy)
    await bridge.applyCanvasBatch({ operations: LIST })
    expect(sent).toEqual(['batch'])
    expect(store().shapes.loose.props.content).toBe('New words')
    expect(onWire(copy)).toEqual(before)
  })
})
