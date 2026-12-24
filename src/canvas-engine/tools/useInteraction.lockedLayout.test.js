/**
 * @vitest-environment jsdom
 *
 * Locked items in an auto-layout frame. The layout places the items of its
 * frame itself, locked or not, so they go where the frame goes: when the person
 * drags it (once the layout has settled) and when Em moves it. Em then names
 * as left alone only what stayed.
 */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { mountPointer } from '../../../test/support/dragOnCanvas.js'
import { batchAction } from '../../services/canvas-actions/batchActions.js'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter.js'
import { history } from '../core/history.js'
import { useCanvasStore } from '../core/store.js'
import { startLayoutController } from '../layout/layoutController.js'
import { useInteraction } from './useInteraction.js'

const store = () => useCanvasStore.getState()
const add = (id, type, x, y, w, h, parentId = null, more = {}) => store().addShape({ id, type, x, y, w, h, parentId, props: { content: id }, ...more })
const LAYOUT = { mode: 'stack', direction: 'column', gap: 10, padding: 0 }
/** Long enough for the layout's passes to run and its burst to end. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 400))

let pointer
let stopLayout
beforeEach(() => {
  store().reset()
  history.clear()
  pointer = mountPointer(useInteraction)
  stopLayout = startLayoutController(useCanvasStore)
})
afterEach(() => {
  stopLayout()
  pointer.unmount()
})

/** A layout frame with a free note, and what each case adds. `stays`: the locked items that do not go along. */
const CASES = {
  'a locked item in the flow': { stays: [], seed: () => add('pinned', 'note', 100, 300, 100, 100, 'f', { locked: true }) },
  'a locked item the layout skips': {
    stays: ['pinned'],
    seed: () => add('pinned', 'note', 500, 500, 100, 100, 'f', { locked: true, props: { content: 'pinned', layoutItem: { ignore: true } } }),
  },
  'a locked item in a plain frame in the flow': {
    stays: ['pinned'],
    seed: () => {
      add('inner', 'frame', 100, 300, 300, 200, 'f')
      add('deep', 'note', 110, 310, 80, 80, 'inner')
      add('pinned', 'note', 250, 310, 80, 80, 'inner', { locked: true })
    },
  },
}

const layoutFrame = () => {
  add('f', 'frame', 100, 100, 600, 600, null, { props: { layout: LAYOUT } })
  add('kid', 'note', 100, 100, 100, 100, 'f')
}

const emMoves = async (by) => {
  const batch = { id: 'tx', operations: [{ id: 'm', actionType: 'manipulate', params: { operation: 'move', targets: ['f'], params: by } }] }
  return (await batchAction(createCanvasAdapter(null), { batch })).operationResults[0]
}

it.each(Object.entries(CASES))('%s', async (_, { seed, stays }) => {
  layoutFrame()
  seed()
  store().setSelection(['f'])
  await settled()
  const start = structuredClone(store().shapes)

  pointer.pressOn('f', { x: 600, y: 600 })
  pointer.move({ x: 630, y: 615 })
  pointer.move({ x: 691, y: 663 })
  pointer.release({ x: 691, y: 663 })
  await settled()
  const dragged = structuredClone(store().shapes)
  const by = { dx: dragged.f.x - start.f.x, dy: dragged.f.y - start.f.y }

  useCanvasStore.setState({ shapes: structuredClone(start) })
  await settled()
  const line = await emMoves(by)
  const atOnce = structuredClone(store().shapes)
  await settled()
  expect(store().shapes).toEqual(dragged)
  expect(atOnce).toEqual(dragged)
  expect(line.locked ?? []).toEqual(stays)
  for (const id of stays) expect([dragged[id].x, dragged[id].y]).toEqual([start[id].x, start[id].y])
})

it('Em moves a locked frame in the flow once, with what is in it', async () => {
  // The person's drag is not compared here: it moves `deep` with the frame, and
  // the layout then moves it again with `inner`. That is older than Em's rule.
  layoutFrame()
  add('inner', 'frame', 100, 300, 300, 200, 'f', { locked: true })
  add('deep', 'note', 110, 310, 80, 80, 'inner')
  await settled()
  const start = structuredClone(store().shapes)
  const line = await emMoves({ dx: 90, dy: 60 })
  await settled()
  expect(line.locked).toBeUndefined()
  for (const id of ['f', 'kid', 'inner', 'deep']) expect([store().shapes[id].x, store().shapes[id].y]).toEqual([start[id].x + 90, start[id].y + 60])
})
