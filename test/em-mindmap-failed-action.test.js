/**
 * A mind map action of Em's that fails changes nothing.
 *
 * Some actions do their work in parts: a group makes its new node and then
 * moves the others under it, a list of links or moves goes one by one. When a
 * later part could not be done, the earlier parts used to stay on the board,
 * and with no undo step, because the step is only recorded when the whole
 * action comes through. Em was told the action failed, and the person could not
 * take the half of it back.
 *
 * Now the board is put back as it was before the action started. The actions
 * run here as the window runs them for Em's tool, on the real board store.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { forgetGroupMemory } from '../src/canvas-engine/core/boardRules.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { createMap, createNode, getChildren, mm, pin } from '../src/canvas-engine/mindmap/graph.js'
import { getMapLinks } from '../src/canvas-engine/mindmap/links.js'
import { choicesFor, madeUpMindMapCall, madeUpMindMapShapes } from './support/madeUpMindMaps.js'
import { mindmapStepOnBoard } from './support/mindmapStepOnBoard.js'

const BOARDS = 3000
const store = () => useCanvasStore.getState()
const shapes = () => store().shapes

/** One mind map action of Em's, as the window runs it for her tool: a one-step list. */
const emDoes = (action, params) => mindmapStepOnBoard(createCanvasAdapter(null), action, params)

beforeEach(() => {
  store().reset()
  history.clear()
  forgetGroupMemory()
})

/** Root with A (A1, A2) and B under it, and nothing on the undo list. */
function smallMap() {
  const { mapId, rootId } = createMap({ label: 'Root' })
  const a = createNode({ mapId, parentId: rootId, label: 'A' })
  const a1 = createNode({ mapId, parentId: a, label: 'A1' })
  const a2 = createNode({ mapId, parentId: a, label: 'A2' })
  const b = createNode({ mapId, parentId: rootId, label: 'B' })
  history.clear()
  return { mapId, rootId, a, a1, a2, b }
}

describe('an action that fails part way', () => {
  it('a group with one node that cannot move: no group node is left, and nothing moved', async () => {
    const { rootId, a1, a2 } = smallMap()
    pin(a2)
    history.clear()
    const before = shapes()

    const answer = await emDoes('restructure', { group: { nodeIds: [a1, a2], parentId: rootId, label: 'Both' } })

    expect(answer.error).toContain('pinned nodes cannot be moved')
    expect(shapes()).toBe(before)
    expect(history.canUndo()).toBe(false)
  })

  it('two links where the second is not allowed: the first is not left on the board', async () => {
    const { mapId, a, a1, b } = smallMap()
    const before = shapes()

    const answer = await emDoes('link', {
      links: [
        { fromId: a1, toId: b },
        { fromId: a, toId: a1 },
      ],
    })

    expect(answer.error).toContain('already a child')
    expect(getMapLinks(shapes(), mapId)).toHaveLength(0)
    expect(shapes()).toBe(before)
    expect(history.canUndo()).toBe(false)
  })

  it('two moves where the second names a pinned node: the first is not left done', async () => {
    const { a, a1, a2, b } = smallMap()
    pin(a2)
    history.clear()
    const before = shapes()

    const answer = await emDoes('restructure', {
      moves: [
        { nodeId: a1, newParentId: b },
        { nodeId: a2, newParentId: b },
      ],
    })

    expect(answer.error).toContain('pinned nodes cannot be moved')
    expect(mm(shapes()[a1]).parentId).toBe(a)
    expect(shapes()).toBe(before)
    expect(history.canUndo()).toBe(false)
  })

  it('the selection is as it was', async () => {
    const { rootId, a1, a2, b } = smallMap()
    pin(a2)
    history.clear()
    useCanvasStore.setState({ selectedIds: new Set([b]) })

    await emDoes('restructure', { group: { nodeIds: [a1, a2], parentId: rootId, label: 'Both' } })

    expect([...store().selectedIds]).toEqual([b])
  })

  it('a group that was open stays open', async () => {
    const { rootId, a1, a2 } = smallMap()
    pin(a2)
    const note = store().addShape({ type: 'note', x: 900, y: 900, w: 100, h: 100, props: { text: 'in the group' } })
    const other = store().addShape({ type: 'note', x: 1100, y: 900, w: 100, h: 100, props: { text: 'too' } })
    const group = store().addShape({ type: 'group', x: 900, y: 900, w: 300, h: 100, props: {} })
    store().updateShapes([{ id: note, parentId: group }, { id: other, parentId: group }])
    history.clear()
    useCanvasStore.setState({ activeGroupId: group, selectedIds: new Set([note]) })
    const before = shapes()

    const answer = await emDoes('restructure', { group: { nodeIds: [a1, a2], parentId: rootId, label: 'Both' } })

    expect(answer.error).toBeTruthy()
    expect(store().activeGroupId).toBe(group)
    expect([...store().selectedIds]).toEqual([note])
    expect(shapes()).toBe(before)
  })

  it('an earlier action that came through keeps its own undo step', async () => {
    const { rootId, a, a1, a2, b } = smallMap()
    await emDoes('restructure', { moves: [{ nodeId: b, newParentId: a }] })
    const afterFirst = shapes()
    pin(a2)

    const answer = await emDoes('restructure', { group: { nodeIds: [a1, a2], parentId: rootId, label: 'Both' } })
    expect(answer.error).toBeTruthy()

    history.undo()
    expect(mm(shapes()[b]).parentId).toBe(rootId)
    expect(afterFirst).not.toBe(shapes())
  })
})

describe('an action that comes through', () => {
  it('still changes the board and takes one undo', async () => {
    const { rootId, a, a1, a2 } = smallMap()
    const before = shapes()

    const answer = await emDoes('restructure', { group: { nodeIds: [a1, a2], parentId: rootId, label: 'Both' } })

    expect(answer.groupId).toBeTruthy()
    expect(getChildren(shapes(), answer.groupId).map((node) => node.id)).toEqual([a1, a2])
    history.undo()
    expect(shapes()).toEqual(before)
    expect(getChildren(shapes(), a).map((node) => node.id)).toEqual([a1, a2])
  })
})

describe(`on ${BOARDS} made-up boards`, () => {
  it('every action that answers with an error leaves the board and the undo list as they were', async () => {
    const failed = {}
    let cameThrough = 0
    for (let seed = 1; seed <= BOARDS; seed += 1) {
      const t = choicesFor(seed)
      const made = madeUpMindMapShapes(t)
      forgetGroupMemory()
      history.clear()
      useCanvasStore.setState({ shapes: made, currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null })

      const calls = t.int(1, 4)
      for (let i = 0; i < calls; i += 1) {
        const [action, params] = madeUpMindMapCall(t, made)
        const before = shapes()
        const selected = store().selectedIds
        const steps = history.pointer

        const answer = await emDoes(action, params)

        if (!answer.error) {
          cameThrough += 1
          continue
        }
        failed[action] = (failed[action] || 0) + 1
        const where = `board ${seed}, call ${i + 1}: ${action} ${JSON.stringify(params)} answered ${answer.error}`
        expect(shapes() === before, where).toBe(true)
        expect(store().selectedIds === selected, where).toBe(true)
        expect(history.pointer, where).toBe(steps)
      }
    }
    // The boards must reach the failures this test is about, and plenty of plain successes.
    expect(failed.restructure).toBeGreaterThan(100)
    expect(failed.link).toBeGreaterThan(50)
    expect(cameThrough).toBeGreaterThan(4000)
  }, 120000)
})
