/**
 * The view at the end of Em's turn follows her mind map work.
 *
 * When a turn ends, the window brings Em's work into sight if it is out of
 * sight (src/services/emTurnHandoff.js). It knows her work by the ids each
 * action's answer lists. A mind map action now comes through as a one-step
 * list, and the list's answer lists what the action made, changed and moved.
 * These tests hold that the view is given those items: on the real board,
 * through the window's real door, with only the framing itself replaced by a
 * recorder.
 *
 * A map that Em only re-spaced or turned is the one case where the answer
 * lists no node: that step names the map. The view takes the whole map as her
 * work then, and finds its nodes on the board.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { startTurnHandoff } from '../src/services/emTurnHandoff.js'
import { executeEmCanvasAction } from '../src/services/museCanvasActionExecutor.js'

const store = () => useCanvasStore.getState()

/** A turn of Em's on the real board: every action is noted for the view as the window notes it. */
function turn() {
  const editor = createCanvasAdapter(null)
  const framed = []
  const handoff = startTurnHandoff(editor, { frame: (_editor, ids) => { framed.push([...ids].sort()); return { framed: true, reason: 'framed' } } })
  const act = async (actionType, params) => {
    const result = await executeEmCanvasAction(editor, actionType, params)
    handoff.note(actionType, params, result)
    return result
  }
  return {
    /** One mind map action, as Em's tool sends it. Answers the step's line. */
    async mindmap(action, params) {
      const result = await act('batch', { goal: `Em: ${action}`, operations: [{ id: 'mindmap', actionType: 'mindmap', params: { ...params, action } }] })
      return result.operationResults[0]
    },
    /** A list of several steps, wrapped as the runtime's bridge sends it. Answers the whole list's answer. */
    list: (operations) => act('batch', { batch: { goal: 'Em: a list', operations }, withItems: true }),
    /** Something else Em did in the turn, with the answer it gave: noted for the view as it is. */
    did: (actionType, params, result) => handoff.note(actionType, params, result),
    /** Ends the turn. Answers what the view did and the items it was given. */
    end: () => ({ ...handoff.finish(), given: framed.at(-1) ?? null }),
  }
}

/** A map with three branches, made before the turn that is looked at. */
async function aMap() {
  const made = (await turn().mindmap('create_map', { label: 'Plan', labels: ['Budget', 'People', 'Dates'], x: 100, y: 100 })).mindmap
  return { ...made, all: [made.rootId, ...made.ids].sort() }
}

beforeEach(() => {
  store().reset()
  history.clear()
})

describe('the view at the end of a turn, after a mind map action of Em\'s', () => {
  it('is given a new map: its root and every branch', async () => {
    const em = turn()
    const { mindmap: made, success } = await em.mindmap('create_map', { label: 'Plan', labels: ['Budget', 'People'], x: 100, y: 100 })
    expect(success).toBe(true)
    expect(em.end()).toEqual({ moved: true, reason: 'framed', given: [made.rootId, ...made.ids].sort() })
  })

  it('is given the nodes she added to a map', async () => {
    const map = await aMap()
    const em = turn()
    const added = (await em.mindmap('create_nodes', { parentId: map.ids[0], labels: ['Rent', 'Pay'] })).mindmap
    const { moved, given } = em.end()
    expect(moved).toBe(true)
    expect(given).toEqual(expect.arrayContaining(added.ids))
  })

  it('is given a node she renamed', async () => {
    const map = await aMap()
    const em = turn()
    expect((await em.mindmap('rename_node', { nodeId: map.ids[1], label: 'Team' })).success).toBe(true)
    const { moved, given } = em.end()
    expect(moved).toBe(true)
    expect(given).toContain(map.ids[1])
  })

  it('is given every node of a map she moved', async () => {
    const map = await aMap()
    const em = turn()
    expect((await em.mindmap('move_map', { mapId: map.mapId, dx: 4000, dy: 0 })).success).toBe(true)
    const { moved, given } = em.end()
    expect(moved).toBe(true)
    expect(given).toEqual(expect.arrayContaining(map.all))
  })

  it.each([
    ['gave more room, named by its id', 'set_spacing', (map) => ({ mapId: map.mapId, gap: 300 })],
    ['gave more room, named by one of its nodes', 'set_spacing', (map) => ({ nodeId: map.ids[0], gap: 300 })],
    ['turned to grow downward', 'set_direction', (map) => ({ mapId: map.mapId, direction: 'down' })],
    ['turned into a Flow', 'set_direction', (map) => ({ nodeId: map.rootId, direction: 'flow' })],
  ])('is given every node of a map she %s', async (_what, action, params) => {
    const map = await aMap()
    const em = turn()
    const line = await em.mindmap(action, params(map))
    expect(line.success).toBe(true)
    // The answer lists at most the one node the step named: what Em is told of her own moves has not changed.
    expect(line.updatedIds).toEqual(Object.values(params(map)).filter((id) => map.all.includes(id)))
    const { moved, given } = em.end()
    expect(moved).toBe(true)
    expect(given).toEqual(expect.arrayContaining(map.all))
  })

  it('is given only the map she re-spaced, also when the same list did something else first', async () => {
    const map = await aMap()
    const other = (await turn().mindmap('create_map', { label: 'Other', labels: ['Far'], x: 9000, y: 9000 })).mindmap
    const em = turn()
    const result = await em.list([
      { id: 'name', actionType: 'mindmap', params: { action: 'rename_node', nodeId: other.ids[0], label: 'Near' } },
      { id: 'room', actionType: 'mindmap', params: { action: 'set_spacing', mapId: map.mapId, gap: 300 } },
    ])
    expect(result.operationResults.map((line) => line.success)).toEqual([true, true])
    expect(em.end().given).toEqual([other.ids[0], ...map.all].sort())
  })

  it('is given the nodes that are shown, not the ones a collapsed branch hides', async () => {
    const map = await aMap()
    const setup = turn()
    const under = (await setup.mindmap('create_nodes', { parentId: map.ids[0], labels: ['Rent', 'Pay'] })).mindmap.ids
    const deep = (await setup.mindmap('create_nodes', { parentId: under[0], labels: ['Deposit'] })).mindmap.ids
    expect((await setup.mindmap('summarize_subtree', { nodeId: map.ids[0], gist: 'Costs', collapse: true })).success).toBe(true)
    const hidden = [...under, ...deep]
    const placeOf = (ids) => ids.map((id) => [store().shapes[id].x, store().shapes[id].y])
    const before = placeOf(hidden)
    for (const [action, params] of [['set_direction', { mapId: map.mapId, direction: 'down' }], ['set_spacing', { nodeId: map.rootId, gap: 300 }]]) {
      const em = turn()
      expect((await em.mindmap(action, params)).success).toBe(true)
      // The layout leaves a hidden node where it was, so it is no part of what the view should frame.
      expect(placeOf(hidden)).toEqual(before)
      expect(em.end()).toEqual({ moved: true, reason: 'framed', given: map.all })
    }
  })

  it('is given nothing when the new room is the room the map had', async () => {
    const map = await aMap()
    await turn().mindmap('set_spacing', { mapId: map.mapId, gap: 300 })
    const em = turn()
    expect(await em.mindmap('set_spacing', { mapId: map.mapId, gap: 300 })).toMatchObject({ success: true, mindmap: { moved: 0 } })
    expect(em.end()).toEqual({ moved: false, reason: 'no-new-work', given: null })
  })

  it('is given nothing when a lock stopped the turning of a Flow', async () => {
    const map = await aMap()
    await turn().mindmap('set_direction', { mapId: map.mapId, direction: 'flow' })
    const line = Object.values(store().shapes).find((shape) => shape.type === 'arrow')
    useCanvasStore.setState({ shapes: { ...store().shapes, [line.id]: { ...line, locked: true } } })
    const em = turn()
    expect((await em.mindmap('set_direction', { mapId: map.mapId, direction: 'down' })).success).toBe(false)
    expect(em.end()).toEqual({ moved: false, reason: 'no-new-work', given: null })
  })

  it('is moved to a map she re-spaced even after she set the view herself earlier in the turn', async () => {
    const map = await aMap()
    const em = turn()
    em.did('navigate', { operation: 'zoom' }, { success: true })
    expect((await em.mindmap('set_spacing', { mapId: map.mapId, gap: 300 })).success).toBe(true)
    expect(em.end()).toMatchObject({ moved: true, reason: 'framed' })
  })

  it('is given the link she drew', async () => {
    const map = await aMap()
    const em = turn()
    expect((await em.mindmap('link', { links: [{ fromId: map.ids[0], toId: map.ids[2], label: 'sets' }] })).success).toBe(true)
    const { moved, given } = em.end()
    expect(moved).toBe(true)
    const line = Object.values(store().shapes).find((shape) => shape.type === 'arrow' && shape.props?.label === 'sets')
    expect(given).toEqual([line.id])
  })

  it('is moved to her mind map work even after she set the view herself earlier in the turn', async () => {
    const map = await aMap()
    const em = turn()
    em.did('navigate', { operation: 'zoom' }, { success: true })
    expect((await em.mindmap('rename_node', { nodeId: map.ids[1], label: 'Team' })).success).toBe(true)
    expect(em.end()).toMatchObject({ moved: true, reason: 'framed' })
  })

  it('is left where she set it when the mind map work came before', async () => {
    const map = await aMap()
    const em = turn()
    expect((await em.mindmap('rename_node', { nodeId: map.ids[1], label: 'Team' })).success).toBe(true)
    em.did('navigate', { operation: 'zoom' }, { success: true })
    expect(em.end()).toEqual({ moved: false, reason: 'em-navigated', given: null })
  })

  it('is given nothing when the action failed', async () => {
    const map = await aMap()
    const em = turn()
    expect((await em.mindmap('rename_node', { nodeId: 'no-such-node', label: 'Team' })).success).toBe(false)
    expect(map.all.every((id) => store().shapes[id])).toBe(true)
    expect(em.end()).toEqual({ moved: false, reason: 'no-new-work', given: null })
  })

  it('is given nothing when a lock stopped the whole action', async () => {
    const map = await aMap()
    useCanvasStore.setState({ shapes: { ...store().shapes, [map.ids[1]]: { ...store().shapes[map.ids[1]], locked: true } } })
    const em = turn()
    expect((await em.mindmap('rename_node', { nodeId: map.ids[1], label: 'Team' })).success).toBe(false)
    expect(em.end()).toEqual({ moved: false, reason: 'no-new-work', given: null })
  })
})
