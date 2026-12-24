import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../canvas-engine/core/store.js'
import { createCanvasAdapter } from '../canvas-engine/adapters/canvasActionsAdapter.js'
import { BOARD_STATE_ACTION, collectCanvasContext, executeLocalAction } from '../services/museLocalClient.js'
import { resolvePendingAction } from './action-registry.js'
import { createClientBridge } from './client-bridge.js'
import { buildStoreState } from './store-state.js'
import { settleLayouts } from '../../test/contract/boardHarness.js'
import { EMPHASIS, EMPHASIS_TINT } from '../canvas-engine/layout/boardTokens.js'
import { executeToolCall } from '../../server/agent-v2/tools/index.js'
import { createEditResultTracker, editAnswerForModel, editResultLines } from '../../server/agent-v2/scene/editResult.js'
import { initVault } from '../commands/init.js'
import { saveModelKeys } from './keys.js'
import { startServer } from './serve.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'

// A6-586 for Em's own turn: each edit's answer carries the board after the
// change, the same `result` an outside agent gets over MCP
// (edit-result.test.js), so Em needs no look just to see where things landed.

/**
 * Em's turn over a real board store, the way muse.js runs it: one copy of the
 * board for the turn, the client bridge's SSE answered by the window's own
 * action runner. With `windowSettles`, the window lets its layout controller
 * run before it answers a settling read; without it, it answers before any
 * frame was drawn (a hidden tab) and the runtime solves.
 */
function emOnBoard({ windowSettles = true } = {}) {
  const editor = createCanvasAdapter(null)
  const reads = []
  const actions = []
  const sse = {
    write(event) {
      if (event?.type !== 'action_request') return
      actions.push(event.actionType)
      Promise.resolve().then(() => {
        if (event.actionType === BOARD_STATE_ACTION) {
          reads.push(event.params || {})
          if (event.params?.settle && windowSettles) settleLayouts()
        }
        return executeLocalAction(editor, event.actionType, event.params || {})
      })
        .then(result => resolvePendingAction(event.actionId, result))
        .catch(error => resolvePendingAction(event.actionId, { success: false, error: error.message }))
    },
  }
  const storeState = buildStoreState(collectCanvasContext(editor))
  const clientBridge = createClientBridge(sse, () => storeState, { actionTimeoutMs: 2000 })
  const editResults = createEditResultTracker({ readBoard: params => clientBridge.readBoard(params), startShapes: storeState.shapes })
  const ctx = {
    clientBridge,
    getStoreState: () => storeState,
    viewport: { x: 0, y: 0, w: 1440, h: 900 },
    camera: storeState.camera || null,
    surfaceId: 'em-board',
    userId: 'local',
    userEmail: 'local',
    sseWriter: sse,
    localRuntime: true,
  }
  const call = (name, args = {}) => {
    const toolCall = { name, arguments: args }
    editResults.saw(toolCall)
    return editResults.run(toolCall, () => executeToolCall(toolCall, ctx))
  }
  return { call, reads, actions, editResults, shapes: () => useCanvasStore.getState().shapes }
}

/** A "Day 1" column stack with a heading and two items, laid out. */
function dayBox() {
  const store = useCanvasStore.getState()
  store.addShape({ id: 'day1', type: 'frame', x: 100, y: 100, w: 260, h: 300, meta: { name: 'Day 1' }, props: { name: 'Day 1', layout: { mode: 'stack', gap: 12, padding: 16 } } })
  store.addShape({ id: 'head', type: 'note', parentId: 'day1', x: 116, y: 116, w: 228, h: 60, props: { content: 'Arrive' } })
  store.addShape({ id: 'museum', type: 'note', parentId: 'day1', x: 116, y: 188, w: 228, h: 60, props: { content: 'Museum' } })
  store.addShape({ id: 'hike', type: 'note', parentId: 'day1', x: 116, y: 260, w: 228, h: 60, props: { content: 'Hike' } })
  settleLayouts()
}

const geometry = s => ({ x: Math.round(s.x), y: Math.round(s.y), w: Math.round(s.w), h: Math.round(s.h) })

describe("Em's edit answers carry the board after the change (A6-586)", () => {
  beforeAll(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterAll(() => vi.restoreAllMocks())
  beforeEach(() => useCanvasStore.getState().reset())

  for (const windowSettles of [true, false]) {
    it(`a create into a layout box returns the box's new order and the item's final place (${windowSettles ? 'window laid out' : 'runtime solved'})`, async () => {
      dayBox()
      const em = emOnBoard({ windowSettles })
      const created = await em.call('change_board', { changes: [{ op: 'create', type: 'note', text: 'Dinner by the fjord', into: 'Day 1' }] })
      expect(created.confirmed).toBe(true)
      const [newId] = created.createdIds
      // The turn started from the board the window sent, so the only read is the settling one after.
      expect(em.reads).toEqual([{ settle: true }])

      const { result } = created
      expect(result.layout).toBe(windowSettles ? 'settled' : 'solved')
      const item = result.items.find(i => i.id === newId)
      expect(item).toMatchObject({ type: 'note', text: 'Dinner by the fjord', parent: { id: 'day1', name: 'Day 1' } })
      // Only the new note is a change of its own; its neighbours moved because the layout re-solved.
      expect(result.items.map(i => i.id)).toEqual([newId])
      const [box] = result.boxes
      expect(box).toMatchObject({ id: 'day1', name: 'Day 1', type: 'frame', layout: 'stack' })
      expect(box.children[item.index].id).toBe(newId)

      // True positions and order: what the board holds once its layout has run, not what Em asked for.
      settleLayouts()
      const board = em.shapes()
      expect({ x: item.x, y: item.y, w: item.w, h: item.h }).toEqual(geometry(board[newId]))
      expect({ x: box.x, y: box.y, w: box.w, h: box.h }).toEqual(geometry(board.day1))
      const order = Object.values(board).filter(s => s.parentId === 'day1').sort((a, b) => a.y - b.y).map(s => s.id)
      expect(box.children.map(c => c.id)).toEqual(order)

      // What Em's model reads: the same facts as short lines, no JSON keys.
      const lines = editAnswerForModel('change_board', created).result
      expect(lines).toEqual([
        windowSettles ? 'layout settled' : expect.stringMatching(/^layout solved/),
        `item ${newId} note "Dinner by the fjord" in "Day 1" #${item.index} at ${item.x},${item.y} ${item.w}×${item.h}`,
        `box day1 frame stack "Day 1" at ${box.x},${box.y} ${box.w}×${box.h}: ${box.children.map(c => `${c.id} "${c.text}"`).join(' | ')}`,
      ])
    })
  }

  it('a move inside a box returns the box in its new order, from the board read after the last edit', async () => {
    dayBox()
    const em = emOnBoard()
    await em.call('change_board', { changes: [{ op: 'create', type: 'note', text: 'Dinner', into: 'Day 1' }] })
    // Reordering inside a layout box is a move to a place in its order: the layout owns x and y.
    const moved = await em.call('change_board', { changes: [{ op: 'move', ids: ['Arrive'], into: 'Day 1', index: 3 }] })
    expect(moved.confirmed).toBe(true)
    // Two edits in a row: the second starts from the first one's read-back, no extra read.
    expect(em.reads).toEqual([{ settle: true }, { settle: true }])
    const item = moved.result.items.find(i => i.id === 'head')
    expect(item).toMatchObject({ text: 'Arrive', parent: { id: 'day1' }, index: 3 })
    // The note added before is not reported again: it did not change in this call.
    expect(moved.result.items.map(i => i.id)).toEqual(['head'])
    expect(moved.result.boxes[0].children.map(c => c.text)).toEqual(['Museum', 'Hike', 'Dinner', 'Arrive'])
    settleLayouts()
    expect({ x: item.x, y: item.y, w: item.w, h: item.h }).toEqual(geometry(em.shapes().head))
  })

  it('fill "emphasis" on any shape lands as a call-out and is confirmed (A6-589, A6-593)', async () => {
    dayBox()
    useCanvasStore.getState().addShape({ id: 'btn', type: 'primitive', x: 600, y: 100, w: 160, h: 48, props: { geo: 'rectangle', fill: '#FFFFFF', label: 'Buy', labelColor: '#1A1917' } })
    const em = emOnBoard()
    const updated = await em.call('change_board', { changes: [{ op: 'update', id: 'btn', fill: 'emphasis' }] })
    expect(updated.error).toBeUndefined()
    expect(updated.confirmed).toBe(true)
    expect(em.shapes().btn.props.fill).toBe(EMPHASIS_TINT)
    expect(em.shapes().btn.props.stroke).toBe(EMPHASIS)
    // Ink still reads on the pale call-out, so the label is kept.
    expect(em.shapes().btn.props.labelColor || '#1A1917').toBe('#1A1917')
    const created = await em.call('change_board', { changes: [{ op: 'create', type: 'rectangle', x: 600, y: 300, fill: 'emphasis', label: 'Go' }] })
    expect(created.confirmed).toBe(true)
    expect(em.shapes()[created.createdIds[0]].props.fill).toBe(EMPHASIS_TINT)
    const sticky = await em.call('change_board', { changes: [{ op: 'update', id: 'Museum', color: 'emphasis' }] })
    expect(sticky.confirmed).toBe(true)
    expect(em.shapes().museum.props.color).toBe(EMPHASIS_TINT)
  })

  it('reads the board first when another call may have changed it since', async () => {
    dayBox()
    const em = emOnBoard()
    await em.call('observe_canvas', {})
    await em.call('change_board', { changes: [{ op: 'create', type: 'note', text: 'A', into: 'Day 1' }] })
    expect(em.reads).toEqual([{ settle: true }])
    // Not a read: the board may have changed, so the next edit looks first.
    await em.call('transform_content', { shapeId: 'museum', operation: 'bold' }).catch(() => null)
    const next = await em.call('change_board', { changes: [{ op: 'delete', ids: ['hike'] }] })
    expect(em.reads.slice(1)).toEqual([{}, { settle: true }])
    expect(next.result.deleted).toEqual(['hike'])
    expect(next.result.boxes[0].children.map(c => c.text)).toEqual(['Arrive', 'Museum', 'A'])
  })

  it('composeLayout returns the built tree: names, boxes in order, true places', async () => {
    const em = emOnBoard({ windowSettles: false })
    const day = (n, items) => ({ type: 'stack', gap: 's', children: [
      { type: 'text', role: 'heading', text: `Day ${n}` },
      ...items.map(text => ({ type: 'text', role: 'body', text })),
    ] })
    const built = await em.call('execute_canvas_program', {
      goal: 'Trip', mode: 'commit',
      program: { version: 1, steps: [{ op: 'composeLayout', format: 'slide', layout: { type: 'row', gap: 'm', children: [day(1, ['Fly in']), day(2, ['Museum'])] } }] },
    })
    expect(built.error).toBeUndefined()
    const { result, names } = built
    expect(['settled', 'solved']).toContain(result.layout)
    const listed = new Map(result.items.map(i => [i.id, i]))
    for (const [name, id] of Object.entries(names)) expect(listed.get(id), name).toBeTruthy()
    expect(listed.get(names['Day 1'])).toMatchObject({ name: 'Day 1', type: 'frame', layout: 'stack' })
    expect(result.boxes.find(b => b.id === names['Day 1']).children.map(c => c.text)).toEqual(['Day 1', 'Fly in'])
    const page = result.boxes.find(b => !listed.get(b.id)?.parent)
    expect(page.children.map(c => c.name)).toEqual(['Day 1', 'Day 2'])

    settleLayouts()
    const board = em.shapes()
    for (const item of result.items.filter(i => i.type === 'frame')) {
      expect({ x: item.x, y: item.y, w: item.w, h: item.h }, item.name).toEqual(geometry(board[item.id]))
    }
    const lines = editAnswerForModel('execute_canvas_program', built).result
    expect(lines.find(l => l.startsWith(`box ${names['Day 1']} `))).toMatch(/"Day 1" at .*: \S+ "Day 1" \| \S+ "Fly in"$/)
  })

  it('a layout recipe returns the built board in result too: every named part, the set in order', async () => {
    const em = emOnBoard({ windowSettles: false })
    const built = await em.call('execute_canvas_program', {
      goal: 'Trip', mode: 'commit',
      program: { version: 1, steps: [{ op: 'composeRecipe', recipe: 'timeline', inputs: {
        title: 'Weekend', steps: [{ label: 'Day 1', items: [{ text: 'Fly in', tag: 'travel' }, 'Museum'] }, { label: 'Day 2', items: ['Hike'] }],
      } }] },
    })
    expect(built.error).toBeUndefined()
    const { result, names } = built
    const listed = new Map(result.items.map(i => [i.id, i]))
    for (const [name, id] of Object.entries(names)) expect(listed.get(id), name).toBeTruthy()
    expect(listed.get(names['Day 1'])).toMatchObject({ name: 'Day 1', type: 'frame', layout: 'stack' })
    expect(listed.get(names['Weekend steps'])).toMatchObject({ layout: 'multiples' })
    expect(result.boxes.find(b => b.id === names['Weekend steps']).children.map(c => c.name)).toEqual(['Day 1', 'Day 2'])
    expect(result.boxes.find(b => b.id === names['Day 1']).children.map(c => c.text || c.name)).toEqual(['Day 1', 'Travel: Fly in', 'Museum'])
  })

  it('adds no result to a refused edit, and reads nothing after it', async () => {
    dayBox()
    const em = emOnBoard()
    const refused = await em.call('change_board', { changes: [{ op: 'create', type: 'note', text: 'x', into: 'Nowhere' }] })
    expect(refused.error || refused.status).toBeTruthy()
    expect(refused.result).toBeUndefined()
    expect(em.reads).toEqual([])
  })

  it('reads get no result and no read-back', async () => {
    dayBox()
    const em = emOnBoard()
    const seen = await em.call('observe_canvas', { within: 'Day 1' })
    expect(seen.result).toBeUndefined()
    expect(em.reads).toEqual([])
  })

  it('an edit answers as before when the window does not answer the read-back, and the turn stops asking', async () => {
    const reads = []
    const tracker = createEditResultTracker({ readBoard: async (params) => { reads.push(params); return null }, startShapes: {} })
    const answer = { id: 'n1', confirmed: true }
    expect(await tracker.run({ name: 'change_board' }, async () => answer)).toBe(answer)
    expect(await tracker.run({ name: 'change_board' }, async () => answer)).toBe(answer)
    expect(reads).toEqual([{ settle: true }])
  })

  it('a declined or stopped edit gets no result and no read-back', async () => {
    const reads = []
    const tracker = createEditResultTracker({ readBoard: async (params) => { reads.push(params); return {} }, startShapes: {} })
    for (const answer of [{ declined: true, applied: 0 }, { stopped: true, error: 'Stopped by the person.' }]) {
      expect(await tracker.run({ name: 'change_board' }, async () => answer)).toBe(answer)
    }
    // The second edit read the board first: the declined one may have changed nothing, but it is not known.
    expect(reads).toEqual([{}])
  })
})

describe('group-12 on a real board: frames carry their notes, and the edit answer names what it broke', () => {
  afterAll(() => vi.restoreAllMocks())
  beforeEach(() => {
    useCanvasStore.getState().reset()
    const store = useCanvasStore.getState()
    for (const [i, id] of ['Animals', 'Fruit', 'Tools'].entries()) {
      store.addShape({ id, type: 'frame', x: i * 620, y: 0, w: 600, h: 300, props: { label: id } })
      store.addShape({ id: `${id}-1`, type: 'note', x: i * 620 + 24, y: 60, w: 200, h: 200, parentId: id, props: { content: `${id} one`, variant: 'sticky' } })
      store.addShape({ id: `${id}-2`, type: 'note', x: i * 620 + 240, y: 60, w: 200, h: 200, parentId: id, props: { content: `${id} two`, variant: 'sticky' } })
    }
  })

  it('arranging the frames into a column moves their notes too, and the answer has no problems', async () => {
    const em = emOnBoard()
    const answer = await em.call('change_board', { goal: 'stack the topics', changes: [{ op: 'arrange', ids: ['Animals', 'Fruit', 'Tools'], layout: 'column', gap: 40 }] })
    expect(answer.error).toBeUndefined()
    const board = em.shapes()
    for (const id of ['Animals', 'Fruit', 'Tools']) {
      expect(board[`${id}-1`].x - board[id].x).toBe(24)
      expect(board[`${id}-1`].y - board[id].y).toBe(60)
    }
    expect(answer.result.problems).toBeUndefined()
    expect(editAnswerForModel('change_board', answer).result.join('\n')).not.toMatch(/problem/)
  })

  it('a frame moved onto another comes back in the same answer, by id and name', async () => {
    const em = emOnBoard()
    const answer = await em.call('change_board', { goal: 'move fruit', changes: [{ op: 'move', ids: ['Fruit'], x: 300, y: 0 }] })
    expect(answer.result.problems).toEqual([expect.objectContaining({ rule: 'overlap', ids: ['Animals', 'Fruit'] })])
    const lines = editAnswerForModel('change_board', answer).result
    expect(lines).toContain('problem Animals frame "Animals" and Fruit frame "Fruit" cover each other')
    expect(lines.at(-1)).toBe('fix these in your next change, or say why they are as meant')
  })

  it('a note left outside its frame is named, and a problem already on the board is not', async () => {
    const store = useCanvasStore.getState()
    // The person's own overlap, there before Em's turn.
    store.addShape({ id: 'mine', type: 'note', x: 1900, y: 40, w: 200, h: 200, props: { content: 'Mine' } })
    store.addShape({ id: 'theirs', type: 'note', x: 1950, y: 60, w: 200, h: 200, props: { content: 'Theirs' } })
    const em = emOnBoard()
    const answer = await em.call('change_board', { goal: 'nudge a fruit', changes: [{ op: 'update', id: 'Fruit-2', x: 1100, y: 60 }] })
    expect(answer.result.problems).toEqual([expect.objectContaining({ rule: 'outside', ids: ['Fruit-2', 'Fruit'] })])
    expect(editAnswerForModel('change_board', answer).result).toContain('problem Fruit-2 note "Fruit two" sticks out of Fruit frame "Fruit", so the frame hides part of it')
  })
})

describe('editResultLines', () => {
  it('names caps and deletions in a line each', () => {
    const lines = editResultLines({
      layout: 'settled',
      items: [{ id: 'a', type: 'note', text: 'A', x: 1, y: 2, w: 3, h: 4 }],
      moreItems: '+3 more',
      boxes: [{ id: 'b', type: 'frame', layout: 'row', x: 0, y: 0, w: 10, h: 10, children: [{ id: 'a', type: 'note', text: 'A' }], moreChildren: '+9 more' }],
      deleted: ['x', 'y'],
      moreDeleted: '+1 more',
    })
    expect(lines).toEqual([
      'layout settled',
      'item a note "A" at 1,2 3×4',
      'items +3 more',
      'box b frame row at 0,0 10×10: a "A" | +9 more',
      'deleted x, y +1 more',
    ])
  })

  it('leaves answers of other tools alone', () => {
    const answer = { result: { items: [] } }
    expect(editAnswerForModel('web_search', answer)).toBe(answer)
  })
})

async function streamSse(port, body, onEvent) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let end
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 2)
      if (!line.startsWith('data: ') || line === 'data: [DONE]') continue
      onEvent?.(JSON.parse(line.slice(6)))
    }
  }
}

describe("Em's runtime turn shows the edit's result to the model (A6-586)", () => {
  const clean = []
  beforeEach(() => useCanvasStore.getState().reset())
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  it('create into a box: the tool message carries the box in order and the final place', async () => {
    dayBox()
    const editor = createCanvasAdapter(null)
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const calls = []
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      emActionTimeoutMs: 2000,
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages }) => {
        calls.push(messages.map((m) => ({ ...m })))
        if (calls.length === 1) {
          return { content: '', toolCalls: [{ id: 'c1', name: 'change_board', arguments: { changes: [{ op: 'create', type: 'note', text: 'Dinner by the fjord', into: 'day1' }] } }] }
        }
        return { content: 'Added.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const actionTypes = []
    const pending = []
    await streamSse(started.port, {
      userMessage: 'add dinner to day 1', surfaceId: 'home',
      // The skills control: the default (empowered) also asks this window for a picture of each
      // edit, which needs a browser. This test is about the edit's written answer.
      emProfile: 'skills',
      canvasContext: collectCanvasContext(editor),
    }, (event) => {
      if (event.type !== 'action_request') return
      actionTypes.push(event.actionType)
      // The window: run the action on its board, let layouts settle before a settling read.
      pending.push((async () => {
        if (event.actionType === BOARD_STATE_ACTION) settleLayouts()
        const result = await executeLocalAction(editor, event.actionType, event.params || {})
        await fetch(`http://127.0.0.1:${started.port}/api/muse/action-result`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actionId: event.actionId, result }),
        })
      })())
    })
    await Promise.all(pending)
    expect(actionTypes.at(-1)).toBe(BOARD_STATE_ACTION)
    const last = calls.at(-1)
    const toolMessage = JSON.parse(last.find((m) => m.role === 'tool').content)
    expect(toolMessage).toMatchObject({ ok: true, landed: true, confirmed: true })
    settleLayouts()
    const board = useCanvasStore.getState().shapes
    const id = toolMessage.createdIds[0]
    const g = geometry(board[id])
    const box = geometry(board.day1)
    expect(toolMessage.result).toEqual([
      'layout settled',
      `item ${id} note "Dinner by the fjord" in "Day 1" #3 at ${g.x},${g.y} ${g.w}×${g.h}`,
      `box day1 frame stack "Day 1" at ${box.x},${box.y} ${box.w}×${box.h}: head "Arrive" | museum "Museum" | hike "Hike" | ${id} "Dinner by the fjord"`,
    ])
  }, 20000)
})
