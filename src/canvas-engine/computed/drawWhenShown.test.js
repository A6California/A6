/**
 * A diagram made or changed while its board was not open carries the mark
 * `drawWhenShown` in its file. The window draws it when it has opened the board.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import { applyComputedSourceEdit, createComputedShapeData, createDefaultComputedMeta } from './computedObject.js'
import { A6_MERMAID_THEME_ID } from './mermaidTheme.js'

const draw = vi.fn()
vi.mock('./renderComputed.js', () => ({ buildComputedRenderPatch: (...args) => draw(...args) }))

const { drawDiagramsLeftToDraw } = await import('./drawWhenShown.js')

const DRAWN = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text>One</text></svg>'
const gs = () => useCanvasStore.getState()
const onBoard = (id) => gs().shapes[id]
const openBoard = () => drawDiagramsLeftToDraw(gs)

/** A diagram as the closed-board writer saves it: source, no picture, the mark. */
function markedDiagram(id, { fit = true, mark = true } = {}) {
  return createComputedShapeData({
    id, x: 100, y: 100, w: 320, h: 220, source: 'flowchart LR\n  A[One] --> B[Two]',
    props: { renderer: 'mermaid' },
    meta: { computed: { createdBy: 'agent', ...(mark ? { drawWhenShown: { fit } } : {}) } },
  })
}

/** What a render answers: the patch keeps the shape's meta, as buildComputedRenderPatch does. */
function rendered(shape, { ok = true } = {}) {
  const props = ok
    ? { ...shape.props, lastGoodOutput: DRAWN, renderedRevision: shape.props.sourceRevision, rendererTheme: A6_MERMAID_THEME_ID, renderError: null }
    : { ...shape.props, renderError: 'Parse error on line 2' }
  return { ok, patch: { ...(ok ? { w: 400, h: 180 } : {}), props, meta: createDefaultComputedMeta(shape.meta) } }
}

describe('diagrams marked to draw when the board is opened', () => {
  beforeEach(() => {
    draw.mockReset()
    draw.mockImplementation(async (shape) => rendered(shape))
    history.clear()
    gs().reset()
    useCanvasStore.setState({ readonly: false })
  })

  it('are drawn once, sized to the drawing, and the mark comes off with no undo step', async () => {
    gs().addShape(markedDiagram('one'))
    await openBoard()

    expect(draw).toHaveBeenCalledTimes(1)
    expect(draw.mock.calls[0][1]).toEqual({ actor: 'agent', fit: true })
    expect(onBoard('one').props.lastGoodOutput).toBe(DRAWN)
    expect(onBoard('one')).toMatchObject({ w: 400, h: 180 })
    expect(onBoard('one').meta.computed).not.toHaveProperty('drawWhenShown')
    expect(onBoard('one').meta.computed.createdBy).toBe('agent')
    expect(history.canUndo()).toBe(false)

    // Opened again: nothing more to draw.
    await openBoard()
    expect(draw).toHaveBeenCalledTimes(1)
  })

  it('draws every marked diagram on the board, one after the other', async () => {
    const running = []
    draw.mockImplementation(async (shape) => {
      running.push(`start ${shape.id}`)
      await Promise.resolve()
      running.push(`end ${shape.id}`)
      return rendered(shape)
    })
    gs().addShape(markedDiagram('one'))
    gs().addShape(markedDiagram('two'))
    gs().addShape(markedDiagram('plain', { mark: false }))
    await openBoard()

    expect(running).toEqual(['start one', 'end one', 'start two', 'end two'])
    expect(onBoard('one').props.lastGoodOutput).toBe(DRAWN)
    expect(onBoard('two').props.lastGoodOutput).toBe(DRAWN)
    // A diagram with no mark is left alone, drawn or not.
    expect(onBoard('plain').props.lastGoodOutput).toBe('')
  })

  it('keeps its box when the mark says not to fit', async () => {
    gs().addShape(markedDiagram('one', { fit: false }))
    await openBoard()
    expect(draw.mock.calls[0][1]).toEqual({ actor: 'agent', fit: false })
  })

  it('draws it as the one who last changed its code', async () => {
    const shape = markedDiagram('one')
    shape.meta.computed.lastSourceEditBy = 'user'
    gs().addShape(shape)
    await openBoard()
    expect(draw.mock.calls[0][1]).toEqual({ actor: 'user', fit: true })
  })

  it('shows a mistake in the code as a failed render, takes the mark off and does not try again', async () => {
    draw.mockImplementation(async (shape) => rendered(shape, { ok: false }))
    gs().addShape(markedDiagram('one'))
    await openBoard()

    expect(onBoard('one').props.renderError).toBe('Parse error on line 2')
    expect(onBoard('one').meta.computed).not.toHaveProperty('drawWhenShown')
    await openBoard()
    expect(draw).toHaveBeenCalledTimes(1)
  })

  it('keeps the mark when drawing crashes, and still draws the next one', async () => {
    draw.mockImplementation(async (shape) => {
      if (shape.id === 'one') throw new Error('renderer did not load')
      return rendered(shape)
    })
    gs().addShape(markedDiagram('one'))
    gs().addShape(markedDiagram('two'))
    await openBoard()

    expect(onBoard('one').meta.computed.drawWhenShown).toEqual({ fit: true })
    expect(onBoard('two').props.lastGoodOutput).toBe(DRAWN)
  })

  it('draws nothing on a board that is read only, and keeps the mark for a window that can save', async () => {
    useCanvasStore.setState({ readonly: true })
    gs().addShape(markedDiagram('one'))
    await openBoard()
    expect(draw).not.toHaveBeenCalled()
    expect(onBoard('one').meta.computed.drawWhenShown).toEqual({ fit: true })
  })

  it('draws again when the code was changed and marked again while the board was closed', async () => {
    gs().addShape(markedDiagram('one'))
    await openBoard()

    // The board is closed, an agent changes the code, the board is opened again.
    const live = onBoard('one')
    gs().updateShape('one', {
      props: applyComputedSourceEdit(live.props, { source: 'flowchart LR\n  A[One] --> C[Three]' }),
      meta: { computed: { ...live.meta.computed, drawWhenShown: { fit: true } } },
    })
    await openBoard()
    expect(draw).toHaveBeenCalledTimes(2)
    expect(onBoard('one').props.renderedRevision).toBe(onBoard('one').props.sourceRevision)
    expect(onBoard('one').meta.computed).not.toHaveProperty('drawWhenShown')
  })

  it('drops the drawing when the person changed the code while it was being drawn', async () => {
    let finish
    draw.mockImplementation((shape) => new Promise((resolve) => { finish = () => resolve(rendered(shape)) }))
    gs().addShape(markedDiagram('one'))
    const opening = openBoard()
    await Promise.resolve()
    expect(draw).toHaveBeenCalledTimes(1)

    gs().updateShape('one', { props: applyComputedSourceEdit(onBoard('one').props, { source: 'flowchart LR\n  X --> Y' }) })
    finish()
    await opening
    expect(onBoard('one').props.lastGoodOutput).toBe('')
    expect(onBoard('one').props.source).toContain('X --> Y')
    // Their code is theirs to render: the mark is off and nothing draws it for them.
    expect(onBoard('one').meta.computed).not.toHaveProperty('drawWhenShown')
  })

  it('does nothing more when the person left the board while it was being drawn', async () => {
    let finish
    draw.mockImplementation((shape) => new Promise((resolve) => { finish = () => resolve(rendered(shape)) }))
    gs().addShape(markedDiagram('one'))
    const opening = openBoard()
    await Promise.resolve()

    gs().reset()
    finish()
    await opening
    expect(onBoard('one')).toBeUndefined()
  })
})
