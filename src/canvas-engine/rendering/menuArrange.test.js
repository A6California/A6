/**
 * Align and distribute: one board rule, two doors.
 *
 * The person's door is the context menu (contextMenuActions.js). Em's door is
 * a batch step (the board engine). Both must leave the same board.
 *
 * The plain tests come first. After them, made-up boards hold the rule in two
 * ways. With a frame or a group selected, the menu does exactly what Em's step
 * does. With only items that hold nothing selected, the menu does exactly what
 * it did before it used the shared rule (menuBeforeTheRule, a frozen copy).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter.js'
import { alignShapes, distributeShapes } from '../layout/arrangeShapes.js'
import { batchAction } from '../../services/canvas-actions/batchActions.js'
import { withEmWrite } from '../ai/lessonLog.js'
import { alignSelectedShapes, distributeSelectedShapes } from './contextMenuActions.js'

vi.mock('../ai/lessonLog.js', async (original) => {
  const real = await original()
  return { ...real, withEmWrite: vi.fn(real.withEmWrite) }
})

const store = () => useCanvasStore.getState()
const plain = (value) => structuredClone(value)
const facts = () => plain({ shapes: store().shapes, selectedIds: [...store().selectedIds], activeGroupId: store().activeGroupId })
const place = (id) => [store().shapes[id].x, store().shapes[id].y]

const note = (id, x, y, parentId = null) => store().addShape({ id, type: 'note', x, y, w: 100, h: 100, parentId, props: { content: id } })
const frame = (id, x, y, w = 400) => store().addShape({ id, type: 'frame', x, y, w, h: 300, props: { label: id } })
const arrow = (id, from, to) => store().addShape({ id, type: 'arrow', x: 0, y: 0, w: 10, h: 10, props: { startBinding: { shapeId: from }, endBinding: { shapeId: to } } })

describe('align and distribute from the menu', () => {
  beforeEach(() => {
    store().reset()
    history.clear()
    withEmWrite.mockClear()
  })

  it('a frame lined up with a note brings the note inside it along', () => {
    note('outside', 0, 0)
    frame('f', 500, 200)
    note('inside', 540, 260, 'f')
    expect(alignSelectedShapes(['outside', 'f'], store(), 'left')).toBe(true)
    expect(place('f')).toEqual([0, 200])
    expect(place('inside')).toEqual([40, 260])
  })

  it('three frames spaced out each bring what they hold', () => {
    frame('a', 0, 0, 100)
    frame('b', 120, 0, 100)
    frame('c', 500, 0, 100)
    note('inB', 130, 20, 'b')
    note('inC', 510, 20, 'c')
    expect(distributeSelectedShapes(['a', 'b', 'c'], store(), 'horizontal')).toBe(true)
    expect(place('b')).toEqual([250, 0])
    expect(place('inB')).toEqual([260, 20])
    expect(place('inC')).toEqual([510, 20])
  })

  it('a group brings its items along, once', () => {
    note('outside', 0, 0)
    note('a', 500, 200)
    note('b', 700, 200)
    store().groupShapes(['a', 'b'], { id: 'g' })
    const { x } = store().shapes.g
    alignSelectedShapes(['outside', 'g'], store(), 'left')
    expect(place('a')).toEqual([500 - x, 200])
    expect(place('b')).toEqual([700 - x, 200])
  })

  it('undo puts everything back, with an arrow attached to a moved note, and redo brings it all on again', () => {
    note('outside', 0, 0)
    frame('f', 500, 200)
    note('inside', 540, 260, 'f')
    note('free', 900, 700)
    arrow('link', 'outside', 'free')
    history.clear()
    const before = facts()
    alignSelectedShapes(['outside', 'f', 'free'], store(), 'left')
    const after = facts()
    expect(after.shapes.link).not.toEqual(before.shapes.link)
    expect(history.stack.map((step) => step.label)).toEqual(['Align left'])
    history.undo()
    expect(facts()).toEqual(before)
    history.redo()
    expect(facts()).toEqual(after)
  })

  it('the selection stays as the person has it, after the action and after undo and redo', () => {
    note('a', 0, 0)
    note('b', 300, 200)
    note('c', 900, 0)
    store().setSelection(['a', 'b', 'c'])
    distributeSelectedShapes(['a', 'b', 'c'], store(), 'horizontal')
    expect([...store().selectedIds]).toEqual(['a', 'b', 'c'])
    expect(history.stack.at(-1).label).toBe('Distribute horizontal')
    store().setSelection(['c'])
    history.undo()
    expect([...store().selectedIds]).toEqual(['c'])
    history.redo()
    expect([...store().selectedIds]).toEqual(['c'])
  })

  // Some changes leave no undo step of their own: writing in the notes pane, an
  // arrow's label, a picture's final address. Undoing the align must not take them back.
  it('undo keeps what happened to the moved items afterwards: writing, and an arrow\'s label', () => {
    note('a', 0, 0)
    note('b', 300, 120)
    arrow('link', 'a', 'b')
    alignSelectedShapes(['a', 'b'], store(), 'left')
    store().updateShape('b', { props: { ...store().shapes.b.props, content: 'an hour of writing' } })
    store().updateShape('link', { props: { ...store().shapes.link.props, label: 'leads to' } })
    history.undo()
    expect(place('b')).toEqual([300, 120])
    expect(store().shapes.b.props.content).toBe('an hour of writing')
    expect(store().shapes.link.props.label).toBe('leads to')
    history.redo()
    expect(place('b')).toEqual([0, 120])
    expect(store().shapes.b.props.content).toBe('an hour of writing')
    expect(store().shapes.link.props.label).toBe('leads to')
  })

  it('undo does not bring back an item that was removed afterwards', () => {
    note('a', 0, 0)
    note('b', 300, 120)
    alignSelectedShapes(['a', 'b'], store(), 'left')
    store().deleteShape('b')
    history.undo()
    expect(store().shapes.b).toBeUndefined()
    history.redo()
    expect(store().shapes.b).toBeUndefined()
  })

  it('counts as the person\'s write, not Em\'s', () => {
    note('a', 0, 0)
    note('b', 300, 200)
    alignSelectedShapes(['a', 'b'], store(), 'top')
    history.undo()
    history.redo()
    expect(withEmWrite).not.toHaveBeenCalled()
  })
})

// ── Made-up boards ────────────────────────────────────────────────────────────

const CASES = 1500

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
  const some = (list, count) => {
    const left = [...list]
    const out = []
    while (left.length && out.length < count) out.push(...left.splice(int(0, left.length - 1), 1))
    return out
  }
  return { int, pick, chance, some }
}

/** Put a made-up board in the store: loose items, frames in frames, groups in groups and in frames, arrows, a second page. */
function seedBoard(t) {
  store().reset()
  const at = () => ({ x: t.int(-800, 5000) + (t.chance(0.1) ? 0.5 : 0), y: t.int(-800, 5000) })
  const add = (id, type, parentId, size, props = {}) => store().addShape({ id, type, ...at(), ...size, parentId, locked: t.chance(0.06), props })
  const item = (id, parentId = null) => add(id, t.pick(['note', 'note', 'text', 'image']), parentId, { w: t.pick([200, 320]), h: t.pick([140, 200]) }, { content: id })
  const host = (id, parentId = null) => add(id, 'frame', parentId, { w: 900, h: 600 }, { label: id })
  const items = (prefix, lo, hi, parentId) => Array.from({ length: t.int(lo, hi) }, (_, i) => item(`${prefix}${i}`, parentId))

  const loose = items('n', 3, 6)
  const all = [...loose]
  for (let f = 0; f < t.int(1, 3); f += 1) {
    const id = host(`f${f}`)
    const inside = items(`f${f}k`, 0, 3, id)
    if (inside.length >= 2 && t.chance(0.4)) store().groupShapes(t.some(inside, 2), { id: `f${f}g` })
    if (t.chance(0.4)) inside.push(...items(`f${f}in`, 0, 2, host(`f${f}inner`, id)))
    all.push(...inside)
  }
  if (t.chance(0.6)) store().groupShapes(t.some([...loose, ...(t.chance(0.4) ? ['f0'] : [])], t.int(2, 3)), { id: 'g0' })
  if (store().shapes.g0 && t.chance(0.3)) store().groupShapes(['g0', loose.find((id) => !store().shapes[id].parentId) ?? 'f0'], { id: 'g1' })
  for (let i = 0; i < t.int(0, 3); i += 1) arrow(`a${i}`, ...t.some(t.chance(0.2) ? [...all, 'f0'] : all, 2))
  if (t.chance(0.2)) store().addShape({ id: 'loose-arrow', type: 'arrow', ...at(), w: 100, h: 80, props: { startX: 0, startY: 0, endX: 100, endY: 80 } })
  if (t.chance(0.2)) {
    const pageId = store().addPage('Other')
    store().setCurrentPage('page-1')
    store().addShape({ id: 'elsewhere', type: 'frame', pageId, x: 10, y: 10, w: 900, h: 600, props: {} })
    store().addShape({ id: 'elsewhere-item', type: 'note', pageId, parentId: 'elsewhere', x: 40, y: 40, w: 200, h: 200, props: {} })
  }
  store().setSelection([])
}

const isHolder = (id) => ['frame', 'group'].includes(store().shapes[id].type)
const pageIds = () => store().getCurrentPageShapes().map((shape) => shape.id)

/** What the person asks for: align one of six ways, or distribute along an axis. */
function madeUpAsk(t, ids) {
  if (ids.length < 3 || t.chance(0.6)) return { operation: 'align', ids, params: { alignment: t.pick(['left', 'right', 'center', 'top', 'bottom', 'middle']) } }
  return { operation: 'distribute', ids, params: { axis: t.pick(['horizontal', 'vertical']) } }
}

function menuNow({ operation, ids, params }) {
  if (operation === 'align') return alignSelectedShapes(ids, store(), params.alignment)
  return distributeSelectedShapes(ids, store(), params.axis)
}

/** The menu's own code before it used the shared rule. Frozen: do not change it. */
function menuBeforeTheRule({ operation, ids, params }) {
  const prev = ids.map((id) => {
    const s = store().shapes[id]
    return s ? { id, x: s.x, y: s.y } : null
  }).filter(Boolean)
  const run = operation === 'align'
    ? (ed) => alignShapes(ed, ids, params.alignment)
    : (ed) => distributeShapes(ed, ids, params.axis)
  history.execute({
    label: operation,
    apply: () => run(createCanvasAdapter(null)),
    revert: () => {
      for (const p of prev) store().updateShape(p.id, { x: p.x, y: p.y })
    },
  })
}

/** The same made-up board, before each side acts on it. */
function startAgain(board) {
  useCanvasStore.setState({ ...plain(board), selectedIds: new Set(board.selectedIds) })
  history.clear()
}

/** The menu acts, then undo and redo: each must be exact, and the selection must not move. Returns the board it left. */
function menuThereAndBack(ask, start, where) {
  expect(menuNow(ask), where).toBe(true)
  const after = facts()
  expect(after.selectedIds, where).toEqual(start.selectedIds)
  history.undo()
  expect(facts(), `undo, ${where}`).toEqual(start)
  history.redo()
  expect(facts(), `redo, ${where}`).toEqual(after)
  return after
}

describe(`align and distribute on ${CASES} made-up boards`, () => {
  it('with a frame or a group selected, the menu leaves the board Em\'s step leaves', async () => {
    let carried = 0
    for (let seed = 1; seed <= CASES; seed += 1) {
      const t = tools(seed)
      seedBoard(t)
      const holders = t.some(pageIds().filter(isHolder), t.int(1, 3))
      const others = t.some(pageIds().filter((id) => !holders.includes(id)), t.int(1, 3))
      const ask = madeUpAsk(t, t.some([...holders, ...others], 6))
      store().setSelection(ask.ids)
      const start = facts()
      const where = `seed ${seed}: ${JSON.stringify(ask)}`

      startAgain(start)
      const person = menuThereAndBack(ask, start, where)
      startAgain(start)
      const step = { id: 's', actionType: 'manipulate', params: { operation: ask.operation, targets: ask.ids, params: ask.params } }
      const receipt = await batchAction(createCanvasAdapter(null), { batch: { id: 'tx', operations: [step] } })
      // Em's step says so when locks left it nothing to do; the menu just leaves the board as it is.
      expect(receipt.errors.filter((error) => !error.startsWith('Locked, so left alone')), where).toEqual([])
      expect(person.shapes, where).toEqual(facts().shapes)

      if (Object.keys(start.shapes).some((id) => !ask.ids.includes(id) && start.shapes[id].type !== 'arrow' && start.shapes[id].type !== 'group' && start.shapes[id].x !== person.shapes[id].x)) carried += 1
    }
    // The cases must be worth something: many carry an item that was not selected.
    expect(carried).toBeGreaterThan(CASES / 5)
  }, 120_000)

  it('with only items that hold nothing selected, the menu leaves the board it left before', () => {
    let changed = 0
    for (let seed = 1; seed <= CASES; seed += 1) {
      const t = tools(seed)
      seedBoard(t)
      const ask = madeUpAsk(t, t.some(pageIds().filter((id) => !isHolder(id)), t.int(2, 6)))
      store().setSelection(ask.ids)
      const start = facts()
      const where = `seed ${seed}: ${JSON.stringify(ask)}`

      startAgain(start)
      const now = menuThereAndBack(ask, start, where)
      startAgain(start)
      menuBeforeTheRule(ask)
      expect(now, where).toEqual(facts())
      if (JSON.stringify(now) !== JSON.stringify(start)) changed += 1
    }
    expect(changed).toBeGreaterThan(CASES / 2)
  }, 120_000)
})
