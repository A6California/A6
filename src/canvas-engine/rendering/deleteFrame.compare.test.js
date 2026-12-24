/**
 * @vitest-environment jsdom
 *
 * The person's delete against Em's.
 *
 * Each case makes up a board, picks some items on it, and deletes them twice:
 * as the person does (the Delete key or the menu, in the real store) and as Em
 * does (the board engine, on a copy). Both must leave the same shapes, and no
 * shape may name a parent that is gone. One undo must put the whole board back,
 * and redo must delete the same again.
 *
 * On half the boards some items are locked, never a picked one (the Delete
 * key leaves a locked pick alone, as Em does): a locked item inside what goes
 * must stay on the board, set free, for both. A group around a picked item is
 * not locked either, because there the two differ on purpose: the person can
 * open a locked group and delete an item in it, and Em leaves it alone.
 *
 * On some boards frames and items were moved up or down the stack first, and
 * on some another page is open when the items go, as in a redo from there.
 *
 * Not compared: a frame that holds a Flow map's main-path line while the
 * line's child stays. There the person's delete also unhooks the child and
 * tidies the map (deleteWithTreeArrows in mindmap/treeEdges.js), and Em's
 * plain delete does not: she changes a map with her mind-map tool. The boards
 * here have no maps; deleteFrame.test.js tests the person's side.
 */
import { expect, it } from 'vitest'
import { applyBoardBatch } from '../core/boardEngine.js'
import { shapesBroughtForward, shapesBroughtToFront, shapesSentBackward, shapesSentToBack } from '../core/boardRules.js'
import { getContainerDescendants, getGroupAncestors, isGroup } from '../core/groups.js'
import { history } from '../core/history.js'
import { useCanvasStore } from '../core/store.js'
import { buildCanvasKeyActions } from './canvasKeymap.js'
import { deleteSelectedShapes } from './contextMenuActions.js'

const BOARDS = 800
const store = () => useCanvasStore.getState()

/** A small seeded random source, so every run makes up the same boards. */
function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function tools(seed) {
  const rnd = mulberry32(seed)
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1))
  return { int, pick: (list) => list[int(0, list.length - 1)], chance: (p) => rnd() < p }
}

/** Frames in frames, items in and out of them, groups around and inside frames, joined arrows, a second page. */
function makeBoard(t) {
  const ids = []
  const frames = []
  const add = (shape) => { ids.push(store().addShape({ x: t.int(0, 3000), y: t.int(0, 3000), w: t.int(40, 400), h: t.int(40, 300), props: {}, ...shape })); return ids.at(-1) }
  const home = (p) => (frames.length && t.chance(p) ? t.pick(frames) : null)
  for (let i = 0, n = t.chance(0.1) ? 0 : t.int(1, 4); i < n; i += 1) {
    const props = t.chance(0.3) ? { layout: { direction: 'row', gap: 12 } } : {}
    frames.push(add({ id: `frame${i}`, type: 'frame', w: 900, h: 600, parentId: home(0.4), props }))
  }
  const items = Array.from({ length: t.int(2, 8) }, (_, i) => add({ id: `item${i}`, type: t.pick(['note', 'text', 'primitive', 'image', 'document']), parentId: home(0.75) }))
  for (let i = 0, n = t.int(0, 2); i < n; i += 1) {
    add({ id: `arrow${i}`, type: 'arrow', props: { startX: 0, startY: 0, endX: 50, endY: 50, startBinding: { shapeId: t.pick(items) }, endBinding: { shapeId: t.pick(items) } } })
  }
  // Half the groups are of items in one place, so they stay in the frame that holds them.
  for (const id of ['group0', 'group1']) {
    if (t.chance(0.5)) continue
    const place = t.pick(items.map((item) => store().shapes[item].parentId))
    const from = t.chance(0.5) ? [...frames, ...items] : items.filter((item) => store().shapes[item].parentId === place)
    if (store().groupShapes([t.pick(from), t.pick(from), t.pick(from)], { id })) ids.push(id)
  }
  if (t.chance(0.2)) {
    const pageId = store().addPage('Other')
    store().addShape({ id: 'elsewhere', type: 'frame', pageId, props: {} })
    store().addShape({ id: 'elsewhere-item', type: 'note', pageId, parentId: 'elsewhere', props: {} })
  }
  // Making a second group can take the first one apart.
  return ids.filter((id) => store().shapes[id])
}

/** The board core's stacking rules, in the order the made-up boards have always picked from. */
const RESTACK = [shapesBroughtForward, shapesSentBackward, shapesBroughtToFront, shapesSentToBack]

/** Move some items in the stack, or leave the board on another page. Its own random source, as for the locks. */
function stackAndPage(seed, ids) {
  const t = tools(seed + 2_000_000)
  const restacked = t.chance(0.4)
  if (restacked) for (let i = 0; i < 3; i += 1) useCanvasStore.setState({ shapes: t.pick(RESTACK)(store(), [t.pick(ids)]) })
  const away = t.chance(0.2)
  if (away) store().setCurrentPage(store().addPage('Open'))
  return { restacked, away }
}

const viaKey = () => {
  const e = { key: 'Delete', preventDefault() {} }
  buildCanvasKeyActions({ gs: store, dimensions: { w: 1200, h: 800 } }).find((a) => a.when(e, 'delete')).run(e)
}
const viaMenu = () => deleteSelectedShapes([...store().selectedIds], store())

const lostParents = (shapes) => Object.values(shapes).filter((s) => s.parentId != null && !shapes[s.parentId]).map((s) => s.id)

it(`the person's delete leaves the board Em's leaves, and undo and redo are exact, on ${BOARDS} made-up boards`, () => {
  const seen = { filledFrame: 0, frameInFrame: 0, groupInFrame: 0, frameInGroup: 0, arrow: 0, noFrame: 0, lockedSetFree: 0, restackedFrame: 0, awayFrame: 0 }
  for (let seed = 1; seed <= BOARDS; seed += 1) {
    const t = tools(seed)
    store().reset()
    const ids = makeBoard(t)
    const some = Array.from({ length: t.int(1, 3) }, () => t.pick(ids))
    if (t.chance(0.5) && ids.includes('frame0')) some[0] = 'frame0'
    const picked = [...new Set(some)]
    // Locks come from their own random source, so the boards and picks above stay as they were.
    const lock = tools(seed + 1_000_000)
    const unlocked = new Set([...picked, ...picked.flatMap((id) => getGroupAncestors(store().shapes, id))])
    if (seed % 2) for (const id of ids) if (!unlocked.has(id) && lock.chance(0.3)) store().updateShape(id, { locked: true })
    const { restacked, away } = stackAndPage(seed, ids)
    store().setSelection(picked)
    history.clear()
    const { shapes, currentPageId, selectedIds, activeGroupId } = store()
    const start = structuredClone(shapes)
    const em = applyBoardBatch(
      { shapes: structuredClone(shapes), currentPageId, selectedIds, activeGroupId },
      { operations: [{ id: 'd', actionType: 'manipulate', params: { operation: 'delete', targets: picked } }] },
    )

    if (seed % 2) viaKey()
    else viaMenu()
    const left = store().shapes
    expect(left, `seed ${seed}: the same as Em's`).toStrictEqual(em.board.shapes)
    expect(lostParents(left), `seed ${seed}: parents that are gone`).toEqual([])
    expect(history.stack, `seed ${seed}: one step`).toHaveLength(1)

    history.undo()
    expect(store().shapes, `seed ${seed}: undo`).toStrictEqual(start)
    const tookFrame = Object.keys(start).some((id) => start[id].type === 'frame' && !left[id])
    if (tookFrame) expect([...store().selectedIds], `seed ${seed}: selection`).toEqual(picked)
    history.redo()
    expect(store().shapes, `seed ${seed}: redo`).toStrictEqual(left)
    expect([...store().selectedIds].filter((id) => !left[id]), `seed ${seed}: selection after redo`).toEqual([])
    history.undo()
    expect(store().shapes, `seed ${seed}: undo again`).toStrictEqual(start)

    const inFrames = picked.filter((id) => start[id].type === 'frame').flatMap((id) => getContainerDescendants(start, id))
    if (inFrames.length) seen.filledFrame += 1
    if (inFrames.some((s) => s.type === 'frame')) seen.frameInFrame += 1
    if (inFrames.some(isGroup)) seen.groupInFrame += 1
    if (picked.some((id) => start[id].type === 'frame' && isGroup(start[start[id].parentId]))) seen.frameInGroup += 1
    if (inFrames.length && start.arrow0) seen.arrow += 1
    if (!tookFrame) seen.noFrame += 1
    if (restacked && inFrames.some((s) => s.type === 'frame')) seen.restackedFrame += 1
    if (away && inFrames.length) seen.awayFrame += 1
    if (Object.values(left).some((shape) => shape.locked && start[shape.id].parentId && !shape.parentId)) seen.lockedSetFree += 1
  }
  // The made-up boards must really hold the cases this test is about.
  expect(seen.filledFrame).toBeGreaterThan(200)
  expect(seen.frameInFrame).toBeGreaterThan(50)
  expect(seen.groupInFrame).toBeGreaterThan(20)
  expect(seen.frameInGroup).toBeGreaterThan(50)
  expect(seen.arrow).toBeGreaterThan(100)
  expect(seen.noFrame).toBeGreaterThan(200)
  expect(seen.lockedSetFree).toBeGreaterThan(40)
  expect(seen.restackedFrame).toBeGreaterThan(40)
  expect(seen.awayFrame).toBeGreaterThan(40)
}, 60_000)
