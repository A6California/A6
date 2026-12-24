/**
 * Arrows Em draws with change_board connect: stored where they are drawn, so
 * culling, fit and the saved file agree with the canvas; and their line style
 * changes land.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createCanvasAdapter } from './canvasActionsAdapter.js'
import { useCanvasStore } from '../core/store.js'
import { executeEmCanvasAction } from '../../services/museCanvasActionExecutor.js'
import { compileChanges } from '../../../server/agent-v2/tools/changeBoard.js'
import { resolveArrowEndpoints } from '../utils/connectorGeometry.js'
import { arrowIntersectsViewport } from '../utils/viewportCull.js'

async function change(changes) {
  let n = 0
  const compiled = compileChanges({ changes }, { shapes: useCanvasStore.getState().shapes, newId: () => `n${++n}` })
  if (compiled.error) return { compiled }
  const result = await executeEmCanvasAction(createCanvasAdapter(null), 'batch', { batch: { id: 'tx', operations: compiled.operations } })
  return { compiled, result }
}

const shapes = () => useCanvasStore.getState().shapes
const arrows = () => Object.values(shapes()).filter((s) => s.type === 'arrow')
const failed = (result) => (result?.operationResults || []).filter((r) => r && (r.success === false || (r.error && (r.partial || r.confirmed === false))))

describe('Em connect stores real arrow geometry', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    const store = useCanvasStore.getState()
    store.addShape({ id: 'a', type: 'primitive', x: 3000, y: 2000, w: 160, h: 100, props: { geo: 'rectangle', label: 'A' } })
    store.addShape({ id: 'b', type: 'primitive', x: 3400, y: 2300, w: 160, h: 100, props: { geo: 'rectangle', label: 'B' } })
  })

  it('stores the box its bound ends resolve to, not 0,0 → 200,200', async () => {
    const { result } = await change([{ op: 'connect', from: 'a', to: 'b', routing: 'elbow' }])
    expect(failed(result)).toEqual([])
    const [arrow] = arrows()
    expect(arrow).toBeTruthy()
    const { start, end } = resolveArrowEndpoints(arrow, shapes(), 1)
    expect(arrow.x).toBeCloseTo(Math.min(start.x, end.x))
    expect(arrow.y).toBeCloseTo(Math.min(start.y, end.y))
    expect(arrow.x + arrow.props.startX).toBeCloseTo(start.x)
    expect(arrow.y + arrow.props.startY).toBeCloseTo(start.y)
    expect(arrow.x + arrow.props.endX).toBeCloseTo(end.x)
    expect(arrow.y + arrow.props.endY).toBeCloseTo(end.y)
    expect(arrow.x).toBeGreaterThan(2900)
  })

  it('keeps a connected arrow in a 100% viewport over the two shapes', async () => {
    await change([{ op: 'connect', from: 'a', to: 'b' }])
    const [arrow] = arrows()
    expect(arrowIntersectsViewport(arrow, { x: 3000, y: 2000, w: 800, h: 600 }, 0, shapes())).toBe(true)
  })

  it('stores real geometry when the shapes are made in the same change', async () => {
    const { result } = await change([
      { op: 'create', type: 'shape', ref: 'p', text: 'P', x: 5000, y: 4000, w: 160, h: 100 },
      { op: 'create', type: 'shape', ref: 'q', text: 'Q', x: 5600, y: 4400, w: 160, h: 100 },
      { op: 'connect', from: 'p', to: 'q', routing: 'elbow' },
    ])
    expect(failed(result)).toEqual([])
    const [arrow] = arrows()
    const { start, end } = resolveArrowEndpoints(arrow, shapes(), 1)
    expect(arrow.x).toBeCloseTo(Math.min(start.x, end.x))
    expect(arrow.y + arrow.props.endY).toBeCloseTo(end.y)
    expect(arrow.x).toBeGreaterThan(4900)
  })

  it('sets an arrow\'s line width with update', async () => {
    await change([{ op: 'connect', from: 'a', to: 'b' }])
    const [arrow] = arrows()
    const { result } = await change([{ op: 'update', id: arrow.id, strokeWidth: 1 }])
    expect(failed(result)).toEqual([])
    expect(shapes()[arrow.id].props.strokeWidth).toBe(1)
  })

  it('refuses arrow opacity out loud: the arrow does not draw it yet', async () => {
    await change([{ op: 'connect', from: 'a', to: 'b' }])
    const [arrow] = arrows()
    const { result } = await change([{ op: 'update', id: arrow.id, opacity: 1 }])
    const [op] = result.operationResults
    expect(op.confirmed).toBe(false)
    expect(op.looks.map((l) => l.word)).toEqual(['opacity'])
  })
})
