/**
 * change_board does on the real board what classic update_shape / create_shape
 * did. Each case is a miss seen in a Lean + skill tools turn (Nov 14 2026):
 * Em said "I can't" or said "done" while nothing changed.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createCanvasAdapter } from './canvasActionsAdapter.js'
import { useCanvasStore } from '../core/store.js'
import { executeEmCanvasAction } from '../../services/museCanvasActionExecutor.js'
import { compileChanges } from '../../../server/agent-v2/tools/changeBoard.js'

async function change(changes) {
  let n = 0
  const compiled = compileChanges({ changes }, { shapes: useCanvasStore.getState().shapes, newId: () => `n${++n}` })
  if (compiled.error) return { compiled }
  const result = await executeEmCanvasAction(createCanvasAdapter(null), 'batch', { batch: { id: 'tx', operations: compiled.operations } })
  return { compiled, result }
}

const shapes = () => useCanvasStore.getState().shapes
const failed = (result) => (result?.operationResults || []).filter((r) => r && (r.success === false || (r.error && (r.partial || r.confirmed === false))))

describe('change_board keeps classic editing on the real board', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    const store = useCanvasStore.getState()
    store.addShape({ id: 's1', type: 'note', x: 0, y: 0, w: 240, h: 240, props: { variant: 'sticky', content: 'Input and output', fontSize: 36 } })
    store.addShape({ id: 's2', type: 'note', x: 300, y: 0, w: 240, h: 240, props: { variant: 'sticky', content: 'Process', fontSize: 36 } })
    store.addShape({ id: 'label', type: 'text', x: 0, y: 300, w: 200, h: 40, props: { content: 'Heading' } })
    store.addShape({ id: 'box', type: 'primitive', x: 0, y: 400, w: 160, h: 100, props: { geo: 'rectangle', label: 'Step' } })
    store.addShape({ id: 'node', type: 'mindnode', x: 600, y: 0, w: 160, h: 40, props: { content: 'Design brief' } })
  })

  it('makes sticky notes\' font smaller', async () => {
    const { result } = await change([{ op: 'update', ids: ['s1', 's2'], fontSize: 18 }])
    expect(failed(result)).toEqual([])
    expect(shapes().s1.props.fontSize).toBe(18)
    expect(shapes().s2.props.fontSize).toBe(18)
  })

  it('keeps a new font size when the text changes in the same update', async () => {
    await change([{ op: 'update', id: 's1', text: 'A much longer line of words for this note', fontSize: 16 }])
    expect(shapes().s1.props.fontSize).toBe(16)
  })

  it('colours a mind-map node, and says so when it cannot read the colour', async () => {
    const ok = await change([{ op: 'update', id: 'node', color: 'light pink' }])
    expect(failed(ok.result)).toEqual([])
    expect(shapes().node.props.fill).toBeTruthy()
    const before = shapes().node.props.fill
    const bad = await change([{ op: 'update', id: 'node', color: 'lightpink' }])
    expect(failed(bad.result).length).toBe(1)
    expect(shapes().node.props.fill).toBe(before)
  })

  it('sets text colour, bold and rotation', async () => {
    const { result } = await change([
      { op: 'update', id: 'box', textColor: 'red', fontWeight: 'bold', rotation: 15 },
      { op: 'update', id: 'label', fontWeight: 'bold' },
    ])
    expect(failed(result)).toEqual([])
    expect(shapes().box.rotation).toBe(15)
    expect(shapes().box.props.labelColor).toBeTruthy()
    expect(shapes().box.props.labelFontWeight).toBe('bold')
    expect(shapes().label.props.fontWeight).toBe('bold')
  })

  it('outlines a shape and changes its kind', async () => {
    const { result } = await change([{ op: 'update', id: 'box', stroke: 'pink', strokeWidth: 3, geo: 'pill' }])
    expect(failed(result)).toEqual([])
    expect(shapes().box.props.stroke).toBeTruthy()
    expect(shapes().box.props.geo).toBe('pill')
  })

  it('says when a look word does not apply to an item, instead of reporting done', async () => {
    const { result } = await change([{ op: 'update', id: 'box', shadow: false }])
    expect(failed(result).length).toBe(1)
  })

  it('replaces some words and leaves the rest', async () => {
    const { result } = await change([{ op: 'update', id: 's1', search: 'output', replace: 'deliverables' }])
    expect(failed(result)).toEqual([])
    expect(String(shapes().s1.props.content)).toMatch(/Input and deliverables/)
  })

  it('takes an item out of its frame', async () => {
    useCanvasStore.getState().addShape({ id: 'f', type: 'frame', x: -50, y: -50, w: 1000, h: 800, props: { label: 'F' } })
    useCanvasStore.getState().updateShape('s2', { parentId: 'f' })
    const { result } = await change([{ op: 'move', ids: ['s2'], into: 'board' }])
    expect(failed(result)).toEqual([])
    expect(shapes().s2.parentId ?? null).toBeNull()
  })

  it('makes pill, squircle and icon shapes', async () => {
    const { compiled, result } = await change([
      { op: 'create', type: 'pill', text: 'Go' },
      { op: 'create', type: 'squircle' },
      { op: 'create', type: 'icon', icon: 'star' },
    ])
    expect(compiled.error).toBeUndefined()
    expect(failed(result)).toEqual([])
    expect(['pill', 'squircle', 'icon'].map((geo, i) => shapes()[`n${i + 1}`].props.geo)).toEqual(['pill', 'squircle', 'icon'])
    expect(shapes().n3.props.icon).toBe('star')
  })

  it('makes a Mermaid diagram from code and asks the board to draw it', async () => {
    const { compiled, result } = await change([{ op: 'create', type: 'mermaid', source: '```mermaid\nflowchart LR\n  A --> B\n```' }])
    expect(compiled.error).toBeUndefined()
    const made = shapes().n1
    expect(made.type).toBe('computed')
    expect(made.props.source).toBe('flowchart LR\n  A --> B')
    expect(compiled.operations.map((op) => op.params.operation || op.actionType)).toEqual(['create', 'render'])
    // The batch draws it (a batch used to refuse "render" outright).
    expect(result.operationResults[1].error || '').not.toMatch(/Unsupported/)
  })

  it('evens out the gaps between items', async () => {
    useCanvasStore.getState().addShape({ id: 's3', type: 'note', x: 1000, y: 0, w: 240, h: 240, props: { variant: 'sticky', content: 'Three' } })
    const { result } = await change([{ op: 'distribute', ids: ['s1', 's2', 's3'], axis: 'horizontal' }])
    expect(failed(result)).toEqual([])
    const s = shapes()
    expect((s.s2.x - (s.s1.x + s.s1.w))).toBeCloseTo(s.s3.x - (s.s2.x + s.s2.w), 0)
  })
})

describe('an outline colour lands as asked, or is reported', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    useCanvasStore.getState().addShape({ id: 'box', type: 'primitive', x: 0, y: 0, w: 160, h: 100, props: { geo: 'rectangle', label: 'Risk', stroke: '#cccccc' } })
  })

  it('a pink outline is pink, not near-black', async () => {
    const { result } = await change([{ op: 'update', id: 'box', stroke: 'pink' }])
    expect(failed(result)).toEqual([])
    expect(shapes().box.props.stroke).not.toBe('#2A2929')
    expect(shapes().box.props.stroke).toMatch(/^#/)
  })

  it('an outline colour A6 cannot read is not applied, and says so', async () => {
    const { result } = await change([{ op: 'update', id: 'box', stroke: 'zzz' }])
    expect(failed(result).length).toBe(1)
    expect(shapes().box.props.stroke).toBe('#cccccc')
  })
})
