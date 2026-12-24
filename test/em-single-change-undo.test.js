/**
 * One change from Em, sent on its own (create, update, or one operation on
 * existing items), is one undo step, and that undo is exact.
 *
 * Each case makes up a board and one change. After the change, one undo must
 * put the board back exactly as it was: every item, the selection and the
 * open group. One redo must bring the change back exactly. A change that
 * alters nothing must leave nothing to undo.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { history } from '../src/canvas-engine/core/history.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { executeEmCanvasAction } from '../src/services/museCanvasActionExecutor.js'

const CASES = 600

/** A small seeded random source, so every run makes up the same cases. */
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

/** A board with frames, items inside them, loose notes, a joined arrow and a picture. */
function makeBoard({ int, pick, chance }) {
  const shapes = [{ id: 'f1', type: 'frame', x: int(0, 300), y: int(0, 300), w: 500, h: 400, props: { label: 'F' } }]
  if (chance(0.5)) shapes.push({ id: 'f2', type: 'frame', x: 900, y: int(0, 300), w: 400, h: 300, props: { label: 'G', ...(chance(0.5) ? { layout: 'column' } : {}) } })
  const count = int(2, 6)
  for (let i = 0; i < count; i += 1) {
    const host = chance(0.4) ? pick(shapes.filter((s) => s.type === 'frame')).id : null
    shapes.push({
      id: `n${i}`,
      type: pick(['note', 'note', 'text', 'geo']),
      x: int(-200, 1200),
      y: int(-200, 900),
      w: int(60, 300),
      h: int(40, 300),
      ...(host ? { parentId: host } : {}),
      props: { content: pick(['words', 'A longer line of words that needs more room than a small note has']), ...(chance(0.5) ? { variant: pick(['sticky', 'card']) } : {}) },
    })
  }
  if (chance(0.6)) shapes.push({ id: 'ar0', type: 'arrow', x: 0, y: 0, w: 10, h: 10, props: { startBinding: { shapeId: 'n0' }, endBinding: { shapeId: 'n1' }, start: { x: 0, y: 0 }, end: { x: 100, y: 100 }, routing: 'elbow' } })
  if (chance(0.4)) shapes.push({ id: 'img0', type: 'image', x: 50, y: 700, w: 100, h: 100, props: { src: '/api/assets/a.png' } })
  return shapes
}

/** One change, as the older tools send it: [action, params]. */
function makeChange({ int, pick, chance }, ids) {
  const anyId = () => (chance(0.93) ? pick(ids) : 'ghost')
  const some = () => [...new Set(Array.from({ length: int(0, 4) }, anyId))]
  const kind = pick(['create', 'update', 'update', 'move', 'move', 'delete', 'align', 'distribute', 'layout', 'style', 'style'])
  if (kind === 'create') {
    const type = pick(['note', 'text', 'frame', 'geo', 'arrow', 'line', 'mindnode'])
    const config = { x: int(0, 900), y: int(0, 900), ...(chance(0.5) ? { content: 'New' } : {}), ...(chance(0.3) ? { parentId: anyId() } : {}), ...(chance(0.2) ? { id: pick(['mine-1', 'n0']) } : {}) }
    if (type === 'arrow') Object.assign(config, { from: anyId(), to: anyId() })
    if (type === 'line') config.points = Array.from({ length: int(0, 3) }, () => ({ x: int(0, 500), y: int(0, 500) }))
    return ['create', { type, config }]
  }
  if (kind === 'update') {
    const words = { x: () => int(-300, 900), y: () => int(-300, 900), w: () => int(40, 500), parentId: () => pick([...ids, null]), content: () => 'Rewritten', color: () => pick(['blue', 'red']), fontSize: () => pick([12, 36]), nonsense: () => 1 }
    const config = {}
    for (let i = int(0, 3); i > 0; i -= 1) { const word = pick(Object.keys(words)); config[word] = words[word]() }
    return ['update', { id: anyId(), config }]
  }
  const params = {}
  if (kind === 'move') Object.assign(params, pick([{ dx: int(-300, 300), dy: int(-300, 300) }, { x: int(0, 900), y: int(0, 900) }, { toX: int(0, 900) }, {}]))
  if (kind === 'align') params.alignment = pick(['left', 'right', 'top', 'bottom', 'center', 'middle'])
  if (kind === 'distribute') Object.assign(params, { axis: pick(['horizontal', 'vertical']), ...(chance(0.5) ? { spacing: int(0, 80) } : {}) })
  if (kind === 'layout') Object.assign(params, { layout: pick(['grid', 'row', 'column']), ...(chance(0.5) ? { columns: int(1, 4) } : {}), ...(chance(0.5) ? { gap: int(0, 60) } : {}) })
  if (kind === 'style') Object.assign(params, pick([{ color: 'blue' }, { fill: 'emphasis' }, { fontSize: 36 }, { parentId: pick([...ids, null]) }, { w: int(40, 500) }, { nonsense: 1 }, {}]))
  return ['manipulate', { operation: kind, targets: some(), params }]
}

/** Everything undo must put back, with the items in a fixed order. */
function boardNow() {
  const { shapes, selectedIds, activeGroupId } = useCanvasStore.getState()
  const inOrder = Object.fromEntries(Object.keys(shapes).sort().map((id) => [id, shapes[id]]))
  return JSON.parse(JSON.stringify({ shapes: inOrder, selected: [...selectedIds].sort(), group: activeGroupId ?? null }))
}

describe('one change from Em on its own', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  it('is one undo step: undo puts the board back exactly, redo brings the change back exactly', async () => {
    let changed = 0
    for (let seed = 1; seed <= CASES; seed += 1) {
      const t = tools(seed)
      const store = useCanvasStore.getState()
      store.reset()
      const shapes = makeBoard(t)
      for (const shape of shapes) store.addShape(structuredClone(shape))
      const ids = shapes.map((shape) => shape.id)
      store.setSelection(ids.filter(() => t.chance(0.25)))
      history.clear()
      const [action, params] = makeChange(t, ids)
      const where = `case ${seed}: ${action} ${JSON.stringify(params)}`

      const before = boardNow()
      const answer = await executeEmCanvasAction(createCanvasAdapter(null), action, structuredClone(params))
      const after = boardNow()
      const steps = history.stack.length
      expect(steps, `${where}: at most one undo step`).toBeLessThanOrEqual(1)
      expect(steps === 1, `${where}: there is an undo step exactly when the board changed`).toBe(JSON.stringify(after) !== JSON.stringify(before))
      if (answer.undo) expect(answer.undo.available, `${where}: the answer says whether it can be undone`).toBe(steps === 1)
      if (!steps) continue
      changed += 1
      history.undo()
      expect(boardNow(), `${where}: after undo`).toEqual(before)
      history.redo()
      expect(boardNow(), `${where}: after redo`).toEqual(after)
    }
    // The cases must mostly be real changes, or this proves little.
    expect(changed).toBeGreaterThan(CASES / 2)
  }, 120_000)
})
