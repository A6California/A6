/**
 * Bring to front, bring forward, send backward, send to back, lock and unlock
 * from the right-click menu: each is one undo step.
 *
 * The plain tests come first. After them, made-up boards hold two things: the
 * board right after each menu action is the board the menu left before it had
 * undo, and undo and redo are exact.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import { shapesBroughtForward, shapesBroughtToFront, shapesSentBackward, shapesSentToBack } from '../core/boardRules.js'
import { createShapeMenuActions, deriveShapeContextState } from './contextMenuActions.js'

const store = () => useCanvasStore.getState()
const labels = () => history.stack.map((step) => step.label)
const z = (id) => store().shapes[id].zIndex
const locks = (...ids) => ids.map((id) => store().shapes[id].locked)

/** Everything on the board and what the person has selected. */
const facts = () => {
  const { shapes, pages, currentPageId, selectedIds, activeGroupId } = store()
  return structuredClone({ shapes, pages, currentPageId, selectedIds: [...selectedIds], activeGroupId })
}

/** Text that shows key order and tells undefined, NaN and Infinity apart. */
const exact = (value) => JSON.stringify(value, (_, v) => (v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? `<${v}>` : v))

/** Click one item of the menu, opened on `ids`. */
function clickMenu(item, ids) {
  const onClose = vi.fn()
  const state = deriveShapeContextState(store().shapes, ids)
  const actions = createShapeMenuActions({ selectedIds: ids, state, store: store(), x: 0, y: 0, onClose })
  const click = { ...actions.layer, onBringToFront: actions.onBringToFront }[item]
  click()
  expect(onClose).toHaveBeenCalledTimes(1)
}

const STACKING = [
  ['onBringToFront', 'Bring to front', shapesBroughtToFront],
  ['onBringForward', 'Bring forward', shapesBroughtForward],
  ['onSendBackward', 'Send backward', shapesSentBackward],
  ['onSendToBack', 'Send to back', shapesSentToBack],
]

const add = (id, type, zIndex, more = {}) => store().addShape({ id, type, zIndex, x: 0, y: 0, w: 100, h: 100, props: { content: id }, ...more })

/** Loose notes, a locked note, a frame and a group with contents, and a second page. */
function fullBoard() {
  add('low', 'note', 1)
  add('plan', 'frame', 2, { w: 400, h: 300 })
  add('in-plan', 'note', 3, { parentId: 'plan' })
  add('a', 'note', 4, { x: 500 })
  add('b', 'note', 5, { x: 700 })
  add('fixed', 'note', 6, { locked: true })
  add('middle', 'note', 7)
  add('high', 'note', 8)
  store().groupShapes(['a', 'b'], { id: 'pair' })
  const other = store().addPage('Other')
  add('elsewhere', 'note', 50, { pageId: other })
  store().setCurrentPage('page-1')
  history.clear()
}

/** Undo and redo, twice: each must put the whole board exactly where it was. */
function thereAndBackTwice(before, after, where = '') {
  for (let round = 1; round <= 2; round += 1) {
    history.undo()
    expect(facts(), `undo ${round} ${where}`).toEqual(before)
    history.redo()
    expect(facts(), `redo ${round} ${where}`).toEqual(after)
  }
}

beforeEach(() => {
  store().reset()
  history.clear()
})

describe('stacking and lock from the menu', () => {
  const SELECTIONS = {
    'a note': ['middle'],
    'a frame with a note in it': ['plan'],
    'a group': ['pair'],
    'a note, a frame and a locked note': ['middle', 'plan', 'fixed'],
  }

  for (const [selection, ids] of Object.entries(SELECTIONS)) {
    it.each([...STACKING, ['onLock', 'Lock']])(`%s on ${selection} is one undo step, and undo and redo are exact`, (item, label) => {
      fullBoard()
      store().setSelection(ids)
      const before = facts()
      clickMenu(item, ids)
      const after = facts()
      expect(after.shapes).not.toEqual(before.shapes)
      expect(after.shapes.elsewhere).toEqual(before.shapes.elsewhere)
      expect(labels()).toEqual([label])
      thereAndBackTwice(before, after)
    })
  }

  it('the step for a locked item is called Unlock', () => {
    fullBoard()
    const before = facts()
    clickMenu('onLock', ['fixed'])
    expect(locks('fixed')).toEqual([false])
    expect(labels()).toEqual(['Unlock'])
    thereAndBackTwice(before, facts())
  })

  it('a mixed selection flips each item, and one undo flips them all back', () => {
    fullBoard()
    clickMenu('onLock', ['middle', 'fixed', 'high'])
    expect(locks('middle', 'fixed', 'high')).toEqual([true, false, true])
    expect(labels()).toEqual(['Lock'])
    history.undo()
    expect(locks('middle', 'fixed', 'high')).toEqual([false, true, false])
  })

  it('locking an image that is being cropped still ends the cropping', () => {
    add('photo', 'image', 1)
    store().setSelection(['photo'])
    store().setImageFramingShapeId('photo')
    clickMenu('onLock', ['photo'])
    expect(store().imageFramingShapeId).toBe(null)
  })

  it('undo and redo leave the selection as the person has it now', () => {
    fullBoard()
    store().setSelection(['middle'])
    clickMenu('onSendToBack', ['middle'])
    store().setSelection(['high'])
    history.undo()
    expect([...store().selectedIds]).toEqual(['high'])
    history.redo()
    expect([...store().selectedIds]).toEqual(['high'])
  })

  it.each([
    ['onBringForward', ['high'], 'the top item'],
    ['onSendBackward', ['low'], 'the bottom item'],
    ...[...STACKING, ['onLock']].flatMap(([item]) => [[item, [], 'nothing'], [item, ['gone'], 'an item that is gone']]),
  ])('%s on %j (%s) changes nothing and adds no undo step', (item, ids) => {
    fullBoard()
    const before = facts()
    clickMenu(item, ids)
    expect(facts()).toEqual(before)
    expect(labels()).toEqual([])
  })

  // Some changes leave no undo step of their own. Undoing a menu action must not take them back.
  it('undo keeps writing done afterwards, in the item and in the one it swapped places with', () => {
    const add = (id, type, zIndex) => store().addShape({ id, type, x: 0, y: 0, w: 200, h: 200, zIndex, props: { content: '' } })
    add('note', 'note', 1)
    add('doc', 'document', 2)
    clickMenu('onBringForward', ['note'])
    expect(z('note')).toBeGreaterThan(z('doc'))
    const write = (id, content) => store().updateShape(id, { props: { ...store().shapes[id].props, content } })
    write('doc', '<p>an hour of writing</p>')
    write('note', 'a new thought')
    history.undo()
    expect(z('note')).toBeLessThan(z('doc'))
    expect([store().shapes.doc.props.content, store().shapes.note.props.content]).toEqual(['<p>an hour of writing</p>', 'a new thought'])
    history.redo()
    expect(z('note')).toBeGreaterThan(z('doc'))
    expect([store().shapes.doc.props.content, store().shapes.note.props.content]).toEqual(['<p>an hour of writing</p>', 'a new thought'])
  })

  it('undo of a lock keeps a picture\'s final address and description that landed afterwards', () => {
    store().addShape({ id: 'pic', type: 'image', x: 0, y: 0, w: 200, h: 200, props: { src: 'blob:temporary' } })
    clickMenu('onLock', ['pic'])
    store().updateShape('pic', { props: { src: '/assets/final.png' }, meta: { visualSummary: 'a red kite' } })
    history.undo()
    expect(store().shapes.pic).toMatchObject({ locked: false, props: { src: '/assets/final.png' }, meta: { visualSummary: 'a red kite' } })
  })

  it('undo does not bring back an item whose page was deleted afterwards', () => {
    const second = store().addPage('Second')
    store().addShape({ id: 'far', type: 'note', pageId: second, x: 0, y: 0, w: 100, h: 100, props: { content: '' } })
    store().setCurrentPage(second)
    clickMenu('onLock', ['far'])
    store().deletePage(second)
    history.undo()
    expect(store().shapes.far).toBeUndefined()
  })

  it('bring to front on the top item still raises its number, as it always has, so that is a step', () => {
    add('plan', 'frame', 1, { w: 400, h: 300 })
    add('idea', 'note', 2, { parentId: 'plan' })
    clickMenu('onLock', ['idea'])
    clickMenu('onBringToFront', ['plan'])
    expect([z('plan'), z('idea')]).toEqual([3, 4])
    expect(labels()).toEqual(['Lock', 'Bring to front'])
    // Without a step of its own, undoing the lock would put the note's old
    // number back under the frame's new one, and the frame would hide it.
    history.undo()
    history.undo()
    expect([z('plan'), z('idea')]).toEqual([1, 2])
  })
})

// ── Made-up boards ────────────────────────────────────────────────────────────

const BOARDS = 1500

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

/** One or two pages of items, frames and groups, often nested, some locked, with many equal zIndex values. */
function madeUpBoard(rnd) {
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1))
  const pick = (list) => list[int(0, list.length - 1)]
  const pages = rnd() < 0.3 ? ['p1'] : ['p1', 'p2']
  const currentPageId = pick(pages)
  const shapes = {}
  const containers = []
  for (let i = 0, n = int(1, 14); i < n; i += 1) {
    const type = pick(['note', 'note', 'text', 'image', 'arrow', 'frame', 'group'])
    const parent = containers.length && rnd() < 0.6 ? shapes[pick(containers)] : null
    const id = `${type}${i}`
    const pageId = parent?.pageId ?? (rnd() < 0.7 ? currentPageId : pick(pages))
    shapes[id] = { id, type, pageId, parentId: parent?.id ?? null, x: int(0, 900), y: int(0, 900), w: int(10, 300), h: int(10, 300), props: {}, meta: {} }
    if (rnd() > 0.05) shapes[id].locked = rnd() < 0.25
    // Few values, so ties are common. A rare shape has none, as in old saves.
    if (rnd() > 0.02) shapes[id].zIndex = rnd() < 0.15 ? int(-2, 6) + 0.5 : int(-2, 6)
    if (type === 'frame' || type === 'group') containers.push(id)
  }
  // The menu acts on the selection, which is always on the page in view.
  const left = Object.keys(shapes).filter((id) => shapes[id].pageId === currentPageId)
  const ids = []
  for (let n = pick([1, 1, 2, 3, 5]); n > 0 && left.length; n -= 1) ids.push(...left.splice(int(0, left.length - 1), 1))
  return { state: { pages: Object.fromEntries(pages.map((id) => [id, { id, name: id }])), currentPageId, shapes, activeGroupId: null }, ids }
}

function startWith({ state, ids }) {
  store().reset()
  useCanvasStore.setState({ ...structuredClone(state), selectedIds: new Set(ids) })
  history.clear()
}

/** What the menu's lock did before it had undo. Frozen: do not change it. */
function lockBeforeUndo(selectedIds, was) {
  for (const id of selectedIds) {
    const s = was.shapes[id]
    if (s) was.updateShape(id, { locked: !s.locked })
  }
}

/** What the menu's stacking did before it had undo: put the rule's shapes on the board. boardRules.stacking.compare.test.js holds the rules to the old code. */
const restackBeforeUndo = (rule, ids) => useCanvasStore.setState(state => ({ shapes: rule(state, ids) }))

const BEFORE_UNDO = Object.fromEntries([
  ...STACKING.map(([item, , rule]) => [item, (ids) => restackBeforeUndo(rule, ids)]),
  ['onLock', (ids) => lockBeforeUndo(ids, store())],
])

describe(`stacking and lock on ${BOARDS} made-up boards`, () => {
  it.each(Object.keys(BEFORE_UNDO))('%s leaves the board it left before it had undo, and undo and redo are exact', (item) => {
    let changed = 0
    for (let seed = 1; seed <= BOARDS; seed += 1) {
      const board = madeUpBoard(mulberry32(seed))
      const where = `seed ${seed}: ${JSON.stringify(board.ids)}`
      startWith(board)
      BEFORE_UNDO[item](board.ids)
      const old = facts()

      startWith(board)
      const start = facts()
      clickMenu(item, board.ids)
      const now = facts()
      expect(now, where).toEqual(old)
      expect(exact(now), `key order, ${where}`).toBe(exact(old))

      const different = exact(now) !== exact(start)
      expect(history.stack.length, `undo steps, ${where}`).toBe(different ? 1 : 0)
      if (!different) continue
      changed += 1
      thereAndBackTwice(start, now, where)
    }
    // The comparison means nothing if the action rarely does anything.
    expect(changed).toBeGreaterThan(BOARDS / 2)
  }, 60_000)
})
