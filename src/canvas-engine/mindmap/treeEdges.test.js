import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { createMap, createNode, mm, getRoots, deleteSubtree, moveNode, getLayoutMode } from './graph.js'
import { applyLayout, applyDirection, applyFlow } from './layout.js'
import { createLink, getMapLinks } from './links.js'
import { treeArrowsByChild, isTreeArrow, deleteWithTreeArrows } from './treeEdges.js'
import { collectMindEdges } from '../rendering/mindEdgeGeometry.js'
import { history } from '../core/history.js'

const shapes = () => useCanvasStore.getState().shapes
const lines = () => treeArrowsByChild(shapes())
const nodesOf = () => Object.values(shapes()).filter(s => s.type === 'mindnode')

beforeEach(() => {
  useCanvasStore.getState().reset()
  history.clear?.()
})

function build() {
  const { mapId, rootId: notice } = createMap({ label: 'Notice', x: 0, y: 0 })
  const map = createNode({ mapId, parentId: notice, label: 'Map' })
  const talk = createNode({ mapId, parentId: notice, label: 'Talk' })
  const loop = createNode({ mapId, parentId: map, label: 'Loop' })
  return { mapId, notice, map, talk, loop }
}

describe('Flow main-path lines are arrows', () => {
  it('Flow draws one arrow per main-path line, and the projected edges step aside', () => {
    const ids = build()
    applyLayout(ids.mapId)
    expect(lines().size).toBe(0)
    applyFlow(ids.mapId)
    const byChild = lines()
    expect([...byChild.keys()].sort()).toEqual([ids.map, ids.talk, ids.loop].sort())
    const toLoop = byChild.get(ids.loop)
    expect(toLoop.props.startBinding.shapeId).toBe(ids.map)
    expect(toLoop.props.endBinding.shapeId).toBe(ids.loop)
    expect(collectMindEdges(shapes(), nodesOf())).toEqual([])
  })

  it('main-path arrows are not counted as links', () => {
    const ids = build()
    applyFlow(ids.mapId)
    const link = createLink(ids.talk, ids.loop)
    expect(getMapLinks(shapes(), ids.mapId).map(l => l.id)).toEqual([link])
  })

  it('a new step gets its line; a moved step has its line re-aimed', () => {
    const ids = build()
    applyFlow(ids.mapId)
    const lever = createNode({ mapId: ids.mapId, parentId: ids.loop, label: 'Lever' })
    applyLayout(ids.mapId)
    expect(lines().get(lever).props.startBinding.shapeId).toBe(ids.loop)
    const before = lines().get(ids.loop).id
    moveNode(ids.loop, ids.talk)
    applyLayout(ids.mapId)
    expect(lines().get(ids.loop).id).toBe(before)
    expect(lines().get(ids.loop).props.startBinding.shapeId).toBe(ids.talk)
  })

  it('deleting a step removes its line', () => {
    const ids = build()
    applyFlow(ids.mapId)
    deleteSubtree(ids.map)
    applyLayout(ids.mapId)
    expect([...lines().keys()]).toEqual([ids.talk])
    expect(Object.values(shapes()).filter(isTreeArrow)).toHaveLength(1)
  })

  it('leaving Flow removes the arrows and keeps a label for the way back', () => {
    const ids = build()
    applyFlow(ids.mapId)
    const line = lines().get(ids.loop)
    useCanvasStore.getState().updateShape(line.id, { props: { ...line.props, label: 'causes' } })
    applyDirection(ids.mapId, 'right')
    expect(lines().size).toBe(0)
    expect(collectMindEdges(shapes(), nodesOf())).toHaveLength(3)
    applyFlow(ids.mapId)
    expect(lines().get(ids.loop).props.label).toBe('causes')
  })

  it('deleting a main-path line unhooks the child as a new start, in one undo', () => {
    const ids = build()
    applyFlow(ids.mapId)
    const line = lines().get(ids.map)
    expect(deleteWithTreeArrows([line.id])).toBe(true)
    expect(mm(shapes()[ids.map]).parentId).toBe(null)
    // The map keeps its first root, so it stays a Flow.
    expect(getRoots(shapes(), ids.mapId).map(r => r.id)).toEqual([ids.notice, ids.map])
    expect(getLayoutMode(shapes(), ids.mapId)).toBe('flow')
    expect(lines().has(ids.map)).toBe(false)
    expect(lines().has(ids.loop)).toBe(true)
    history.undo()
    expect(mm(shapes()[ids.map]).parentId).toBe(ids.notice)
    expect(lines().get(ids.map)?.id).toBe(line.id)
  })

  it('other deletes are left to the caller', () => {
    const ids = build()
    applyFlow(ids.mapId)
    expect(deleteWithTreeArrows([ids.talk])).toBe(false)
  })
})

describe('Flow main-path lines: collapse and labels', () => {
  it('a collapsed branch drops its lines and gets them back on expand, looking the same', async () => {
    const { setCollapsed } = await import('./graph.js')
    const ids = build()
    applyFlow(ids.mapId)
    const line = lines().get(ids.loop)
    useCanvasStore.getState().updateShape(line.id, {
      props: { ...line.props, color: '#E03131', dash: 'dashed', endBinding: { ...line.props.endBinding, anchor: { side: 'n', t: 0.3 } } },
    })
    setCollapsed(ids.map, true)
    applyLayout(ids.mapId)
    expect(lines().has(ids.loop)).toBe(false)
    expect(lines().has(ids.map)).toBe(true)
    setCollapsed(ids.map, false)
    applyLayout(ids.mapId)
    const back = lines().get(ids.loop)
    expect(back.props.color).toBe('#E03131')
    expect(back.props.dash).toBe('dashed')
    expect(back.props.endBinding.anchor).toEqual({ side: 'n', t: 0.3 })
  })

  it('a cleared label stays cleared after leaving and re-entering Flow', () => {
    const ids = build()
    applyFlow(ids.mapId)
    const setLabel = (label) => {
      const line = lines().get(ids.loop)
      useCanvasStore.getState().updateShape(line.id, { props: { ...line.props, label } })
    }
    setLabel('causes')
    applyDirection(ids.mapId, 'right')
    applyFlow(ids.mapId)
    setLabel('')
    applyDirection(ids.mapId, 'right')
    applyFlow(ids.mapId)
    expect(lines().get(ids.loop).props.label ?? '').toBe('')
  })
})
