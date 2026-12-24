/**
 * @vitest-environment jsdom
 *
 * Locked items: the person's drag and Em's move leave the same board. Each
 * case drags with the canvas's own pointer code, then has Em move the same
 * item as far on the same start board. A case may give more ids for Em to name
 * beside it: naming an item that goes along anyway changes nothing.
 */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { mountPointer } from '../../../test/support/dragOnCanvas.js'
import { batchAction } from '../../services/canvas-actions/batchActions.js'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter.js'
import { history } from '../core/history.js'
import { useCanvasStore } from '../core/store.js'
import { useInteraction } from './useInteraction.js'

const store = () => useCanvasStore.getState()
const add = (id, type, x, y, w, h, parentId = null) => store().addShape({ id, type, x, y, w, h, parentId, props: { content: id } })
const lock = (id) => store().updateShape(id, { locked: true })

let pointer
beforeEach(() => {
  store().reset()
  history.clear()
  pointer = mountPointer(useInteraction)
})
afterEach(() => pointer.unmount())

const frameWithKids = () => {
  add('f', 'frame', 100, 100, 600, 500)
  add('kid', 'note', 120, 140, 100, 100, 'f')
  add('pinned', 'note', 400, 140, 100, 100, 'f')
  return 'f'
}
const CASES = {
  'a frame with a locked item': () => { frameWithKids(); lock('pinned'); return 'f' },
  'a frame with a locked frame inside': () => {
    frameWithKids()
    add('inner', 'frame', 150, 300, 300, 200, 'f')
    add('deep', 'note', 160, 320, 100, 100, 'inner')
    lock('inner')
    return 'f'
  },
  'a group with a locked member': () => {
    add('a', 'note', 100, 100, 100, 100)
    add('b', 'note', 300, 100, 100, 100)
    store().groupShapes(['a', 'b'], { id: 'g' })
    lock('b')
    return 'g'
  },
  'a frame with a group that has a locked member': () => {
    frameWithKids()
    store().groupShapes(['kid', 'pinned'], { id: 'g' })
    lock('pinned')
    return 'f'
  },
  'a frame with a locked group': () => {
    frameWithKids()
    store().groupShapes(['kid', 'pinned'], { id: 'g' })
    lock('g')
    return 'f'
  },
  'a frame with a group that holds a locked group': () => {
    frameWithKids()
    add('third', 'note', 550, 400, 100, 100, 'f')
    store().groupShapes(['kid', 'pinned'], { id: 'inner' })
    store().groupShapes(['inner', 'third'], { id: 'g' })
    lock('inner')
    lock('pinned')
    return 'f'
  },
  'a group with a locked item two groups deep, named with it': () => {
    for (const [i, id] of ['a', 'b', 'c'].entries()) add(id, 'note', 100 + i * 200, 100, 100, 100)
    store().groupShapes(['a', 'b'], { id: 'inner' })
    store().groupShapes(['inner', 'c'], { id: 'g' })
    lock('b')
    return ['g', 'b']
  },
  'a frame in a group, with a locked item': () => {
    frameWithKids()
    add('beside', 'note', 800, 100, 100, 100)
    store().groupShapes(['f', 'beside'], { id: 'g' })
    lock('pinned')
    return 'g'
  },
  'a locked frame': () => { frameWithKids(); lock('f'); return 'f' },
}

it.each(Object.entries(CASES))('%s', async (_, seed) => {
  const targets = [seed()].flat()
  const [target] = targets
  store().setSelection([target])
  const start = structuredClone(store().shapes)

  pointer.pressOn(target, { x: 200, y: 200 })
  pointer.move({ x: 230, y: 215 })
  pointer.move({ x: 291, y: 263 })
  pointer.release({ x: 291, y: 263 })
  const dragged = structuredClone(store().shapes)
  const dx = dragged[target].x - start[target].x
  const dy = dragged[target].y - start[target].y
  expect(Boolean(dx || dy)).toBe(!start[target].locked)

  useCanvasStore.setState({ shapes: structuredClone(start) })
  // A locked target did not follow the pointer; Em asks for the same distance.
  const by = start[target].locked ? { dx: 91, dy: 63 } : { dx, dy }
  const { operationResults: [line] } = await batchAction(createCanvasAdapter(null), { batch: { id: 'tx', operations: [{ id: 'm', actionType: 'manipulate', params: { operation: 'move', targets, params: by } }] } })
  expect(store().shapes).toEqual(dragged)
  // She names exactly the locked items that stayed where they were.
  const stayed = Object.keys(start).filter((id) => start[id].locked && dragged[id].x === start[id].x && dragged[id].y === start[id].y)
  expect([...(line.locked ?? [])].sort()).toEqual(stayed.sort())
})
