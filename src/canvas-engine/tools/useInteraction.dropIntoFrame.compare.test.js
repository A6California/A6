/**
 * @vitest-environment jsdom
 *
 * What a drop joins, against the canvas's own code from before that rule moved
 * to board core. Each case makes up a board and drags something on it with the
 * canvas's real pointer code.
 *
 *  - Right after the drop, the whole board must be what the old code left. The
 *    functions under "frozen" are that old code: do not tidy them.
 *  - Undo must put the whole board back, and redo must put it forward.
 *
 * One deliberate change to the frozen code, marked below: a group that holds a
 * frame no longer joins that frame. The old code let it, which made each the
 * other's parent. That was a bug, so the yardstick has the same fix.
 */
import { expect, it } from 'vitest'
import { mountPointer } from '../../../test/support/dragOnCanvas.js'
import { history } from '../core/history.js'
import { getAncestorIds, isGroup } from '../core/groups.js'
import { useCanvasStore } from '../core/store.js'
import { useInteraction } from './useInteraction.js'

const BOARDS = 1200
const store = () => useCanvasStore.getState()

// ── Frozen: the drop before the move ──────────────────────────────────────────

function mayAdoptOnDrop(shapes, shape) {
  if (!shape || shape.type === 'frame') return false
  return !isGroup(shapes[shape.parentId])
}

function getFrameAt(px, py, dropped) {
  const { shapes, currentPageId } = store()
  const frames = Object.values(shapes)
    .filter(s => s.pageId === currentPageId && s.type === 'frame')
    .filter(s => px >= s.x && px <= s.x + s.w && py >= s.y && py <= s.y + s.h)
    // The deliberate change: a frame inside the dropped item cannot take it in.
    .filter(s => !getAncestorIds(shapes, s.id).includes(dropped))
    .sort((a, b) => b.zIndex - a.zIndex)
  return frames[0] ?? null
}

/** The old step wrote each moved item's place once more, then adopted outside the step. */
function commitMoveDrag(ids) {
  const moved = new Set(ids)
  for (const id of ids) for (const d of store().getContainerDescendants(id)) moved.add(d.id)
  store().updateShapes([...moved].map((id) => ({ id, x: store().shapes[id].x, y: store().shapes[id].y })))
  adoptDroppedShapes(ids)
}

function adoptDroppedShapes(ids) {
  for (const id of ids) {
    const s = store().shapes[id]
    if (!mayAdoptOnDrop(store().shapes, s)) continue
    const frame = getFrameAt(s.x + s.w / 2, s.y + s.h / 2, id)
    const newParentId = frame?.type === 'frame' ? frame.id : null
    if (s.parentId !== newParentId) store().setParent(id, newParentId)
  }
}

// ── Made-up boards ────────────────────────────────────────────────────────────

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
  const pick = (list) => list[int(0, list.length - 1)]
  const chance = (p) => rnd() < p
  return { int, pick, chance }
}

/** Frames that often overlap or nest, items in and out of them, groups, joined arrows, a second page. */
function makeBoard(t) {
  const ids = []
  const frames = []
  const add = (shape) => { ids.push(store().addShape({ x: t.int(0, 850), y: t.int(0, 650), props: {}, ...shape })); return ids.at(-1) }
  const home = () => (frames.length && t.chance(0.5) ? t.pick(frames) : null)
  for (let i = 0, n = t.int(1, 4); i < n; i += 1) {
    frames.push(add({ id: `frame${i}`, type: 'frame', w: t.int(150, 500), h: t.int(150, 450), parentId: t.chance(0.3) ? home() : null, locked: t.chance(0.05) }))
  }
  const items = Array.from({ length: t.int(2, 7) }, (_, i) => add({
    id: `item${i}`, type: t.pick(['note', 'note', 'text', 'primitive', 'image', 'document']), w: t.int(20, 220), h: t.int(20, 160), parentId: home(), locked: t.chance(0.08),
  }))
  const near = t.int(0, 200)
  if (t.chance(0.5)) add({ id: 'arrow0', type: 'arrow', x: near, y: near, w: 200, h: 100, props: { startX: 0, startY: 0, endX: 200, endY: 100, routing: 'direct', startBinding: { shapeId: items[0] }, endBinding: { shapeId: items[1] } } })
  const solid = ids.filter((id) => id !== 'arrow0')
  for (const id of ['group0', 'group1']) {
    if (t.chance(0.35) && store().groupShapes([t.pick(solid), t.pick(solid), t.pick(solid)], { id })) ids.push(id)
  }
  // A group's grid address is only worked out when the group itself is moved. Start with true ones.
  store().updateShapes(Object.values(store().shapes).filter(isGroup).map(({ id, x, y }) => ({ id, x, y })))
  if (t.chance(0.2)) {
    const pageId = store().addPage('Other')
    store().addShape({ id: 'elsewhere', type: 'frame', pageId, x: 0, y: 0, w: 1000, h: 800, props: {} })
    store().setCurrentPage('page-1')
  }
  // Making a second group can take the first one apart.
  return ids.filter((id) => store().shapes[id])
}

/** Press on something, with up to three items picked, and drag it about. Stops just before letting go. */
function startDrag(t, pointer, ids) {
  const free = ids.filter((id) => !store().shapes[id].locked)
  if (!free.length) return null
  const picked = Array.from({ length: t.int(1, 3) }, () => t.pick(free))
  store().setSelection(picked)
  const from = { x: t.int(100, 900), y: t.int(100, 700) }
  const to = { x: t.int(60, 940), y: t.int(60, 740) }
  const keys = t.chance(0.25) ? { altKey: true } : {}
  pointer.pressOn(picked[0], from, keys)
  pointer.move({ x: (from.x + to.x) / 2, y: from.y }, keys)
  pointer.move(to, keys)
  return { to, keys }
}

it(`a drop leaves the board the old code left, and undo and redo are exact, on ${BOARDS} made-up boards`, () => {
  const seen = { dropped: 0, joined: 0, copies: 0, groups: 0 }
  for (let seed = 1; seed <= BOARDS; seed += 1) {
    const t = tools(seed)
    store().reset()
    const ids = makeBoard(t)
    history.clear()
    const start = structuredClone(store().shapes)
    const pointer = mountPointer(useInteraction)
    const drag = startDrag(t, pointer, ids)
    const held = store().shapes
    const dropped = [...store().selectedIds]
    if (drag) pointer.release(drag.to, drag.keys)
    pointer.unmount()
    if (!history.canUndo()) continue

    const landed = store().shapes
    useCanvasStore.setState({ shapes: held })
    if (drag.keys.altKey) adoptDroppedShapes(dropped)
    else commitMoveDrag(dropped)
    expect(landed, `seed ${seed}: the drop`).toEqual(store().shapes)
    useCanvasStore.setState({ shapes: landed })

    history.undo()
    expect(store().shapes, `seed ${seed}: undo`).toEqual(start)
    history.redo()
    expect(store().shapes, `seed ${seed}: redo`).toEqual(landed)

    const changed = dropped.filter((id) => held[id].parentId !== landed[id].parentId)
    seen.dropped += 1
    if (changed.length) seen.joined += 1
    if (drag.keys.altKey) seen.copies += 1
    if (changed.some((id) => isGroup(landed[id]))) seen.groups += 1
  }
  // The made-up boards must really hold the cases this test is about.
  expect(seen.dropped).toBeGreaterThan(1000)
  expect(seen.joined).toBeGreaterThan(300)
  expect(seen.copies).toBeGreaterThan(200)
  // Groups that hold a frame used to "join" it. Those no longer count, so fewer groups change frame.
  expect(seen.groups).toBeGreaterThan(25)
}, 60_000)
