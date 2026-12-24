/**
 * A list of Em's changes that changes nothing leaves the undo list as it was.
 *
 * A lone step already worked this way. A list did not: it always added an
 * undo step, so the person's next Cmd+Z could do nothing at all.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { batchAction } from '../src/services/canvas-actions/batchActions.js'

const store = () => useCanvasStore.getState()
const style = (id, targets, params) => ({ id, actionType: 'manipulate', params: { operation: 'style', targets, params } })

beforeEach(() => {
  store().reset()
  history.clear()
  store().addShape({ id: 'frame', type: 'frame', x: 0, y: 0, w: 400, h: 300, props: { background: '#A8DAFF' } })
  store().addShape({ id: 'photo', type: 'image', x: 500, y: 0, w: 200, h: 150, props: { src: 'data:image/png;base64,aa' } })
})

describe('a list of changes and the undo list', () => {
  it('adds no undo step when the list changes nothing', async () => {
    const before = JSON.stringify(store().shapes)
    const res = await batchAction(createCanvasAdapter(null), {
      batch: { goal: 'Same colour again', operations: [style('op1', ['frame'], { fill: '#A8DAFF' })] },
    })
    expect(res.applied).toBe(1)
    expect(JSON.stringify(store().shapes)).toBe(before)
    expect(history.canUndo()).toBe(false)
  })

  it('adds no undo step when the board refuses every step', async () => {
    const before = JSON.stringify(store().shapes)
    const res = await batchAction(createCanvasAdapter(null), {
      batch: { goal: 'Colour a photo', operations: [style('op1', ['photo'], { fill: '#A8DAFF' })] },
    })
    expect(res.success).toBe(false)
    expect(res.errors[0]).toContain('Not applied')
    expect(JSON.stringify(store().shapes)).toBe(before)
    expect(history.canUndo()).toBe(false)
  })

  it('keeps an earlier undo step on top after a list that changes nothing', async () => {
    const editor = createCanvasAdapter(null)
    await batchAction(editor, { batch: { goal: 'Paint it', operations: [style('op1', ['frame'], { fill: '#FFD3A8' })] } })
    await batchAction(editor, { batch: { goal: 'Same colour again', operations: [style('op1', ['frame'], { fill: '#FFD3A8' })] } })
    expect(history.stack.map((entry) => entry.label)).toEqual(['Paint it'])
    history.undo()
    expect(store().shapes.frame.props.background).toBe('#A8DAFF')
  })

  it('adds one undo step when any step changes the board, and undo and redo still work', async () => {
    const res = await batchAction(createCanvasAdapter(null), {
      batch: {
        goal: 'Paint it',
        operations: [style('op1', ['frame'], { fill: '#A8DAFF' }), style('op2', ['frame'], { fill: '#FFD3A8' })],
      },
    })
    expect(res.success).toBe(true)
    expect(history.stack.map((entry) => entry.label)).toEqual(['Paint it'])
    expect(store().shapes.frame.props.background).toBe('#FFD3A8')
    history.undo()
    expect(store().shapes.frame.props.background).toBe('#A8DAFF')
    history.redo()
    expect(store().shapes.frame.props.background).toBe('#FFD3A8')
  })
})
