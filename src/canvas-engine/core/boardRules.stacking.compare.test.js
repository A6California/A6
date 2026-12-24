/**
 * The stacking and page-delete rules in board core against the store's own
 * code from before they moved there.
 *
 * The functions under "frozen" are the old store actions, word for word, with
 * the store's set and get passed in. They are the yardstick: do not tidy them.
 * Both sides run on the same made-up boards and must leave the same shapes,
 * in the same order. So must the way the window calls each rule: the menu
 * through applyBoardRule, page delete through the store.
 */
import { describe, expect, it } from 'vitest'
import { applyPageDelete, shapesBroughtForward, shapesSentBackward, shapesSentToBack } from './boardRules.js'
import { useCanvasStore } from './store.js'
import { withFrameDescendants } from './zOrder.js'

const BOARDS = 2000

// ── Frozen: the store actions before the move ─────────────────────────────────

const frozen = (set, get) => ({
  deletePage(pageId) {
    const { pages, shapes, currentPageId } = get()
    const pageIds = Object.keys(pages)
    if (pageIds.length <= 1) return
    const nextPages = { ...pages }
    delete nextPages[pageId]
    const nextShapes = { ...shapes }
    Object.keys(nextShapes).forEach(id => {
      if (nextShapes[id].pageId === pageId) delete nextShapes[id]
    })
    const newCurrentPageId = currentPageId === pageId
      ? Object.keys(nextPages)[0]
      : currentPageId
    set({ pages: nextPages, shapes: nextShapes, currentPageId: newCurrentPageId })
  },

  bringForward(ids) {
    set(state => {
      const pageId = state.currentPageId
      const pageShapes = Object.values(state.shapes).filter(s => s.pageId === pageId)
      const sorted = [...pageShapes].sort((a, b) => a.zIndex - b.zIndex)
      const idSet = new Set(ids)
      // For each selected shape, swap zIndex with the next shape above it
      const next = { ...state.shapes }
      for (const shape of [...sorted].reverse()) {
        if (!idSet.has(shape.id)) continue
        const above = sorted.find(s => s.zIndex > shape.zIndex && !idSet.has(s.id))
        if (above) {
          next[shape.id] = { ...next[shape.id], zIndex: above.zIndex }
          next[above.id] = { ...next[above.id], zIndex: shape.zIndex }
        }
      }
      return { shapes: next }
    })
  },

  sendBackward(ids) {
    set(state => {
      const pageId = state.currentPageId
      const pageShapes = Object.values(state.shapes).filter(s => s.pageId === pageId)
      const sorted = [...pageShapes].sort((a, b) => a.zIndex - b.zIndex)
      const idSet = new Set(ids)
      const next = { ...state.shapes }
      for (const shape of sorted) {
        if (!idSet.has(shape.id)) continue
        const below = [...sorted].reverse().find(s => s.zIndex < shape.zIndex && !idSet.has(s.id))
        if (below) {
          next[shape.id] = { ...next[shape.id], zIndex: below.zIndex }
          next[below.id] = { ...next[below.id], zIndex: shape.zIndex }
        }
      }
      return { shapes: next }
    })
  },

  sendToBack(ids) {
    set(state => {
      const pageId = state.currentPageId
      const pageShapes = Object.values(state.shapes).filter(s => s.pageId === pageId)
      const minZ = pageShapes.reduce((m, s) => Math.min(m, s.zIndex), Infinity)
      const toLower = withFrameDescendants(state.shapes, ids)
      const next = { ...state.shapes }
      let z = minZ - toLower.length
      for (const id of toLower) {
        if (next[id]) next[id] = { ...next[id], zIndex: z++ }
      }
      return { shapes: next }
    })
  },
})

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

/** Two pages (now and then one) of items, frames and groups, often nested, with many equal zIndex values. */
function madeUpBoard(rnd) {
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1))
  const pick = (list) => list[int(0, list.length - 1)]
  const pages = rnd() < 0.1 ? ['p1'] : ['p1', 'p2']
  const shapes = {}
  const containers = []
  for (let i = 0, n = int(0, 14); i < n; i += 1) {
    const type = pick(['note', 'note', 'text', 'arrow', 'frame', 'group'])
    const parent = containers.length && rnd() < 0.6 ? shapes[pick(containers)] : null
    const id = `${type}${i}`
    const pageId = parent && rnd() < 0.95 ? parent.pageId : pick(pages)
    shapes[id] = { id, type, pageId, parentId: parent?.id ?? null, x: i, y: i, w: 10, h: 10, props: {}, meta: {} }
    // Few values, so ties are common. A rare shape has none, as in old saves.
    if (rnd() > 0.02) shapes[id].zIndex = rnd() < 0.15 ? int(-2, 6) + 0.5 : int(-2, 6)
    if (type === 'frame' || type === 'group') containers.push(id)
  }
  const known = Object.keys(shapes)
  const ids = Array.from({ length: pick([0, 1, 1, 2, 3, 5]) }, () => (known.length && rnd() < 0.9 ? pick(known) : 'gone'))
  return {
    state: { pages: Object.fromEntries(pages.map(id => [id, { id, name: id }])), currentPageId: pick(pages), shapes },
    ids: rnd() < 0.02 ? undefined : ids,
    pageId: rnd() < 0.05 ? 'gone' : pick(pages),
  }
}

/** Run an old action on a state and return the state it leaves. */
function afterFrozen(state, action, arg) {
  let current = state
  const set = (change) => { current = { ...current, ...(typeof change === 'function' ? change(current) : change) } }
  frozen(set, () => current)[action](arg)
  return current
}

/** Text that shows key order and tells undefined, NaN and Infinity apart. */
const exact = (value) => JSON.stringify(value, (_, v) => (v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? `<${v}>` : v))

const withShapes = (rule) => (state, ids) => ({ ...state, shapes: rule(state, ids) })
const RULES = {
  bringForward: withShapes(shapesBroughtForward),
  sendBackward: withShapes(shapesSentBackward),
  sendToBack: withShapes(shapesSentToBack),
  deletePage: (state, pageId) => ({ ...state, ...applyPageDelete(state, pageId) }),
}

const fromMenu = (rule) => (ids) => useCanvasStore.getState().applyBoardRule('Restack', board => ({ shapes: rule(board, ids) }))
const IN_THE_WINDOW = {
  bringForward: fromMenu(shapesBroughtForward),
  sendBackward: fromMenu(shapesSentBackward),
  sendToBack: fromMenu(shapesSentToBack),
  deletePage: (pageId) => useCanvasStore.getState().deletePage(pageId),
}

describe('stacking and page-delete rules match the store code they came from', () => {
  it.each(Object.keys(RULES))(`%s leaves the same board on ${BOARDS} made-up boards`, (action) => {
    let changed = 0
    const differ = []
    for (let seed = 1; seed <= BOARDS; seed += 1) {
      const { state, ids, pageId } = madeUpBoard(mulberry32(seed))
      const arg = action === 'deletePage' ? pageId : ids
      const before = exact(state)
      const old = afterFrozen(state, action, arg)
      const now = RULES[action](state, arg)
      useCanvasStore.setState(state)
      IN_THE_WINDOW[action](arg)
      const { pages, currentPageId, shapes } = useCanvasStore.getState()
      const same = exact(now) === exact(old) && exact({ pages, currentPageId, shapes }) === exact(old)
      if (!same) differ.push(seed)
      else expect(now).toEqual(old)
      if (exact(old) !== before) changed += 1
      expect(exact(state), `seed ${seed} changed the board it was given`).toBe(before)
    }
    expect(differ).toEqual([])
    // The comparison means nothing if the action rarely does anything.
    expect(changed).toBeGreaterThan(BOARDS / 4)
  })
})
