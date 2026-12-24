import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { __resetLessonLogForTests, LESSON_CAP, listLessons, recordLesson, startLessonWatch } from './lessonLog.js'
import { useCanvasStore } from '../core/store.js'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter.js'
import { executeEmCanvasAction } from '../../services/museCanvasActionExecutor.js'
import { history } from '../core/history.js'

// A6-585 phase 1: every ignored word, and every look change the person makes
// within a minute of Em's edit, lands in the lesson log.

const style = (id, params) => executeEmCanvasAction(createCanvasAdapter(null), 'manipulate', { operation: 'style', targets: [id], params })

describe('lesson log', () => {
  let stop = () => {}
  let now = 1_000_000
  beforeEach(() => {
    __resetLessonLogForTests()
    const store = useCanvasStore.getState()
    store.reset()
    store.addShape({ id: 'box', type: 'frame', x: 0, y: 0, w: 200, h: 100, props: { label: 'Box', background: '#ffffff' } })
    store.addShape({ id: 'pic', type: 'image', x: 300, y: 0, w: 200, h: 200, props: { src: 'data:image/png;base64,xx' } })
    now = 1_000_000
    stop = startLessonWatch(useCanvasStore, { clock: () => now })
  })
  afterEach(() => stop())

  it('records each word a receipt did not apply', async () => {
    await style('pic', { fill: '#E86B5F' })
    expect(listLessons()).toEqual([expect.objectContaining({ kind: 'ignored', shapeId: 'pic', type: 'image', word: 'fill' })])
  })

  it('does not count Em\'s own edit as a fix', async () => {
    await style('box', { fill: '#E86B5F' })
    expect(listLessons()).toEqual([])
  })

  it('records the person changing a shape Em just edited', async () => {
    await style('box', { fill: '#E86B5F' })
    now += 5_000
    useCanvasStore.getState().updateShape('box', { props: { background: '#7BB3D6' } })
    expect(listLessons()).toEqual([expect.objectContaining({ kind: 'person_fix', shapeId: 'box', keys: ['background'], emKeys: ['background'] })])
  })

  it('does not count the person typing into a shape Em styled', async () => {
    await style('box', { fill: '#E86B5F' })
    now += 5_000
    useCanvasStore.getState().updateShape('box', { props: { label: 'Renamed' } })
    expect(listLessons()).toEqual([])
  })

  it('ignores moves and changes after the minute is up', async () => {
    await style('box', { fill: '#E86B5F' })
    useCanvasStore.getState().updateShape('box', { x: 40 })
    now += 61_000
    useCanvasStore.getState().updateShape('box', { props: { background: '#7BB3D6' } })
    expect(listLessons()).toEqual([])
  })

  it('records the person undoing a reply in which Em changed a look', async () => {
    const steps = [{ id: 'op1', actionType: 'manipulate', params: { operation: 'style', targets: ['box'], params: { fill: '#E86B5F' } } }]
    await executeEmCanvasAction(createCanvasAdapter(null), 'batch', { batch: { id: 'reply-1', goal: 'Colour the box', operations: steps } })
    expect(listLessons()).toEqual([])
    now += 5_000
    history.undo()
    expect(useCanvasStore.getState().shapes.box.props.background).toBe('#ffffff')
    expect(listLessons()).toEqual([expect.objectContaining({ kind: 'person_fix', shapeId: 'box', keys: ['background'], emKeys: ['background'] })])
  })

  it('keeps only the newest rows', () => {
    for (let i = 0; i < LESSON_CAP + 5; i += 1) recordLesson({ kind: 'ignored', word: `w${i}` })
    const rows = listLessons()
    expect(rows).toHaveLength(LESSON_CAP)
    expect(rows[0].word).toBe('w5')
  })
})
