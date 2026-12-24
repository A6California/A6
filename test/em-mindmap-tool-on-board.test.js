/**
 * Em's mind map tool, from her call to the person's board and back, on the real
 * bridge and a real board.
 *
 * Each action goes to the board as a one-step list, and the answer brings back
 * every item it changed. So after each call Em's own copy of the board is the
 * board, places and sizes too: before, it was patched from what she had asked
 * for, and where the layout had put things was a guess.
 *
 * Also held here: what Em is told, the words when the window is silent (2.5 s, also
 * behind the approval guard her turns run with), what the "what your last reply
 * moved" note says, one undo step per action, and the Apply card when she takes
 * a branch away: Apply and its undo, Cancel, and no card for a small branch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { commitMindmapStep } from '../server/agent-v2/tools/boardStep.js'
import { handler, readHandler } from '../server/agent-v2/tools/mindMap.js'
import { buildBoardIndex } from '../shared/boardIndex.js'
import { history } from '../src/canvas-engine/core/history.js'
import { MINDMAP_STEP_ACTIONS } from '../src/canvas-engine/core/boardSteps.js'
import { forgetGroupMemory } from '../src/canvas-engine/core/boardRules.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { __resetActionRegistryForTests } from '../src/runtime/action-registry.js'
import { resolveApproval, withBulkApproval } from '../src/runtime/bulk-approval.js'
import { describeLastMoves, LAST_MOVES_HEADER, movesThisTurn } from '../src/runtime/last-moves.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { executeLocalAction } from '../src/services/museLocalClient.js'
import { boardForEm, onWire } from './support/bridgeOnBoard.js'
import { choicesFor, madeUpMindMapShapes, madeUpMindMapStepCall } from './support/madeUpMindMaps.js'
import { mindMapOnBoard } from './support/mindMapOnBoard.js'

const store = () => useCanvasStore.getState()
const undoSteps = () => history.pointer + 1

const node = (id, parentId, x, y, mindmap = {}, more = {}) => ({
  id, type: 'mindnode', x, y, w: 168, h: 44, props: { content: `Node ${id}` },
  meta: { mindmap: { mapId: 'map', parentId, order: x + y, ...mindmap } }, ...more,
})
const note = { id: 'note', type: 'note', x: 40, y: 900, w: 200, h: 200, props: { content: 'Not in the map' } }

/** A Flow of root, a (a1, a2) and b, not yet tidied, and a note beside it. */
const FLOW = {
  root: node('root', null, 0, 0, { layoutMode: 'flow', direction: 'right' }),
  a: node('a', 'root', 300, 0),
  a1: node('a1', 'a', 600, 0),
  a2: node('a2', 'a', 600, 80),
  b: node('b', 'root', 300, 160),
  note,
}

/** One call of every action the board engine takes, each one that changes the board above. */
const CALLS = {
  create_map: { label: 'Trip', labels: ['Fly', 'Stay'], direction: 'flow' },
  create_nodes: { parentId: 'b', labels: ['One', 'Two'] },
  expand_node: { nodeId: 'a', labels: ['Three'], ghost: true },
  restructure: { group: { nodeIds: ['a1', 'a2'], parentId: 'b', label: 'Both' } },
  rename_node: { nodeId: 'a', label: 'A much longer label that has to wrap over more than one line' },
  annotate: { nodeId: 'a', note: 'Ask Anna' },
  summarize_subtree: { nodeId: 'a', gist: 'All of A', collapse: true },
  propose_delete: { nodeId: 'a' },
  confirm_delete: { nodeId: 'a' },
  set_direction: { mapId: 'map', direction: 'down' },
  link: { links: [{ fromId: 'a1', toId: 'b', label: 'then' }] },
  move_map: { mapId: 'map', x: 1000, y: 500 },
  set_spacing: { mapId: 'map', gap: 200 },
}

const BUILD = {
  action: 'build_map', label: 'Launch', direction: 'flow', fill: '#B3EFBD',
  children: [{ label: 'Plan', children: [{ label: 'Budget', key: 'money', fill: '#FFE299' }, { label: 'Team' }] }, { label: 'Ship' }],
  links: [{ from: 'money', to: 'Ship', label: 'pays for' }],
}

/** Hold Em's copy to the board: the same items, in the same order, with the same values. */
function expectCopyIsTheBoard(state, where) {
  const board = boardForEm().shapes
  const copy = onWire(state.shapes)
  expect(Object.keys(copy), where).toEqual(Object.keys(board))
  if (JSON.stringify(copy) !== JSON.stringify(board)) expect(copy, where).toEqual(board)
}

/** The answer of `call` when time passes and the window says nothing. `early` is the answer a moment before the end. */
async function throughTheWait(call) {
  vi.useFakeTimers()
  let answer = null
  call().then((value) => { answer = value })
  await vi.advanceTimersByTimeAsync(2499)
  const early = answer
  await vi.advanceTimersByTimeAsync(1)
  return { early, answer }
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  forgetGroupMemory()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  __resetActionRegistryForTests()
})

describe("Em's copy of the board after a mind map call", () => {
  it('there is a call here for every action', () => {
    expect(Object.keys(CALLS).sort()).toEqual([...MINDMAP_STEP_ACTIONS].sort())
  })

  it.each(Object.entries(CALLS))('%s: is the board, and the action is one undo step', async (action, args) => {
    const { ctx, state, sent } = mindMapOnBoard(FLOW)
    const before = onWire(store().shapes)

    const answer = await handler({ action, ...args }, ctx)

    expect(answer).toMatchObject({ action, confirmed: true })
    expect(onWire(store().shapes)).not.toEqual(before)
    expectCopyIsTheBoard(state, action)

    expect(sent).toHaveLength(1)
    expect(history.stack.map((entry) => entry.label)).toEqual([`Em: ${action}`])
    history.undo()
    expect(onWire(store().shapes)).toEqual(before)
  })

  it('build_map: is the board after the whole map, with one undo step per step', async () => {
    const { ctx, state, steps } = mindMapOnBoard(FLOW)
    const answer = await handler(BUILD, ctx)
    expect(answer).toMatchObject({ confirmed: true, nodeCount: 5, linkCount: 1, coloredCount: 2 })
    expectCopyIsTheBoard(state, 'build_map')
    expect(state.shapes[answer.ids.money].props.background ?? state.shapes[answer.ids.money].props.fill).toBeTruthy()
    expect(steps.map((step) => step.params.action || step.params.operation)).toEqual(['create_map', 'create_nodes', 'link', 'style', 'style'])
    expect(undoSteps()).toBe(steps.length)
  })

  it('move_map beside an item: is the board, and the map is where Em was told', async () => {
    const { ctx, state } = mindMapOnBoard(FLOW)
    const answer = await handler({ action: 'move_map', nodeId: 'a1', side: 'right', anchorId: 'note' }, ctx)
    expect(answer).toMatchObject({ confirmed: true, moved: 5 })
    expectCopyIsTheBoard(state, 'move_map')
    const nodes = Object.values(store().shapes).filter((shape) => shape.type === 'mindnode')
    expect(Math.min(...nodes.map((shape) => shape.x))).toBe(answer.placement.bounds.x)
    expect(Math.min(...nodes.map((shape) => shape.y))).toBe(answer.placement.bounds.y)
  })

  it('on 400 made-up boards, after every call of a chain: is the board, and each change is one exact undo step', async () => {
    const seen = {}
    for (let seed = 1; seed <= 400; seed += 1) {
      const t = choicesFor(seed)
      const { ctx, state } = mindMapOnBoard(madeUpMindMapShapes(t))
      for (let i = t.int(1, 4); i > 0; i -= 1) {
        const [action, params] = madeUpMindMapStepCall(t, store().shapes)
        const where = `board ${seed}: ${action} ${JSON.stringify(params)}`
        const before = onWire(store().shapes)
        const stepsBefore = undoSteps()
        const answer = await handler({ action, ...params }, ctx)
        const after = onWire(store().shapes)
        expectCopyIsTheBoard(state, where)

        const changed = JSON.stringify(before) !== JSON.stringify(after)
        if (!answer.confirmed) expect(changed, where).toBe(false)
        // A call may change the selection alone: that is an undo step too.
        if (changed) expect(undoSteps() - stepsBefore, where).toBe(1)
        else expect(undoSteps() - stepsBefore, where).toBeLessThanOrEqual(1)
        if (changed) {
          history.undo()
          expect(onWire(store().shapes), where).toEqual(before)
          history.redo()
          seen[action] = (seen[action] || 0) + 1
        }
      }
    }
    for (const action of MINDMAP_STEP_ACTIONS) expect(seen[action], action).toBeGreaterThan(5)
  }, 60_000)
})

describe('what Em is told', () => {
  it.each([
    ['rename_node', { nodeId: 'a', label: 'Short' }, { label: 'Short' }],
    ['annotate', { nodeId: 'a', note: 'x' }, {}],
    ['propose_delete', { nodeId: 'a' }, { ids: ['a', 'a1', 'a2'], requiresConfirmation: true }],
    ['confirm_delete', { nodeId: 'a' }, { deleted: ['a', 'a1', 'a2'] }],
    ['set_direction', { nodeId: 'a', direction: 'flow' }, { mapId: 'map', layout: 'flow' }],
    ['set_direction', { nodeId: 'a', direction: 'up' }, { mapId: 'map', direction: 'up' }],
    ['move_map', { mapId: 'map', dx: 5, dy: 6 }, {
      mapId: 'map', moved: 5, bounds: { x: 5, y: 6, w: 768, h: 204 },
      placement: { side: 'delta', bounds: { x: 5, y: 6, w: 768, h: 204 }, confident: true },
    }],
  ])('%s: the action\'s own answer, and nothing of the list it went as', async (action, args, own) => {
    const { ctx } = mindMapOnBoard(FLOW)
    const { ok: _ok, ...answer } = await handler({ action, ...args }, ctx)
    expect(answer).toEqual({ action, confirmed: true, ...own })
  })

  it('where a new map went, when the tool chose the place', async () => {
    const { ctx } = mindMapOnBoard({ note })
    const answer = await handler({ action: 'create_map', label: 'Trip', labels: ['Fly'], side: 'right', anchorId: 'note' }, ctx)
    expect(answer).toMatchObject({ confirmed: true, placement: { side: 'right', bounds: { x: expect.any(Number), y: expect.any(Number) } } })
    expect(answer.placement.bounds.x).toBeGreaterThan(note.x + note.w)
    expect(store().shapes[answer.rootId].x).toBeGreaterThanOrEqual(answer.placement.bounds.x)
  })

  it('a refusal, in the words of the action', async () => {
    const { ctx, state } = mindMapOnBoard({ ...FLOW, a: node('a', 'root', 300, 0, { pinned: true }) })
    expect(await handler({ action: 'restructure', moves: [{ nodeId: 'a', newParentId: 'b' }] }, ctx))
      .toEqual({ action: 'restructure', error: 'pinned nodes cannot be moved: a' })
    expect(await handler({ action: 'annotate', nodeId: 'gone', note: 'x' }, ctx)).toEqual({
      action: 'annotate',
      error: 'not a mind-node: gone — the id may be stale after a restructure. Call read_map and retarget before retrying.',
    })
    expectCopyIsTheBoard(state, 'refused')
    expect(undoSteps()).toBe(0)
  })

  it('a locked node, by name, when it is the whole answer and when the rest was done', async () => {
    const { ctx } = mindMapOnBoard({ ...FLOW, a: node('a', 'root', 300, 0, {}, { locked: true }) })
    const words = 'Left alone because locked: a mindnode "Node a". Nothing to fix or send again; the person can unlock it.'
    expect(await handler({ action: 'rename_node', nodeId: 'a', label: 'x' }, ctx))
      .toEqual({ action: 'rename_node', confirmed: false, locked: ['a mindnode "Node a"'], error: `Nothing was changed. ${words}` })
    expect(await handler({ action: 'move_map', mapId: 'map', dx: 5 }, ctx))
      .toMatchObject({ confirmed: true, moved: 4, locked: ['a mindnode "Node a"'], note: words })
  })

  it('an error of the whole window, as it says it', async () => {
    const answer = (result) => ({ clientBridge: { applyCanvasBatch: async () => result } })
    const failed = { confirmed: false, applied: 0, errors: ['Canvas editor is not ready'] }
    expect(await commitMindmapStep(answer(failed), 'annotate', {})).toEqual({ action: 'annotate', success: false, error: 'Canvas editor is not ready' })
    // A line with an error of its own and no answer of the action.
    const line = { confirmed: false, applied: 0, errors: ['No'], operationResults: [{ success: false, error: 'No' }] }
    expect(await commitMindmapStep(answer(line), 'annotate', {})).toEqual({ action: 'annotate', success: false, error: 'No' })
    expect(await commitMindmapStep(answer(undefined), 'annotate', {})).toEqual({ action: 'annotate', success: false, _synthetic: true })
  })

  it('that mind maps are not there, without a board to send to', async () => {
    expect(await handler({ action: 'annotate', nodeId: 'a', note: 'x' }, { clientBridge: {} })).toEqual({ error: 'Mind-map actions are not available in this context.' })
  })
})

describe('when the window does not answer', () => {
  const deaf = { hears: () => false }

  it('says after 2.5 s that the change is not confirmed, and her copy stays as it was', async () => {
    const { ctx, state } = mindMapOnBoard(FLOW, deaf)
    const before = onWire(state)
    const { early, answer } = await throughTheWait(() => handler({ action: 'rename_node', nodeId: 'a', label: 'x' }, ctx))
    expect(early).toBe(null)
    expect(answer).toEqual({
      action: 'rename_node', confirmed: false,
      note: 'The canvas did not confirm this mind-map change in time. Do not claim it is done — ask the user to check the board or retry.',
    })
    expect(onWire(state)).toEqual(before)
  })

  it('says it for move_map in its own words', async () => {
    const { ctx } = mindMapOnBoard(FLOW, deaf)
    const { early, answer } = await throughTheWait(() => handler({ action: 'move_map', mapId: 'map', dx: 5 }, ctx))
    expect(early).toBe(null)
    expect(answer).toEqual({
      action: 'move_map', confirmed: false,
      note: 'The canvas did not confirm moving this mind-map in time. Do not claim it moved — ask the user to check the board or retry.',
    })
  })

  it('waits as long behind the approval guard, which every turn of hers runs with', async () => {
    const { ctx } = mindMapOnBoard(FLOW, deaf)
    const guarded = { ...ctx }
    const run = withBulkApproval((call) => handler(call.arguments, guarded), { toolCtx: guarded, sseWriter: { write() {} } })
    guarded.clientBridge = run.guardBridge(ctx.clientBridge)
    const { early, answer } = await throughTheWait(() => run({ name: 'mind_map', arguments: { action: 'annotate', nodeId: 'a', note: 'x' } }))
    expect(early).toBe(null)
    expect(answer.note).toMatch(/did not confirm this mind-map change in time/)
  })

  it('the time to wait is not sent to the window, and another list keeps its own', async () => {
    const asked = []
    const { ctx } = mindMapOnBoard(FLOW)
    const editor = createCanvasAdapter(null)
    const { createClientBridge } = await import('../src/runtime/client-bridge.js')
    const { resolvePendingAction } = await import('../src/runtime/action-registry.js')
    const bridge = createClientBridge({
      write({ actionId, actionType, params }) {
        asked.push(params.batch)
        if (asked.length === 1) executeLocalAction(editor, actionType, params).then((result) => resolvePendingAction(actionId, result))
      },
    }, ctx.getStoreState)
    await handler({ action: 'annotate', nodeId: 'a', note: 'x' }, { ...ctx, clientBridge: bridge })
    expect(asked[0]).toEqual({ goal: 'Em: annotate', operations: [{ id: 'mindmap', actionType: 'mindmap', params: { action: 'annotate', nodeId: 'a', note: 'x' } }] })

    vi.useFakeTimers()
    let answer = null
    bridge.applyCanvasBatch({ operations: [{ id: 'other', actionType: 'manipulate', params: { operation: 'move', targets: ['note'], params: { dx: 1, dy: 0 } } }] })
      .then((value) => { answer = value })
    await vi.advanceTimersByTimeAsync(9_999)
    expect(answer).toBe(null)
    await vi.advanceTimersByTimeAsync(1)
    expect(answer.errors).toEqual(['Canvas batch timed out before client confirmation.'])
  })
})

describe('the note on what her last reply moved', () => {
  const noteAfter = async (...calls) => {
    const { ctx, state } = mindMapOnBoard(FLOW)
    const start = buildBoardIndex(state)
    for (const args of calls) expect(await handler(args, ctx)).toMatchObject({ confirmed: true })
    return describeLastMoves(movesThisTurn(start, state))
  }

  it('lists every node of a map she moved by its id, from where to where', async () => {
    expect(await noteAfter({ action: 'move_map', mapId: 'map', dx: 1000, dy: 10 })).toEqual([
      LAST_MOVES_HEADER,
      '- "Node root" (root): from pos(0,0) 168×44 to pos(1000,10) 168×44',
      '- "Node a" (a): from pos(300,0) 168×44 to pos(1300,10) 168×44',
      '- "Node a1" (a1): from pos(600,0) 168×44 to pos(1600,10) 168×44',
      '- "Node a2" (a2): from pos(600,80) 168×44 to pos(1600,90) 168×44',
      '- "Node b" (b): from pos(300,160) 168×44 to pos(1300,170) 168×44',
    ])
  })

  it('does not list what a tidy moved and nobody named', async () => {
    expect(await noteAfter({ action: 'set_spacing', mapId: 'map', gap: 200 })).toEqual([])
  })
})

describe('what the person sees', () => {
  it('a new map on an empty board goes to the middle of the view', async () => {
    const editor = { ...createCanvasAdapter(null), getViewportPageBounds: () => ({ x: 1000, y: 2000, w: 800, h: 600 }) }
    const rootOf = async (params) => {
      mindMapOnBoard()
      const operations = [{ id: 'mindmap', actionType: 'mindmap', params: { action: 'create_map', label: 'Here', ...params } }]
      const answer = await executeLocalAction(editor, 'batch', { batch: { operations } })
      const { x, y } = store().shapes[answer.operationResults[0].mindmap.rootId]
      return { x, y }
    }
    const inView = await rootOf({})
    expect(inView).toEqual(await rootOf({ x: 1400, y: 2300 }))
    expect(inView).toEqual(await rootOf({ x: 1400 }))
    expect(inView).not.toEqual(await rootOf({ x: 0, y: 0 }))
    // Half a place is kept, and the other half is the view's.
    expect(await rootOf({ x: 300 })).toEqual(await rootOf({ x: 300, y: 2300 }))
    expect(await rootOf({ y: 300 })).toEqual(await rootOf({ x: 1400, y: 300 }))
  })

  it('only a new map gets a place from the view: a map moved to an x keeps its y', async () => {
    mindMapOnBoard(FLOW)
    const editor = { ...createCanvasAdapter(null), getViewportPageBounds: () => ({ x: 1000, y: 2000, w: 800, h: 600 }) }
    const operations = [{ id: 'mindmap', actionType: 'mindmap', params: { action: 'move_map', mapId: 'map', x: 70 } }]
    await executeLocalAction(editor, 'batch', { batch: { operations } })
    expect(store().shapes.a).toMatchObject({ x: 370, y: 0 })
  })

  const nodesLeft = () => Object.values(store().shapes).filter((shape) => shape.type === 'mindnode').map((shape) => shape.id).toSorted()

  /**
   * A turn of Em's with the approval guard on, as every turn of hers runs, on a
   * board where branch `a` holds 15 nodes. The person answers each Apply card
   * with `answer`. `cards` is every card shown.
   */
  function guardedTurn(answer, shapes = { ...FLOW, ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, node(`k${i}`, 'a', 900, i * 60)])) }, { answersAfterMs = 0 } = {}) {
    const { ctx, state, sent } = mindMapOnBoard(shapes)
    history.clear()
    const cards = []
    const guarded = { ...ctx }
    const sseWriter = {
      write(event) {
        if (event.type !== 'approval_request') return
        cards.push(event)
        setTimeout(() => resolveApproval(event.approvalId, answer), answersAfterMs)
      },
    }
    const run = withBulkApproval((call) => handler(call.arguments, guarded), { toolCtx: guarded, sseWriter, rule: 'bulk' })
    guarded.clientBridge = run.guardBridge(ctx.clientBridge)
    return { cards, state, sent, call: (args) => run({ name: 'mind_map', arguments: args }) }
  }

  it('an Apply card asks before Em takes a branch of 15 nodes away. Apply: the branch goes, her copy is the board, and one undo brings it back', async () => {
    const { cards, state, sent, call } = guardedTurn(true)
    const before = onWire(store().shapes)
    const answer = await call({ action: 'confirm_delete', nodeId: 'a' })
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ total: 15, counts: { create: 0, update: 0, move: 0, delete: 15 } })
    expect(cards[0].labels[0]).toBe('Node a')
    expect(answer).toMatchObject({ action: 'confirm_delete', confirmed: true })
    expect(answer.deleted).toHaveLength(15)
    expect(sent).toHaveLength(1)
    expect(nodesLeft()).toEqual(['b', 'root'])
    expectCopyIsTheBoard(state, 'confirm_delete, applied')
    expect(undoSteps()).toBe(1)
    history.undo()
    expect(onWire(store().shapes)).toEqual(before)
  })

  it('Cancel on that card: nothing is sent, the board and the undo list stay as they were, and Em is told the person said no', async () => {
    const { cards, state, sent, call } = guardedTurn(false)
    const before = onWire(store().shapes)
    const answer = await call({ action: 'confirm_delete', nodeId: 'a' })
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ counts: { delete: 15 } })
    // The words every tool of hers gives for a card the person cancelled.
    expect(answer).toEqual({
      confirmed: false, declined: true, outcome: 'declined', applied: 0, requested: 15,
      summary: "The user chose not to apply these changes. This call's 15 planned changes were not applied.",
    })
    expect(sent).toEqual([])
    expect(onWire(store().shapes)).toEqual(before)
    expect(undoSteps()).toBe(0)
    expectCopyIsTheBoard(state, 'confirm_delete, cancelled')
  })

  it('the 2.5 seconds Em waits for the board do not run while the card is open: Apply after a minute still lands', async () => {
    vi.useFakeTimers()
    const { cards, call } = guardedTurn(true, undefined, { answersAfterMs: 60_000 })
    let answer = null
    call({ action: 'confirm_delete', nodeId: 'a' }).then((value) => { answer = value })
    await vi.advanceTimersByTimeAsync(59_000)
    expect(cards).toHaveLength(1)
    expect(answer).toBe(null)
    expect(nodesLeft()).toHaveLength(17)
    await vi.advanceTimersByTimeAsync(2_000)
    vi.useRealTimers()
    expect(answer).toMatchObject({ action: 'confirm_delete', confirmed: true })
    expect(nodesLeft()).toEqual(['b', 'root'])
  })

  it('no card for a branch of two nodes, nor for marking a big branch for removal: only nodes that really go count', async () => {
    const { a2: _third, ...two } = FLOW
    const small = guardedTurn(true, two)
    expect(await small.call({ action: 'confirm_delete', nodeId: 'a' })).toMatchObject({ confirmed: true })
    expect(small.cards).toEqual([])
    expect(nodesLeft()).toEqual(['b', 'root'])

    const marked = guardedTurn(true)
    expect(await marked.call({ action: 'propose_delete', nodeId: 'a' })).toMatchObject({ confirmed: true })
    expect(marked.cards).toEqual([])
    expect(nodesLeft()).toHaveLength(17)
  })

  it('read_map right after a change reads the board', async () => {
    const { ctx } = mindMapOnBoard(FLOW)
    await handler({ action: 'summarize_subtree', nodeId: 'a', gist: 'All of A', collapse: true }, ctx)
    expect((await readHandler({ mapId: 'map' }, ctx)).outline).toContain('Node a (a) [collapsed]')
  })
})
