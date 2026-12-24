/**
 * A6-628: Em's change_board duplicate on the real board. The copy is the item
 * itself (a photo's own picture, a card's rich text), placed where change_board
 * said, and one undo takes it back.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createCanvasAdapter } from './canvasActionsAdapter.js'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import { executeEmCanvasAction } from '../../services/museCanvasActionExecutor.js'
import { compileChanges } from '../../../server/agent-v2/tools/changeBoard.js'

const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

async function change(changes) {
  let n = 0
  const compiled = compileChanges({ changes }, { shapes: useCanvasStore.getState().shapes, newId: () => `copy${++n}` })
  if (compiled.error) return { compiled }
  const result = await executeEmCanvasAction(createCanvasAdapter(null), 'batch', { batch: { id: 'tx', goal: 'Copy', operations: compiled.operations } })
  return { compiled, result }
}

const shapes = () => useCanvasStore.getState().shapes

describe('Em duplicates items on the board', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    history.clear?.()
    const store = useCanvasStore.getState()
    store.addShape({ id: 'photo', type: 'image', x: 100, y: 100, w: 400, h: 300, rotation: 0.1, props: { src: PHOTO, alt: 'Dog', fit: 'contain', matteFrame: true } })
    store.addShape({ id: 'card', type: 'note', x: 100, y: 600, w: 320, h: 200, props: { variant: 'card', content: 'Plan', htmlContent: '<h2>Plan</h2><ul><li>One</li></ul>', color: '#FFE08A' } })
  })

  it('copies a photo with its own picture, beside the original', async () => {
    const { compiled, result } = await change([{ op: 'duplicate', id: 'photo' }])
    expect(compiled.error).toBeUndefined()
    expect(result.success).toBe(true)
    expect(result.createdIds).toEqual(['copy1'])
    const copy = shapes().copy1
    expect(copy.type).toBe('image')
    expect(copy.props).toMatchObject({ src: PHOTO, alt: 'Dog', fit: 'contain', matteFrame: true })
    expect(copy).toMatchObject({ w: 400, h: 300, rotation: 0.1 })
    expect(copy.x).toBeGreaterThanOrEqual(500)
    expect(shapes().photo.props.src).toBe(PHOTO)
  })

  it('copies a card whole and puts it into a frame', async () => {
    useCanvasStore.getState().addShape({ id: 'f', type: 'frame', x: 2000, y: 0, w: 800, h: 600, props: { label: 'F' } })
    const { result } = await change([{ op: 'duplicate', id: 'card', into: 'f' }])
    expect(result.success).toBe(true)
    const copy = shapes().copy1
    expect(copy.parentId).toBe('f')
    expect(copy.props).toMatchObject({ variant: 'card', htmlContent: '<h2>Plan</h2><ul><li>One</li></ul>', color: '#FFE08A' })
    expect(copy.x).toBeGreaterThanOrEqual(2000)
  })

  it('copies a frame with what it holds, and an arrow between its items bound to their copies', async () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'f', type: 'frame', x: 3000, y: 0, w: 700, h: 400, props: { label: 'F' } })
    store.addShape({ id: 'k1', type: 'note', parentId: 'f', x: 3040, y: 80, w: 200, h: 200, props: { content: '1' } })
    store.addShape({ id: 'k2', type: 'note', parentId: 'f', x: 3400, y: 80, w: 200, h: 200, props: { content: '2' } })
    store.addShape({ id: 'ar', type: 'arrow', parentId: 'f', x: 3240, y: 180, w: 160, h: 1, props: { startBinding: { shapeId: 'k1' }, endBinding: { shapeId: 'k2' } } })
    const { result } = await change([{ op: 'duplicate', id: 'f', x: 3000, y: 1000 }])
    expect(result.success).toBe(true)
    const copies = Object.values(shapes()).filter((s) => s.id.startsWith('copy'))
    const frame = copies.find((s) => s.type === 'frame')
    const notes = copies.filter((s) => s.type === 'note')
    const arrow = copies.find((s) => s.type === 'arrow')
    expect(frame).toMatchObject({ x: 3000, y: 1000 })
    expect(notes.map((s) => [s.parentId, s.x, s.y, s.props.content])).toEqual([[frame.id, 3040, 1080, '1'], [frame.id, 3400, 1080, '2']])
    expect([arrow.props.startBinding.shapeId, arrow.props.endBinding.shapeId]).toEqual(notes.map((s) => s.id))
    expect(shapes().ar.props.startBinding.shapeId).toBe('k1')
  })

  it('one undo takes the copies back', async () => {
    await change([{ op: 'duplicate', ids: ['photo', 'card'] }])
    expect(Object.keys(shapes())).toEqual(expect.arrayContaining(['copy1', 'copy2']))
    history.undo()
    expect(shapes().copy1).toBeUndefined()
    expect(shapes().copy2).toBeUndefined()
    expect(shapes().photo).toBeTruthy()
  })
})
