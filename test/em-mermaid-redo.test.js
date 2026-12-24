import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/canvas-engine/computed/mermaidRenderer.js', () => ({
  renderMermaidToSvg: vi.fn(async (source) => {
    const label = source.includes('Retry') ? 'Updated with Retry' : 'Rendered flow'
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 540 260"><text>${label}</text></svg>`,
    }
  }),
}))

import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { createComputedShapeData, getComputedStatus } from '../src/canvas-engine/computed/computedObject.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { executeEmCanvasAction } from '../src/services/museCanvasActionExecutor.js'

const store = () => useCanvasStore.getState()

describe('Em Mermaid batch undo and redo', () => {
  beforeEach(() => {
    store().reset()
    history.clear()
  })

  it('restores the updated Mermaid SVG output on redo after a 1-step undo', async () => {
    const initialSource = 'flowchart LR\n  A[Start] --> B[End]'
    const initialSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 140"><text>Start to End</text></svg>'
    store().addShape(createComputedShapeData({
      id: 'diag-1',
      x: 100,
      y: 100,
      w: 320,
      h: 140,
      source: initialSource,
      lastGoodOutput: initialSvg,
    }))

    const editor = createCanvasAdapter(null)
    const updatedSource = 'flowchart LR\n  A[Start] --> R[Retry]\n  R --> B[End]'
    const res = await executeEmCanvasAction(editor, 'batch', {
      batch: {
        goal: 'Add retry step to Mermaid diagram',
        operations: [
          {
            id: 'op-update',
            actionType: 'update',
            params: { id: 'diag-1', type: 'computed', config: { source: updatedSource } },
          },
          {
            id: 'op-render',
            actionType: 'manipulate',
            params: { operation: 'render', targets: ['diag-1'] },
          },
        ],
      },
    })

    expect(res.success).toBe(true)
    const afterEdit = store().shapes['diag-1']
    expect(afterEdit.props.source).toBe(updatedSource)
    expect(afterEdit.props.lastGoodOutput).toContain('Updated with Retry')
    expect(getComputedStatus(afterEdit.props)).toBe('ready')
    expect(afterEdit.w).toBe(540)
    expect(afterEdit.h).toBe(260)

    // 1-step undo restores original source, SVG output, and dimensions.
    history.undo()
    const afterUndo = store().shapes['diag-1']
    expect(afterUndo.props.source).toBe(initialSource)
    expect(afterUndo.props.lastGoodOutput).toBe(initialSvg)
    expect(getComputedStatus(afterUndo.props)).toBe('ready')
    expect(afterUndo.w).toBe(320)
    expect(afterUndo.h).toBe(140)

    // Redo restores both the updated source AND the rendered SVG output.
    history.redo()
    const afterRedo = store().shapes['diag-1']
    expect(afterRedo.props.source).toBe(updatedSource)
    expect(afterRedo.props.lastGoodOutput).toContain('Updated with Retry')
    expect(afterRedo.props.renderedRevision).toBe(afterRedo.props.sourceRevision)
    expect(getComputedStatus(afterRedo.props)).toBe('ready')
    expect(afterRedo.w).toBe(540)
    expect(afterRedo.h).toBe(260)
  })

  it('restores a newly created and rendered Mermaid diagram on redo', async () => {
    const editor = createCanvasAdapter(null)
    const source = 'flowchart TD\n  A[Plan] --> B[Ship]'
    const res = await executeEmCanvasAction(editor, 'batch', {
      batch: {
        goal: 'Create Mermaid diagram',
        operations: [
          {
            id: 'op-create',
            actionType: 'create',
            params: { type: 'computed', config: { id: 'diag-new', x: 80, y: 80, source } },
          },
          {
            id: 'op-render',
            actionType: 'manipulate',
            params: { operation: 'render', targets: ['diag-new'] },
          },
        ],
      },
    })

    expect(res.success).toBe(true)
    expect(store().shapes['diag-new'].props.lastGoodOutput).toContain('Rendered flow')

    history.undo()
    expect(store().shapes['diag-new']).toBeUndefined()

    history.redo()
    const redone = store().shapes['diag-new']
    expect(redone).toBeDefined()
    expect(redone.props.source).toBe(source)
    expect(redone.props.lastGoodOutput).toContain('Rendered flow')
    expect(getComputedStatus(redone.props)).toBe('ready')
  })
})
