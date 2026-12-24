import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import {
  createMap,
  createNode,
  createNodes,
  updateNode,
  acceptNode,
  moveNode,
  deleteSubtree,
  setCollapsed,
  toggleCollapsed,
  pin,
  unpin,
  pinMovedMindNodes,
  isMapLayoutLocked,
  getRoots,
  getChildren,
  getSiblings,
  getAncestors,
  getDepth,
  isHidden,
  getSubtreeIds,
  getMapNodes,
  isMindNode,
  mm,
  labelOf,
  AUTHOR_HUMAN,
  AUTHOR_EM,
  getDirection,
  setDirection,
  childrenOf,
  childCountOf,
  directionOf,
} from './graph.js'

const shapes = () => useCanvasStore.getState().shapes

beforeEach(() => {
  useCanvasStore.getState().reset()
})

describe('createMap / createNode', () => {
  it('creates a root node with parentId null and human provenance', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const root = shapes()[rootId]
    expect(isMindNode(root)).toBe(true)
    expect(mm(root).mapId).toBe(mapId)
    expect(mm(root).parentId).toBe(null)
    expect(mm(root).author).toBe(AUTHOR_HUMAN)
    expect(labelOf(root)).toBe('Root')
    expect(getRoots(shapes(), mapId)).toHaveLength(1)
  })

  it('children are ordered by insertion', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const b = createNode({ mapId, parentId: rootId, label: 'B' })
    const c = createNode({ mapId, parentId: rootId, label: 'C' })
    expect(getChildren(shapes(), rootId).map(n => n.id)).toEqual([a, b, c])
  })
})

describe('createNodes (batch)', () => {
  it('creates ordered children under a parent', () => {
    const { rootId } = createMap({ label: 'R' })
    const ids = createNodes(rootId, ['one', 'two', 'three'], { author: AUTHOR_EM })
    expect(ids).toHaveLength(3)
    const children = getChildren(shapes(), rootId)
    expect(children.map(labelOf)).toEqual(['one', 'two', 'three'])
    expect(children.every(n => mm(n).author === AUTHOR_EM)).toBe(true)
  })
})

describe('traversal', () => {
  it('reports depth, ancestors, siblings, subtree', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const b = createNode({ mapId, parentId: rootId, label: 'B' })
    const a1 = createNode({ mapId, parentId: a, label: 'A1' })
    const a1x = createNode({ mapId, parentId: a1, label: 'A1x' })

    expect(getDepth(shapes(), rootId)).toBe(0)
    expect(getDepth(shapes(), a1x)).toBe(3)
    expect(getAncestors(shapes(), a1x).map(n => n.id)).toEqual([a1, a, rootId])
    expect(getSiblings(shapes(), a).map(n => n.id)).toEqual([a, b])
    expect(getSubtreeIds(shapes(), a).sort()).toEqual([a, a1, a1x].sort())
  })
})

describe('moveNode', () => {
  it('reparents a node', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const b = createNode({ mapId, parentId: rootId, label: 'B' })
    moveNode(a, b)
    expect(mm(shapes()[a]).parentId).toBe(b)
    expect(getChildren(shapes(), b).map(n => n.id)).toEqual([a])
  })

  it('refuses to create a cycle (reparent under own descendant)', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const a1 = createNode({ mapId, parentId: a, label: 'A1' })
    moveNode(a, a1) // would make a a child of its own child
    expect(mm(shapes()[a]).parentId).toBe(rootId) // unchanged
  })

  it('reorders within siblings by index', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    createNode({ mapId, parentId: rootId, label: 'B' })
    const c = createNode({ mapId, parentId: rootId, label: 'C' })
    moveNode(c, rootId, 0) // move C to the front
    expect(getChildren(shapes(), rootId).map(labelOf)).toEqual(['C', 'A', 'B'])
    moveNode(a, rootId, 2)
    expect(getChildren(shapes(), rootId).map(labelOf)).toEqual(['C', 'B', 'A'])
  })

  it('keeps ordering stable when gaps close (renormalization)', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const labels = ['A', 'B', 'C', 'D', 'E']
    labels.forEach(l => createNode({ mapId, parentId: rootId, label: l }))
    // Repeatedly insert at index 1 to stress the gap between the first two.
    for (let i = 0; i < 20; i++) {
      const n = createNode({ mapId, parentId: rootId, label: `x${i}` })
      moveNode(n, rootId, 1)
    }
    const ordered = getChildren(shapes(), rootId)
    const orders = ordered.map(n => mm(n).order)
    // Orders must be strictly increasing (no collisions after renormalization).
    for (let i = 1; i < orders.length; i++) {
      expect(orders[i]).toBeGreaterThan(orders[i - 1])
    }
    expect(ordered[0] && labelOf(ordered[0])).toBe('A')
  })
})

describe('deleteSubtree', () => {
  it('removes a node and all descendants', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const a1 = createNode({ mapId, parentId: a, label: 'A1' })
    const b = createNode({ mapId, parentId: rootId, label: 'B' })
    const deleted = deleteSubtree(a)
    expect(deleted.sort()).toEqual([a, a1].sort())
    expect(shapes()[a]).toBeUndefined()
    expect(shapes()[a1]).toBeUndefined()
    expect(shapes()[b]).toBeDefined()
    expect(getMapNodes(shapes(), mapId)).toHaveLength(2)
  })
})

describe('collapse & pin', () => {
  it('sets and toggles collapsed', () => {
    const { rootId } = createMap({ label: 'R' })
    setCollapsed(rootId, true)
    expect(mm(shapes()[rootId]).collapsed).toBe(true)
    toggleCollapsed(rootId)
    expect(mm(shapes()[rootId]).collapsed).toBe(false)
  })

  it('isHidden reflects any collapsed ancestor (deep subtree hiding)', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const a1 = createNode({ mapId, parentId: a, label: 'A1' })
    const a1x = createNode({ mapId, parentId: a1, label: 'A1x' })
    setCollapsed(a, true)
    expect(isHidden(shapes(), a)).toBe(false) // the collapsed node itself stays visible
    expect(isHidden(shapes(), a1)).toBe(true)
    expect(isHidden(shapes(), a1x)).toBe(true) // hidden via a distant ancestor
    setCollapsed(a, false)
    expect(isHidden(shapes(), a1x)).toBe(false)
  })

  it('pins and unpins', () => {
    const { rootId } = createMap({ label: 'R' })
    pin(rootId)
    expect(mm(shapes()[rootId]).pinned).toBe(true)
    unpin(rootId)
    expect(mm(shapes()[rootId]).pinned).toBe(false)
  })

  it('pinMovedMindNodes pins only unpinned mind-nodes', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    pin(rootId)
    const noteId = useCanvasStore.getState().addShape({ type: 'note', x: 0, y: 0, w: 80, h: 80, props: {} })
    expect(pinMovedMindNodes([rootId, a, noteId])).toEqual([a])
    expect(mm(shapes()[a]).pinned).toBe(true)
    expect(mm(shapes()[rootId]).pinned).toBe(true)
    expect(isMapLayoutLocked(shapes(), mapId)).toBe(true)
  })
})

describe('provenance', () => {
  it('acceptNode flips em authorship to human', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const m = createNode({ mapId, parentId: rootId, label: 'em idea', author: AUTHOR_EM, ghost: true })
    expect(mm(shapes()[m]).author).toBe(AUTHOR_EM)
    acceptNode(m)
    expect(mm(shapes()[m]).author).toBe(AUTHOR_HUMAN)
    expect(mm(shapes()[m]).ghost).toBe(false)
  })

  it('updateNode bumps updatedAt', () => {
    const { rootId } = createMap({ label: 'R' })
    const before = mm(shapes()[rootId]).updatedAt
    updateNode(rootId, { label: 'R2' })
    expect(labelOf(shapes()[rootId])).toBe('R2')
    expect(mm(shapes()[rootId]).updatedAt).toBeGreaterThanOrEqual(before)
  })
})

describe('auto-sizing', () => {
  it('createNode sizes the box to the label', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const short = createNode({ mapId, parentId: rootId, label: 'Idea' })
    const long = createNode({ mapId, parentId: rootId, label: 'A considerably longer label that needs more horizontal room' })
    expect(shapes()[short].w).toBe(168)
    expect(shapes()[long].w).toBeGreaterThan(shapes()[short].w)
  })

  it('updateNode with a label resizes; meta-only updates do not touch the box', () => {
    const { rootId } = createMap({ label: 'R' })
    const w0 = shapes()[rootId].w
    updateNode(rootId, { label: 'A considerably longer label that needs more horizontal room' })
    expect(shapes()[rootId].w).toBeGreaterThan(w0)

    const grown = { w: shapes()[rootId].w, h: shapes()[rootId].h }
    updateNode(rootId, { pinned: true })
    expect(shapes()[rootId].w).toBe(grown.w)
    expect(shapes()[rootId].h).toBe(grown.h)
  })

  it('shrinking a label shrinks the box back to the default', () => {
    const { rootId } = createMap({ label: 'A considerably longer label that needs more horizontal room' })
    expect(shapes()[rootId].w).toBeGreaterThan(168)
    updateNode(rootId, { label: 'R' })
    expect(shapes()[rootId].w).toBe(168)
    expect(shapes()[rootId].h).toBe(44)
  })

  it('label updates preserve an existing custom fill (props merge, not replace)', () => {
    const { rootId } = createMap({ label: 'R' })
    useCanvasStore.getState().updateShape(rootId, { props: { fill: '#fef9c3' } })
    updateNode(rootId, { label: 'Renamed' })
    expect(shapes()[rootId].props.fill).toBe('#fef9c3')
    expect(labelOf(shapes()[rootId])).toBe('Renamed')
  })
})

describe('grow direction', () => {
  it('defaults to right and persists on the root', () => {
    const { mapId } = createMap({ label: 'R' })
    expect(getDirection(shapes(), mapId)).toBe('right')
    setDirection(mapId, 'down')
    expect(getDirection(shapes(), mapId)).toBe('down')
    setDirection(mapId, 'roots')
    expect(getDirection(shapes(), mapId)).toBe('up')
  })

  it('createMap accepts a direction', () => {
    const { mapId } = createMap({ label: 'R', direction: 'up' })
    expect(getDirection(shapes(), mapId)).toBe('up')
  })
})

describe('indexed reads for render paths', () => {
  it('childCountOf and directionOf agree with the plain traversal helpers', () => {
    const a = createMap({ label: 'A' })
    const b = createMap({ label: 'B', direction: 'down' })
    const [a1, a2] = createNodes(a.rootId, ['a1', 'a2'])
    createNodes(a1, ['a1x', 'a1y', 'a1z'])
    createNodes(b.rootId, ['b1'])
    setDirection(a.mapId, 'up')

    const map = shapes()
    for (const node of Object.values(map).filter(isMindNode)) {
      const { mapId } = mm(node)
      expect(childCountOf(map, mapId, node.id), labelOf(node))
        .toBe(childrenOf(map, mapId, node.id).length)
      expect(directionOf(map, mapId)).toBe(getDirection(map, mapId))
    }
    expect(childCountOf(map, a.mapId, a.rootId)).toBe(2)
    expect(childCountOf(map, a.mapId, a1)).toBe(3)
    expect(childCountOf(map, a.mapId, a2)).toBe(0)
    expect(directionOf(map, a.mapId)).toBe('up')
    expect(directionOf(map, b.mapId)).toBe('down')
  })

  it('does not count a node from another map that points at the same parent id', () => {
    const a = createMap({ label: 'A' })
    const b = createMap({ label: 'B' })
    createNodes(a.rootId, ['a1'])
    expect(childCountOf(shapes(), b.mapId, a.rootId)).toBe(0)
  })

  it('answers afresh once the store replaces the shapes object', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const before = shapes()
    expect(childCountOf(before, mapId, rootId)).toBe(0)
    expect(directionOf(before, mapId)).toBe('right')

    createNodes(rootId, ['one', 'two'])
    setDirection(mapId, 'down')
    const after = shapes()

    expect(after).not.toBe(before)
    expect(childCountOf(after, mapId, rootId)).toBe(2)
    expect(directionOf(after, mapId)).toBe('down')
    // The older snapshot still answers for the board as it was.
    expect(childCountOf(before, mapId, rootId)).toBe(0)
  })

  it('falls back to the default direction for an unknown map', () => {
    createMap({ label: 'Root' })
    expect(directionOf(shapes(), 'no-such-map')).toBe(getDirection(shapes(), 'no-such-map'))
  })
})
