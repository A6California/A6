import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { createMap, createNode } from './graph.js'
import { applyFlow, computeLayout, FLOW_MAX_ROW_STEPS } from './layout.js'
import { createLink } from './links.js'
import { treeArrowsByChild } from './treeEdges.js'

const shapes = () => useCanvasStore.getState().shapes

beforeEach(() => {
  useCanvasStore.getState().reset()
})

/** A main path of `count` steps, each the child of the one before. */
function chain(count) {
  const { mapId, rootId } = createMap({ label: 'Step 1', x: 0, y: 0 })
  const ids = [rootId]
  for (let i = 2; i <= count; i++) ids.push(createNode({ mapId, parentId: ids[ids.length - 1], label: `Step ${i}` }))
  return { mapId, ids }
}

const boxOf = (positions) => {
  const s = shapes()
  const xs = positions.flatMap(p => [p.x, p.x + s[p.id].w])
  const ys = positions.flatMap(p => [p.y, p.y + s[p.id].h])
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }
}

// Test run 2026-11-22: build_map "flow" with 16 steps made a map 4521px wide and 82px tall.
describe('a long Flow wraps into rows', () => {
  it('puts at most six steps in a row, rows read left to right and stack down', () => {
    const { mapId, ids } = chain(16)
    const positions = computeLayout(shapes(), mapId, { mode: 'flow' })
    const at = Object.fromEntries(positions.map(p => [p.id, p]))
    const rows = [...new Set(positions.map(p => p.row))].sort()
    expect(rows).toEqual([0, 1, 2])
    for (const r of rows) expect(positions.filter(p => p.row === r).length).toBeLessThanOrEqual(FLOW_MAX_ROW_STEPS)
    // Each row starts at the left edge, below the row before, and goes right.
    const firstOf = r => ids.find(id => at[id].row === r)
    expect(at[firstOf(1)].x).toBe(at[ids[0]].x)
    expect(at[firstOf(1)].y).toBeGreaterThan(at[ids[0]].y + shapes()[ids[0]].h)
    for (let i = 1; i < ids.length; i++) {
      if (at[ids[i]].row === at[ids[i - 1]].row) expect(at[ids[i]].x).toBeGreaterThan(at[ids[i - 1]].x)
    }
    const { w, h } = boxOf(positions)
    expect(w / h).toBeLessThan(6)
  })

  it('leaves a short Flow in one row', () => {
    const { mapId } = chain(FLOW_MAX_ROW_STEPS)
    const positions = computeLayout(shapes(), mapId, { mode: 'flow' })
    expect(positions.every(p => p.row === undefined)).toBe(true)
    expect(new Set(positions.map(p => p.y)).size).toBe(1)
  })

  it('draws the line to the next row from the bottom into the top, and keeps the others side to side', () => {
    const { mapId, ids } = chain(16)
    applyFlow(mapId)
    const at = id => shapes()[id]
    const lines = treeArrowsByChild(shapes())
    let breaks = 0
    for (let i = 1; i < ids.length; i++) {
      const line = lines.get(ids[i])
      const nextRow = at(ids[i]).y > at(ids[i - 1]).y + at(ids[i - 1]).h
      if (nextRow) breaks += 1
      expect(line.props.startBinding.anchor.side).toBe(nextRow ? 's' : 'e')
      expect(line.props.endBinding.anchor.side).toBe(nextRow ? 'n' : 'w')
    }
    expect(breaks).toBe(2)
  })

  it('runs a loop-back to an earlier row up between the rows', () => {
    const { mapId, ids } = chain(12)
    const loop = createLink(ids[11], ids[1])
    applyFlow(mapId)
    const arrow = shapes()[loop]
    expect(arrow.props.startBinding.anchor).toMatchObject({ side: 'n' })
    expect(arrow.props.endBinding.anchor).toMatchObject({ side: 's' })
  })

  it('goes back to one row of side-to-side lines when the path is short again', () => {
    const { mapId, ids } = chain(8)
    applyFlow(mapId)
    useCanvasStore.getState().deleteShapes([ids[7], ids[6]])
    applyFlow(mapId)
    const lines = treeArrowsByChild(shapes())
    for (const id of ids.slice(1, 6)) expect(lines.get(id).props.startBinding.anchor.side).toBe('e')
  })
})
