import { beforeEach, describe, expect, it } from 'vitest'
import { createCanvasAdapter } from './canvasActionsAdapter.js'
import {
  applyRenderSuccess,
  createComputedShapeData,
  getComputedStatus,
} from '../computed/computedObject.js'
import { useCanvasStore } from '../core/store.js'

describe('canvasActionsAdapter computed updates', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
  })

  it('owns source revisions and leaves existing output dirty after a source edit', () => {
    const store = useCanvasStore.getState()
    store.addShape(createComputedShapeData({
      id: 'computed-1',
      source: 'flowchart LR\n  A --> B',
      lastGoodOutput: '<svg><text>A to B</text></svg>',
    }))
    const editor = createCanvasAdapter(null)

    editor.updateShape({
      id: 'computed-1',
      props: {
        source: 'flowchart LR\n  A --> C',
        sourceRevision: 99,
        renderedRevision: 99,
      },
    })

    const updated = useCanvasStore.getState().shapes['computed-1']
    expect(updated.props.sourceRevision).toBe(2)
    expect(updated.props.renderedRevision).toBe(1)
    expect(updated.props.lastGoodOutput).toContain('A to B')
    expect(getComputedStatus(updated.props)).toBe('dirty')
  })

  it('accepts a renderer-owned receipt when the canonical source is unchanged', () => {
    const store = useCanvasStore.getState()
    store.addShape(createComputedShapeData({
      id: 'computed-1',
      source: 'flowchart LR\n  A --> B',
    }))
    const before = useCanvasStore.getState().shapes['computed-1']
    const renderedProps = applyRenderSuccess(before.props, {
      output: '<svg><text>A to B</text></svg>',
      renderer: 'mermaid',
      rendererVersion: '11.6.0',
    })

    createCanvasAdapter(null).updateShape({ id: 'computed-1', props: renderedProps })

    const updated = useCanvasStore.getState().shapes['computed-1']
    expect(updated.props.lastGoodOutput).toContain('<svg')
    expect(updated.props.renderedRevision).toBe(updated.props.sourceRevision)
    expect(getComputedStatus(updated.props)).toBe('ready')
  })
})
