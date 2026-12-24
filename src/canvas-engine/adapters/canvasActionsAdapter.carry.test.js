import { beforeEach, describe, expect, it } from 'vitest'
import { createCanvasAdapter } from './canvasActionsAdapter.js'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import { executeEmCanvasAction } from '../../services/museCanvasActionExecutor.js'
import { compileChanges } from '../../../server/agent-v2/tools/changeBoard.js'

const note = (id, x, y, parentId) => ({ id, type: 'note', x, y, w: 200, h: 200, parentId, props: { content: id, variant: 'sticky' } })
const frame = (id, x, y, parentId) => ({ id, type: 'frame', x, y, w: 500, h: 300, parentId, props: { label: id } })

/** Three frames side by side, two notes in each, as group-12 leaves them. */
function seedFrames() {
  const store = useCanvasStore.getState()
  for (const [i, id] of ['animals', 'fruit', 'tools'].entries()) {
    store.addShape(frame(id, i * 600, 0))
    store.addShape(note(`${id}-a`, i * 600 + 24, 60, id))
    store.addShape(note(`${id}-b`, i * 600 + 240, 60, id))
  }
}

async function run(changes) {
  const compiled = compileChanges({ changes }, { shapes: useCanvasStore.getState().shapes, newId: (() => { let n = 0; return () => `new${++n}` })() })
  expect(compiled.error).toBeUndefined()
  await executeEmCanvasAction(createCanvasAdapter(null), 'batch', { batch: { id: 'tx', operations: compiled.operations } })
  return useCanvasStore.getState().shapes
}

const offset = (shapes, kid, host) => [shapes[kid].x - shapes[host].x, shapes[kid].y - shapes[host].y]

describe('items inside a frame move with it when Em moves the frame', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    history.clear?.()
    seedFrames()
  })

  it('arrange frames into a column: each note keeps its place inside its frame', async () => {
    const shapes = await run([{ op: 'arrange', ids: ['animals', 'fruit', 'tools'], layout: 'column', gap: 40 }])
    expect(shapes.fruit.y).toBeGreaterThan(shapes.animals.y)
    for (const host of ['animals', 'fruit', 'tools']) {
      expect(offset(shapes, `${host}-a`, host)).toEqual([24, 60])
      expect(offset(shapes, `${host}-b`, host)).toEqual([240, 60])
    }
  })

  it('move a frame by dx,dy and to x,y: its notes come along', async () => {
    let shapes = await run([{ op: 'move', ids: ['tools'], dx: 0, dy: 900 }])
    expect(offset(shapes, 'tools-a', 'tools')).toEqual([24, 60])
    shapes = await run([{ op: 'move', ids: ['fruit'], x: 3000, y: 3000 }])
    expect([shapes.fruit.x, shapes.fruit.y]).toEqual([3000, 3000])
    expect(offset(shapes, 'fruit-b', 'fruit')).toEqual([240, 60])
  })

  it('align frames: notes follow', async () => {
    useCanvasStore.getState().updateShape('fruit', { y: 400 })
    useCanvasStore.getState().updateShape('fruit-a', { y: 460 })
    useCanvasStore.getState().updateShape('fruit-b', { y: 460 })
    const shapes = await run([{ op: 'align', ids: ['animals', 'fruit'], align: 'top' }])
    expect(shapes.fruit.y).toBe(shapes.animals.y)
    expect(offset(shapes, 'fruit-a', 'fruit')).toEqual([24, 60])
  })

  it('a note moved in the same change as its frame moves once, not twice', async () => {
    const shapes = await run([{ op: 'move', ids: ['animals', 'animals-a'], dx: 100, dy: 0 }])
    expect(shapes.animals.x).toBe(100)
    expect(shapes['animals-a'].x).toBe(124)
    expect(shapes['animals-b'].x).toBe(340)
  })

  it('a frame inside a frame carries its own notes too', async () => {
    const store = useCanvasStore.getState()
    store.addShape(frame('inner', 2000, 0, 'tools'))
    store.addShape(note('inner-a', 2024, 60, 'inner'))
    const shapes = await run([{ op: 'move', ids: ['tools'], dx: 0, dy: 500 }])
    expect(shapes.inner.y).toBe(500)
    expect(shapes['inner-a'].y).toBe(560)
  })

  it('one undo puts the frame and its notes back', async () => {
    await run([{ op: 'move', ids: ['tools'], dx: 0, dy: 900 }])
    history.undo()
    const shapes = useCanvasStore.getState().shapes
    expect(shapes.tools.y).toBe(0)
    expect(shapes['tools-a'].y).toBe(60)
  })
})

describe('a single move outside a batch', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    history.clear?.()
    seedFrames()
  })

  it('carries the notes, and undo puts all of them back', async () => {
    const editor = createCanvasAdapter(null)
    await executeEmCanvasAction(editor, 'manipulate', { operation: 'move', targets: ['fruit'], params: { dx: 50, dy: 700 } })
    let shapes = useCanvasStore.getState().shapes
    expect(offset(shapes, 'fruit-a', 'fruit')).toEqual([24, 60])
    expect(shapes.fruit.y).toBe(700)
    history.undo()
    shapes = useCanvasStore.getState().shapes
    expect([shapes.fruit.y, shapes['fruit-a'].y]).toEqual([0, 60])
  })

  it('an update that moves a frame carries its notes', async () => {
    const editor = createCanvasAdapter(null)
    await executeEmCanvasAction(editor, 'update', { id: 'animals', config: { x: 0, y: 1200 } })
    const shapes = useCanvasStore.getState().shapes
    expect(offset(shapes, 'animals-b', 'animals')).toEqual([240, 60])
  })
})
