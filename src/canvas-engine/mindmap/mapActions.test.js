/**
 * applyMindmapAction on a plain board: the way in the engine's mindmap step
 * uses. It answers with what the action answers, or with `{ error }` in the
 * action's own words, and never throws. The board it is given is not changed;
 * what the action wrote is on `at.board`, also when it failed part way (the
 * engine then keeps the board from before).
 */
import { describe, expect, it } from 'vitest'
import { applyMindmapAction, MINDMAP_ACTIONS, runMindmapAction } from './mapActions.js'
import { mapOnBoard } from './mapBoard.js'

const node = (id, parentId, more = {}) => ({
  id, type: 'mindnode', pageId: 'page-1', parentId: null, x: 0, y: 0, w: 168, h: 44, rotation: 0, locked: false, zIndex: 1,
  props: { content: id }, meta: { mindmap: { mapId: 'map', parentId, order: 1000 } }, ...more,
})
const boardOf = (...nodes) => ({ shapes: Object.fromEntries(nodes.map((each) => [each.id, each])), currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null })
const plain = (value) => JSON.parse(JSON.stringify(value))
const parentOf = (board, id) => board.shapes[id].meta.mindmap.parentId

/** A small map: root, with a and b under it. */
const smallMap = () => boardOf(node('root', null), node('a', 'root'), node('b', 'root', { meta: { mindmap: { mapId: 'map', parentId: 'root', order: 2000 } } }))

describe('applyMindmapAction on a plain board', () => {
  it('does the action and answers with what the action answers', () => {
    const board = smallMap()
    const given = plain(board.shapes)
    const at = mapOnBoard(board)
    expect(applyMindmapAction(at, 'rename_node', { nodeId: 'a', label: '  Budget  ' })).toEqual({ ok: true, label: 'Budget' })
    expect(at.board.shapes.a.props.content).toBe('Budget')
    // The board given is as it was: the change is on the holder's own board.
    expect(plain(board.shapes)).toEqual(given)
  })

  it('answers { error } for a name that is not an action, and writes nothing', () => {
    for (const name of ['no_such_action', 'constructor', 'toString', 'hasOwnProperty', '__proto__', '', undefined, null, 7]) {
      const board = smallMap()
      const at = mapOnBoard(board)
      expect(applyMindmapAction(at, name, { nodeId: 'a', label: 'x' })).toEqual({ error: `unknown mindmap action: ${name}` })
      expect(at.board).toBe(board)
    }
  })

  it('does not take a list for a name, even one that reads as an action', () => {
    const board = smallMap()
    const at = mapOnBoard(board)
    expect(applyMindmapAction(at, ['rename_node'], { nodeId: 'a', label: 'x' })).toEqual({ error: 'unknown mindmap action: rename_node' })
    expect(at.board).toBe(board)
  })

  it('knows every action by its own name', () => {
    expect(MINDMAP_ACTIONS).toHaveLength(14)
    for (const name of MINDMAP_ACTIONS) {
      // No arguments: each either answers or fails in its own words, never as an unknown action.
      expect(applyMindmapAction(mapOnBoard(smallMap()), name, {}).error ?? '').not.toContain('unknown mindmap action')
    }
  })

  it('answers { error } in the exact words of an action that fails, and does not throw', () => {
    const at = () => mapOnBoard(smallMap())
    expect(applyMindmapAction(at(), 'rename_node', { nodeId: 'gone', label: 'x' })).toEqual({ error: 'not a mind-node: gone' })
    expect(applyMindmapAction(at(), 'rename_node', { nodeId: 'a', label: '   ' })).toEqual({ error: 'rename_node: label is required' })
    expect(applyMindmapAction(at(), 'create_map', {})).toEqual({ error: 'create_map: label (root topic) is required' })
    // The same failure through the throwing way in, which the window wraps.
    expect(() => runMindmapAction(at(), 'rename_node', { nodeId: 'gone', label: 'x' })).toThrow('not a mind-node: gone')
    expect(() => runMindmapAction(at(), 'constructor', {})).toThrow('unknown mindmap action: constructor')
  })

  it('an action that fails part way answers { error }, with its first writes on the holder and none on the board given', () => {
    const board = smallMap()
    const given = plain(board.shapes)
    const at = mapOnBoard(board)
    const answer = applyMindmapAction(at, 'restructure', { moves: [{ nodeId: 'a', newParentId: 'b' }, { nodeId: 'gone', newParentId: 'b' }] })
    expect(answer).toEqual({ error: 'not a mind-node: gone' })
    // The first move was written before the second failed. The engine drops this board and keeps the one from before.
    expect(parentOf(at.board, 'a')).toBe('b')
    expect(parentOf(board, 'a')).toBe('root')
    expect(plain(board.shapes)).toEqual(given)
  })

  it('names a locked node it left alone, in the answer', () => {
    const board = boardOf(node('root', null), node('a', 'root', { locked: true }))
    const answer = applyMindmapAction(mapOnBoard(board), 'rename_node', { nodeId: 'a', label: 'x' })
    expect(answer).toEqual({ error: 'Locked, so left alone: a', locked: ['a'] })
  })
})

describe('three actions, each held to what it must leave in place', () => {
  const arrowsOf = (board) => Object.values(board.shapes).filter((shape) => shape.type === 'arrow')
  const mindmapOf = (board, id) => board.shapes[id].meta.mindmap

  it('link: a label is added to the arrow, and the rest of what the arrow is stays', () => {
    const bare = mapOnBoard(smallMap())
    expect(applyMindmapAction(bare, 'link', { links: [{ fromId: 'a', toId: 'b' }] }).links).toHaveLength(1)
    const labelled = mapOnBoard(smallMap())
    expect(applyMindmapAction(labelled, 'link', { links: [{ fromId: 'a', toId: 'b', label: ' sets ' }] }).links[0]).toMatchObject({ fromId: 'a', toId: 'b', label: 'sets' })
    const [plainArrow] = arrowsOf(bare.board)
    const [withLabel] = arrowsOf(labelled.board)
    expect(Object.keys(plainArrow.props).length).toBeGreaterThan(1)
    expect(withLabel.props).toEqual({ ...plainArrow.props, label: 'sets' })
    expect({ ...withLabel, id: 0, props: 0 }).toEqual({ ...plainArrow, id: 0, props: 0 })
  })

  it('propose_delete: the branch is marked, and each node keeps the rest of its mind map data', () => {
    const board = boardOf(
      node('root', null),
      node('a', 'root', { meta: { mindmap: { mapId: 'map', parentId: 'root', order: 1000, note: 'keep me', author: 'human' } } }),
      node('a1', 'a', { meta: { mindmap: { mapId: 'map', parentId: 'a', order: 1000, collapsed: true } } }),
      node('b', 'root'),
    )
    const before = plain(board.shapes)
    const at = mapOnBoard(board)
    const answer = applyMindmapAction(at, 'propose_delete', { nodeId: 'a' })
    expect(answer.requiresConfirmation).toBe(true)
    expect([...answer.ids].sort()).toEqual(['a', 'a1'])
    for (const id of ['a', 'a1']) expect(mindmapOf(at.board, id)).toEqual({ ...before[id].meta.mindmap, pendingDelete: true })
    for (const id of ['root', 'b']) expect(plain(at.board.shapes[id])).toEqual(before[id])
  })

  it('move_map: in Flow, every child has its line from its parent afterwards, also one that was missing', () => {
    const start = mapOnBoard(boardOf())
    const made = applyMindmapAction(start, 'create_map', { label: 'Plan', labels: ['Budget', 'People'], x: 100, y: 100, direction: 'flow' })
    const lineTo = (board, childId) => arrowsOf(board).filter((arrow) => arrow.meta?.mindEdge?.childId === childId)
    const [budget, people] = made.ids
    expect(lineTo(start.board, budget)).toHaveLength(1)
    expect(lineTo(start.board, people)).toHaveLength(1)
    // The same map with the line to one child gone, as an old board can have it.
    const { [lineTo(start.board, people)[0].id]: gone, ...rest } = start.board.shapes
    const at = mapOnBoard({ ...start.board, shapes: rest })
    expect(lineTo(at.board, people)).toHaveLength(0)
    const was = plain(at.board.shapes)
    expect(applyMindmapAction(at, 'move_map', { mapId: made.mapId, dx: 300, dy: 200 })).toMatchObject({ moved: 3 })
    expect(lineTo(at.board, budget)).toHaveLength(1)
    expect(lineTo(at.board, people)).toHaveLength(1)
    for (const id of [made.rootId, budget, people]) expect(at.board.shapes[id]).toMatchObject({ x: was[id].x + 300, y: was[id].y + 200 })
  })
})
