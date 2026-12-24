import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../canvas-engine/core/store.js'
import { history } from '../canvas-engine/core/history.js'
import { createCanvasAdapter } from '../canvas-engine/adapters/canvasActionsAdapter.js'
import { collectCanvasContext, executeLocalAction } from '../services/museLocalClient.js'
import { resolvePendingAction } from './action-registry.js'
import { BOARD_STATE_ACTION, MCP_ACTION_EVENT } from './mcp-boards.js'
import { createMcpTools, listMcpTools } from './mcp.js'
import { settleLayouts } from '../../test/contract/boardHarness.js'
import { buildEditResult, createEditResultTracker, editResultLines, EDIT_TOOLS, RESULT_LIMITS } from '../../server/agent-v2/scene/editResult.js'

// A6-586: an edit's receipt over MCP carries the board after the change, so
// the agent needs no second call to see where things landed.

/**
 * MCP tools over a real board store, the way a window runs them. With
 * `windowSettles`, the window lets its layout controller run before it
 * answers a settling read (boardLink.js); without it, the window answers
 * before any frame was drawn (a hidden tab) and the runtime solves.
 */
function mcpOnBoard({ windowSettles = true } = {}) {
  const editor = createCanvasAdapter(null)
  const target = { windowId: 'win-1', surfaceId: 'board-1' }
  const links = { list: () => [target], pick: () => target }
  const reads = []
  const events = {
    emit(event) {
      if (event?.type !== MCP_ACTION_EVENT) return
      Promise.resolve().then(() => {
        if (event.actionType === BOARD_STATE_ACTION) {
          reads.push(event.params || {})
          if (event.params?.settle && windowSettles) settleLayouts()
          return collectCanvasContext(editor)
        }
        return executeLocalAction(editor, event.actionType, event.params || {})
      })
        .then(result => resolvePendingAction(event.actionId, result))
        .catch(error => resolvePendingAction(event.actionId, { success: false, error: error.message }))
    },
  }
  const tools = createMcpTools({ links, events, actionTimeoutMs: 2000 })
  const call = async (name, args = {}) => {
    const answer = await tools.call(name, args)
    return { isError: answer.isError, ...JSON.parse(answer.content[0].text) }
  }
  return { call, reads, shapes: () => useCanvasStore.getState().shapes }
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

describe('edit receipts carry the board after the change (A6-586)', () => {
  beforeAll(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterAll(() => vi.restoreAllMocks())
  beforeEach(() => useCanvasStore.getState().reset())

  for (const windowSettles of [true, false]) {
    it(`a create into a layout box returns the box's new order and the item's final place (${windowSettles ? 'window laid out' : 'runtime solved'})`, async () => {
      dayBox()
      const mcp = mcpOnBoard({ windowSettles })
      const step = await mcp.call('change_board', { changes: [{ op: 'create', type: 'note', text: 'Dinner by the fjord', into: 'Day 1' }] })
      expect(step.isError).toBe(false)
      expect(step.confirmed).toBe(true)
      expect(mcp.reads.at(-1)).toEqual({ settle: true })

      const { result } = step
      const created = { id: result.items.find(i => i.text === 'Dinner by the fjord').id }
      expect(result.layout).toBe(windowSettles ? 'settled' : 'solved')
      const item = result.items.find(i => i.id === created.id)
      expect(item).toMatchObject({ type: 'note', text: 'Dinner by the fjord', parent: { id: 'day1', name: 'Day 1' } })
      // Only the new note is a change of its own; its neighbours moved because the layout re-solved.
      expect(result.items.map(i => i.id)).toEqual([created.id])

      const [box] = result.boxes
      expect(box).toMatchObject({ id: 'day1', name: 'Day 1', type: 'frame', layout: 'stack' })
      expect(box.children.map(c => c.id)).toContain(created.id)
      expect(box.children[item.index].id).toBe(created.id)

      // True positions: what the board holds once its layout has run.
      settleLayouts()
      const board = mcp.shapes()
      expect({ x: item.x, y: item.y, w: item.w, h: item.h }).toEqual(geometry(board[created.id]))
      expect({ x: box.x, y: box.y, w: box.w, h: box.h }).toEqual(geometry(board.day1))
      const order = Object.values(board).filter(s => s.parentId === 'day1').sort((a, b) => a.y - b.y).map(s => s.id)
      expect(box.children.map(c => c.id)).toEqual(order)
      // With no spot named, it goes at the end of the box, not above its heading (A6-593).
      expect(order).toEqual(['head', 'museum', 'hike', created.id])
      expect(item.index).toBe(3)
    })
  }

  it('a move returns the box in its new order', async () => {
    dayBox()
    const mcp = mcpOnBoard()
    const moved = await mcp.call('change_board', { changes: [{ op: 'move', ids: ['Arrive'], into: 'Day 1', index: 2 }] })
    expect(moved.isError).toBe(false)
    expect(moved.confirmed).toBe(true)
    const item = moved.result.items.find(i => i.id === 'head')
    expect(item).toMatchObject({ text: 'Arrive', parent: { id: 'day1' }, index: 2 })
    expect(moved.result.boxes[0].children.map(c => c.text)).toEqual(['Museum', 'Hike', 'Arrive'])
    settleLayouts()
    expect({ x: item.x, y: item.y, w: item.w, h: item.h }).toEqual(geometry(mcp.shapes().head))
  })

  // Em's own turn reads the board the same way. A reorder inside one box changes only places, and it
  // used to be answered "the board did not change" because nothing in the receipt named the item.
  it('Em hears the new order after she only reorders a box, not that nothing changed', async () => {
    dayBox()
    const mcp = mcpOnBoard()
    const tracker = createEditResultTracker({
      readBoard: async (params) => {
        if (params?.settle) settleLayouts()
        return structuredClone(mcp.shapes())
      },
    })
    const toolCall = { name: 'change_board', arguments: { changes: [{ op: 'move', ids: ['Arrive'], into: 'Day 1', index: 2 }] } }
    const answer = await tracker.run(toolCall, async () => {
      const { result: _fromMcp, isError: _isError, ...receipt } = await mcp.call('change_board', toolCall.arguments)
      return receipt
    })
    expect(answer.summary).toBe('1 moved. One undo step.')
    expect(answer.result.unchanged).toBeUndefined()
    expect(answer.result.items.map(i => i.id)).toEqual(['head'])
    expect(answer.result.boxes[0].children.map(c => c.text)).toEqual(['Museum', 'Hike', 'Arrive'])

    // Asked again, the item is already there: now the board truly did not change, and she hears that.
    const again = await tracker.run(toolCall, async () => {
      const { result: _fromMcp, isError: _isError, ...receipt } = await mcp.call('change_board', toolCall.arguments)
      return receipt
    })
    expect(again.summary).toMatch(/the board did not change/)
    expect(again.result).toMatchObject({ unchanged: true, items: [] })
  })

  it('several changes return each changed item', async () => {
    dayBox()
    const mcp = mcpOnBoard()
    const changed = await mcp.call('change_board', { changes: [
      { op: 'update', id: 'Museum', text: 'Art museum' },
      { op: 'move', ids: ['Hike'], into: 'Day 1', index: 0 },
    ] })
    expect(changed.confirmed).toBe(true)
    const byId = Object.fromEntries(changed.result.items.map(i => [i.id, i]))
    expect(byId.museum.text).toBe('Art museum')
    expect(byId.hike.index).toBe(0)
    expect(changed.result.boxes[0].children.map(c => c.text)).toEqual(['Hike', 'Arrive', 'Art museum'])
  })

  it('composeLayout returns the built tree: names, boxes in order, true places', async () => {
    const mcp = mcpOnBoard({ windowSettles: false })
    const day = (n, items) => ({ type: 'stack', gap: 's', children: [
      { type: 'text', role: 'heading', text: `Day ${n}` },
      ...items.map(text => ({ type: 'text', role: 'body', text })),
    ] })
    const built = await mcp.call('execute_canvas_program', {
      goal: 'Trip', mode: 'commit',
      program: { version: 1, steps: [{ op: 'composeLayout', format: 'slide', layout: { type: 'row', gap: 'm', children: [day(1, ['Fly in']), day(2, ['Museum'])] } }] },
    })
    expect(built.isError).toBe(false)
    const { result, names } = built
    // composeLayout writes solved boxes itself, so there may be nothing left to solve.
    expect(['settled', 'solved']).toContain(result.layout)
    const listed = new Map(result.items.map(i => [i.id, i]))
    for (const [name, id] of Object.entries(names)) {
      expect(listed.get(id), name).toBeTruthy()
    }
    expect(listed.get(names['Day 1'])).toMatchObject({ name: 'Day 1', type: 'frame', layout: 'stack' })
    const day1Box = result.boxes.find(b => b.id === names['Day 1'])
    expect(day1Box.children.map(c => c.text)).toEqual(['Day 1', 'Fly in'])
    const page = result.boxes.find(b => !listed.get(b.id)?.parent)
    expect(page.children.map(c => c.name)).toEqual(['Day 1', 'Day 2'])

    settleLayouts()
    const board = mcp.shapes()
    for (const item of result.items.filter(i => i.type === 'frame')) {
      expect({ x: item.x, y: item.y, w: item.w, h: item.h }, item.name).toEqual(geometry(board[item.id]))
    }
  })

  it('mind_map build_map returns each node with its map parent and place', async () => {
    const mcp = mcpOnBoard()
    const built = await mcp.call('mind_map', { action: 'build_map', label: 'Trip', x: 400, y: 300, children: [{ label: 'Flights' }, { label: 'Hotel', children: [{ label: 'Harbour inn' }] }] })
    expect(built.isError).toBe(false)
    expect(built.confirmed).toBe(true)
    const byText = Object.fromEntries(built.result.items.map(i => [i.text, i]))
    expect(Object.keys(byText).sort()).toEqual(['Flights', 'Harbour inn', 'Hotel', 'Trip'])
    expect(byText['Harbour inn'].parent.id).toBe(byText.Hotel.id)
    const board = mcp.shapes()
    for (const item of built.result.items) expect({ x: item.x, y: item.y, w: item.w, h: item.h }).toEqual(geometry(board[item.id]))
  })

  it('a delete lists what went and the box it left', async () => {
    dayBox()
    const mcp = mcpOnBoard()
    const gone = await mcp.call('change_board', { changes: [{ op: 'delete', ids: ['museum'] }] })
    expect(gone.isError).toBe(false)
    expect(gone.result.deleted).toEqual(['museum'])
    expect(gone.result.boxes[0].children.map(c => c.text)).toEqual(['Arrive', 'Hike'])
  })

  // Em trim proposal, step 1: an outside agent writes the way Em does, one call and one undo.
  it('change_board lands a whole step by name in one call and returns the box in its new order', async () => {
    dayBox()
    const mcp = mcpOnBoard()
    const step = await mcp.call('change_board', { goal: 'Plan day 1', changes: [
      { op: 'update', id: 'Museum', text: 'Art museum' },
      { op: 'move', ids: ['Hike'], into: 'Day 1', index: 0 },
      { op: 'create', type: 'note', text: 'Dinner by the fjord', into: 'Day 1' },
    ] })
    expect(step.isError).toBe(false)
    expect(step.confirmed).toBe(true)
    expect(step.applied).toBe(3)
    expect(step.summary).toMatch(/One undo step/)
    expect(step.result.boxes[0]).toMatchObject({ id: 'day1', name: 'Day 1' })
    expect(step.result.boxes[0].children.map(c => c.text)).toEqual(['Hike', 'Arrive', 'Art museum', 'Dinner by the fjord'])
    // One undo takes the whole step back.
    history.undo()
    settleLayouts()
    const board = mcp.shapes()
    const texts = Object.values(board).filter(s => s.parentId === 'day1').sort((a, b) => a.y - b.y).map(s => s.props.content)
    expect(texts).toEqual(['Arrive', 'Museum', 'Hike'])
  })

  // Em trim, step 3: a layout recipe is a change in the same list, so it shares the one undo.
  it('change_board composes a recipe board with the rest of the step, and one undo takes it all back', async () => {
    dayBox()
    const mcp = mcpOnBoard()
    const before = Object.keys(mcp.shapes()).sort()
    const step = await mcp.call('change_board', { goal: 'Plan the week', changes: [
      { op: 'compose', ref: 'week', recipe: 'timeline', inputs: { title: 'The week', steps: [{ label: 'Mon', items: ['Pack'] }, { label: 'Tue', items: ['Fly'] }] } },
      { op: 'connect', from: 'Day 1', to: 'week' },
    ] })
    expect(step.isError).toBe(false)
    expect(step.confirmed).toBe(true)
    expect(step.summary).toMatch(/1 layout built, 1 connected\. One undo step\./)
    expect(mcp.shapes()[step.names.Mon]).toMatchObject({ type: 'frame' })
    history.undo()
    settleLayouts()
    expect(Object.keys(mcp.shapes()).sort()).toEqual(before)
  })

  it('change_board with one wrong change lands nothing and names it', async () => {
    dayBox()
    const mcp = mcpOnBoard()
    const before = structuredClone(mcp.shapes())
    const step = await mcp.call('change_board', { changes: [
      { op: 'update', id: 'Museum', text: 'Art museum' },
      { op: 'update', id: 'not-on-the-board', text: 'x' },
    ] })
    expect(step.isError).toBe(true)
    expect(step.confirmed).toBe(false)
    expect(step.applied).toBe(0)
    expect(JSON.stringify(step)).toMatch(/2/)
    expect(mcp.shapes().museum.props).toEqual(before.museum.props)
  })

  it('adds no result to a refused edit, and keeps confirmed as the tool said', async () => {
    dayBox()
    const mcp = mcpOnBoard()
    const refused = await mcp.call('change_board', { changes: [{ op: 'create', type: 'note', text: 'x', into: 'Nowhere' }] })
    expect(refused.isError).toBe(true)
    expect(refused.result).toBeUndefined()
    expect(refused.confirmed).toBe(false)
  })

  it('reads need no settling read', async () => {
    dayBox()
    const mcp = mcpOnBoard()
    const seen = await mcp.call('observe_canvas', { within: 'Day 1' })
    expect(seen.result).toBeUndefined()
    expect(mcp.reads).toEqual([{}])
  })

  it('tells the agent in each edit tool that the receipt already shows the result', async () => {
    const tools = await listMcpTools()
    for (const tool of tools) {
      if (EDIT_TOOLS.includes(tool.name)) expect(tool.description, tool.name).toMatch(/receipt's "result" is the board after the change/)
      else expect(tool.description, tool.name).not.toMatch(/receipt's "result"/)
    }
  })
})

describe('buildEditResult caps', () => {
  it('lists at most 40 items, 40 children per box and 80 characters of text, and says how many more', () => {
    const before = { box: { id: 'box', type: 'frame', x: 0, y: 0, w: 300, h: 100, props: { layout: { mode: 'stack', gap: 0 } } } }
    const after = { ...before }
    const long = 'word '.repeat(40).trim()
    for (let i = 0; i < 60; i += 1) {
      after[`n${String(i).padStart(2, '0')}`] = { id: `n${String(i).padStart(2, '0')}`, type: 'note', parentId: 'box', x: 0, y: i * 10, w: 300, h: 10, props: { content: `${i} ${long}` } }
    }
    const result = buildEditResult({ before, after, receipt: {} })
    expect(result.items).toHaveLength(RESULT_LIMITS.items)
    expect(result.moreItems).toBe('+20 more')
    expect(result.items.every(i => i.text.length <= 80)).toBe(true)
    expect(result.items[0].text.endsWith('…')).toBe(true)
    expect(result.boxes[0].children).toHaveLength(RESULT_LIMITS.children)
    expect(result.boxes[0].moreChildren).toBe('+20 more')
    expect(result.boxes[0].children.every(c => c.text.length <= RESULT_LIMITS.childText)).toBe(true)
    expect(JSON.stringify(result).length).toBeLessThan(16_000)
  })

  it('caps boxes and deletions too', () => {
    const before = {}
    const after = {}
    for (let i = 0; i < 20; i += 1) {
      after[`f${i}`] = { id: `f${i}`, type: 'frame', x: i * 400, y: 0, w: 300, h: 100, props: { layout: { mode: 'stack' } } }
    }
    for (let i = 0; i < 50; i += 1) before[`gone${i}`] = { id: `gone${i}`, type: 'note', x: 0, y: 0, w: 10, h: 10, props: {} }
    const result = buildEditResult({ before, after, receipt: {} })
    expect(result.boxes).toHaveLength(RESULT_LIMITS.boxes)
    expect(result.moreBoxes).toBe('+8 more')
    expect(result.deleted).toHaveLength(RESULT_LIMITS.deleted)
    expect(result.moreDeleted).toBe('+10 more')
  })

  it('reports nothing when the board did not change, and only what is on the board', () => {
    const shapes = { a: { id: 'a', type: 'note', x: 0, y: 0, w: 10, h: 10, props: { content: 'A' } } }
    expect(buildEditResult({ before: shapes, after: shapes, receipt: { id: 'ghost' } })).toBeNull()
  })

  it('names what draws a computed item, so a Mermaid diagram reads as one', () => {
    const before = {}
    const after = { m: { id: 'm', type: 'computed', x: 320, y: 0, w: 539, h: 62, props: { renderer: 'mermaid', source: 'flowchart LR\n  A --> B' } } }
    const result = buildEditResult({ before, after, receipt: { id: 'm' } })
    expect(result.items[0]).toMatchObject({ id: 'm', type: 'computed', renderer: 'mermaid' })
    expect(editResultLines(result)[1]).toBe('item m computed mermaid at 320,0 539×62')
  })
})
