/**
 * The Apply card counts what a delete really takes: a frame or group with what
 * is in it, as the board engine deletes it. Each list is compiled by
 * change_board, counted by the approval, and applied by the engine or on the
 * real board store, and the three are held to the same items.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { executeToolCall } from '../server/agent-v2/tools/index.js'
import { compileChanges } from '../server/agent-v2/tools/changeBoard.js'
import { applyBoardBatch, revertBoardBatch } from '../src/canvas-engine/core/boardEngine.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { __resetActionRegistryForTests } from '../src/runtime/action-registry.js'
import { needsApproval, resolveApproval, summarizeBatch, withBulkApproval } from '../src/runtime/bulk-approval.js'
import { bridgeOnBoard, onWire, seedBoard } from './support/bridgeOnBoard.js'

const item = (id, more = {}) => ({ id, type: 'note', x: 0, y: 0, w: 100, h: 100, zIndex: 1, pageId: 'page-1', parentId: null, props: { content: `Words ${id}` }, ...more })
const holder = (type, id, more = {}) => item(id, { type, w: 900, h: 700, zIndex: 0, props: { label: id }, ...more })
const inside = (parentId, ...ids) => ids.map((id) => item(id, { parentId }))
const del = (...ids) => ({ op: 'delete', ids })
const FRAME = [holder('frame', 'plan'), ...inside('plan', 'a', 'b', 'c')]

const boardOf = (list) => ({ shapes: Object.fromEntries(list.map((shape) => [shape.id, shape])), currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null })

/** The card's summary of a list of steps, and what the engine did with the same steps. */
function countAndApply(list, operations, options) {
  const board = boardOf(list)
  const sent = JSON.stringify(operations)
  const summary = summarizeBatch({ operations }, { shapes: board.shapes, currentPageId: 'page-1' }, options)
  expect(JSON.stringify(operations)).toBe(sent)
  const applied = applyBoardBatch(board, { id: 'tx', operations })
  expect(revertBoardBatch(applied.board, applied.inverse).shapes).toEqual(board.shapes)
  return { summary, gone: applied.receipt.deletedIds.toSorted(), asks: needsApproval(summary, 'deletes') }
}

function change(list, changes, options) {
  const compiled = compileChanges({ changes }, { shapes: boardOf(list).shapes })
  expect(compiled.error).toBeUndefined()
  return countAndApply(list, compiled.operations, options)
}

describe('the count of a delete is what the engine takes', () => {
  const locked = { locked: true }
  it.each([
    ['a frame and its three notes', FRAME, [del('plan')], ['a', 'b', 'c', 'plan']],
    ['a locked note in the frame stays', [...FRAME.slice(0, 3), item('c', { parentId: 'plan', ...locked })], [del('plan')], ['a', 'b', 'plan']],
    ['a locked frame stays with its notes', [holder('frame', 'plan', locked), ...FRAME.slice(1), item('d')], [del('plan', 'd')], ['d']],
    ['groups in groups in the frame', [holder('frame', 'plan'), holder('group', 'g', { parentId: 'plan' }), holder('group', 'h', { parentId: 'g' }), ...inside('h', 'a', 'b'), ...inside('g', 'c')], [del('plan')], ['a', 'b', 'c', 'g', 'h', 'plan']],
    ['a locked group in the frame stays whole', [holder('frame', 'plan'), holder('group', 'g', { parentId: 'plan', ...locked }), ...inside('g', 'a', 'b'), ...inside('plan', 'c')], [del('plan')], ['c', 'plan']],
    ['a frame named beside its notes', FRAME, [del('plan', 'a', 'b')], ['a', 'b', 'c', 'plan']],
    ['a note, then the frame it was in', FRAME, [del('a'), del('plan')], ['a', 'b', 'c', 'plan']],
    ['notes taken out of the frame first', FRAME, [{ op: 'move', ids: ['a', 'b', 'c'], into: 'board' }, del('plan')], ['plan']],
    ['notes put into the frame first', [holder('frame', 'plan'), item('a'), item('b'), item('c')], [{ op: 'move', ids: ['a', 'b', 'c'], into: 'plan' }, del('plan')], ['a', 'b', 'c', 'plan']],
  ])('%s', (_name, list, changes, gone) => {
    const out = change(list, changes)
    expect(out.gone).toEqual(gone)
    expect(out.summary.counts.delete).toBe(gone.length)
    expect(out.asks).toBe(gone.length >= 3)
  })

  it('leaves out what Em made, and counts the notes of the person in a frame of hers', () => {
    const isOwn = (id) => ['plan', 'a'].includes(id)
    expect(change(FRAME, [del('plan')], { isOwn }).summary.counts.delete).toBe(2)
    expect(change(FRAME, [del('plan')], { isOwn: () => true }).summary.total).toBe(0)
  })

  it('agrees with the receipt on 300 made-up boards and lists', () => {
    let seed = 7
    const upTo = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n) }
    for (let round = 0; round < 300; round += 1) {
      const list = Array.from({ length: 12 }, (_, i) => {
        const more = { zIndex: i, locked: upTo(6) === 0, parentId: i && upTo(3) ? `s${upTo(Math.min(i, 5))}` : null }
        return i < 5 ? holder(upTo(2) ? 'frame' : 'group', `s${i}`, more) : item(`s${i}`, more)
      })
      // Each step names items still on the board: one that emptied a group has already dissolved it.
      let board = boardOf(list)
      const live = () => { const ids = Object.keys(board.shapes); return ids[upTo(ids.length)] }
      const makeStep = () => (upTo(3)
        ? { actionType: 'manipulate', params: { operation: 'delete', targets: Array.from({ length: 1 + upTo(3) }, live) } }
        : { actionType: 'update', params: { id: `s${5 + upTo(7)}`, config: { parentId: board.shapes[`s${upTo(5)}`]?.id ?? null } } })
      const operations = []
      for (let left = 1 + upTo(4); left && Object.keys(board.shapes).length; left -= 1) {
        operations.push(makeStep())
        board = applyBoardBatch(board, { operations: operations.slice(-1) }).board
      }
      const { summary, gone } = countAndApply(list, operations)
      expect({ round, count: summary.counts.delete }).toEqual({ round, count: gone.length })
    }
  })
})

describe('one item counts once', () => {
  const manipulate = (operation, targets, params) => ({ actionType: 'manipulate', params: { operation, targets, params } })
  const create = (id) => ({ actionType: 'create', params: { type: 'note', config: { id, content: 'New' } } })
  const update = (id) => ({ actionType: 'update', params: { id, config: { content: 'x' } } })
  const counts = (operations, list = FRAME) => countAndApply(list, operations).summary.counts

  it('however many steps change it, and as a delete if one deletes it', () => {
    expect(counts([update('a'), manipulate('move', ['a', 'a', 'b'], { dx: 5 }), update('b')])).toEqual({ create: 0, update: 1, move: 1, delete: 0 })
    expect(counts([update('a'), manipulate('delete', ['a'])])).toEqual({ create: 0, update: 0, move: 0, delete: 1 })
  })

  it('a new item that takes over an id on the board changes that item, unless a lock holds it', () => {
    expect(counts([create('a'), create('new')])).toEqual({ create: 1, update: 1, move: 0, delete: 0 })
    expect(counts([create('a')], [item('a', { locked: true })])).toEqual({ create: 0, update: 0, move: 0, delete: 0 })
  })

  it('a page revised in place is a change to each of its parts, not a delete', () => {
    const page = FRAME.map((shape) => ({ ...shape, meta: { source: 'layout:compose-layout' } }))
    const redraw = [manipulate('delete', ['plan'], { reason: 'replace-layout-template' }), create('a')]
    expect(counts(redraw, page)).toEqual({ create: 1, update: 4, move: 0, delete: 0 })
    expect(counts([...redraw, manipulate('delete', ['a'])], page)).toMatchObject({ update: 3, delete: 1 })
  })
})

describe('on the real board, through the card', () => {
  const BOARD = [
    ...FRAME,
    item('pinned', { parentId: 'plan', locked: true }),
    holder('group', 'g', { parentId: 'plan' }), ...inside('g', 'd', 'e'),
    item('outside', { x: 2000 }),
  ]
  const onBoard = () => onWire(useCanvasStore.getState().shapes)

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    seedBoard(BOARD)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    __resetActionRegistryForTests()
  })

  /** Em deletes the frame, or sends another change, and the person answers the card. */
  async function deleteFrame(approve, change = del('plan')) {
    const { bridge, copy, answers } = bridgeOnBoard()
    const cards = []
    const sseWriter = { write(event) {
      if (event.type !== 'approval_request') return
      cards.push(event)
      setTimeout(() => resolveApproval(event.approvalId, approve), 0)
    } }
    const ctx = { getStoreState: () => copy, viewport: { x: 0, y: 0, w: 1440, h: 900 }, surfaceId: 'board', userId: 'local', userEmail: 'local', sseWriter: { write() {} }, localRuntime: true }
    const run = withBulkApproval((call) => executeToolCall(call, ctx), { toolCtx: ctx, sseWriter, rule: 'deletes' })
    ctx.clientBridge = run.guardBridge(bridge)
    const answer = await run({ name: 'change_board', arguments: { changes: [change] } })
    return { answer, cards, receipt: answers.at(-1) }
  }

  it('Apply: the card, the receipt and the board agree, and one undo brings it all back', async () => {
    const before = onBoard()
    const { cards, receipt } = await deleteFrame(true)
    const after = onBoard()
    expect(cards).toHaveLength(1)
    expect(cards[0].counts.delete).toBe(7)
    expect(receipt.deletedIds.toSorted()).toEqual(['a', 'b', 'c', 'd', 'e', 'g', 'plan'])
    expect(Object.keys(after).toSorted()).toEqual(['outside', 'pinned'])
    history.undo()
    expect(onBoard()).toEqual(before)
  })

  it('Cancel: nothing is sent and nothing changes', async () => {
    const before = onBoard()
    const { answer, cards, receipt } = await deleteFrame(false)
    expect(cards).toHaveLength(1)
    expect(answer).toMatchObject({ declined: true, applied: 0, requested: 7 })
    expect(receipt).toBeUndefined()
    expect(onBoard()).toEqual(before)
  })
  const timelineOverFrame = { op: 'compose', recipe: 'timeline', replace: 'plan', inputs: { title: 'Trip', steps: [{ label: 'Mon', items: ['One'] }] } }

  it('a timeline drawn over the frame asks too: Apply takes the notes, and one undo brings them back', async () => {
    useCanvasStore.getState().deleteShapes(['pinned'])
    history.clear()
    const before = onBoard()
    const { cards } = await deleteFrame(true, timelineOverFrame)
    expect(cards).toHaveLength(1)
    expect(cards[0].counts).toMatchObject({ update: 1, delete: 6 })
    expect(['a', 'b', 'c', 'd', 'e', 'g'].filter((id) => onBoard()[id])).toEqual([])
    expect(onBoard().plan).toBeTruthy()
    history.undo()
    expect(onBoard()).toEqual(before)
  })

  it('a timeline drawn over the frame, cancelled: the frame and its notes stay', async () => {
    const before = onBoard()
    const { answer, cards } = await deleteFrame(false, timelineOverFrame)
    expect(cards).toHaveLength(1)
    expect(answer).toMatchObject({ declined: true, applied: 0 })
    expect(onBoard()).toEqual(before)
  })
})
