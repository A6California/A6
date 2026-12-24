/**
 * The words the change_board specs are written in.
 *
 * A spec should read as: open a board, Em changes it, the board now looks
 * like this. Everything about how that happens (the bench page, the store
 * hook, compiling the change list, the executor hook) lives here, so a reader
 * can judge the expected outcome from the spec alone.
 *
 * The change list is compiled by the same code Em's turn runs
 * (server/agent-v2/tools/changeBoard.js) and applied through the real executor
 * hook on /canvas-bench. No model is called.
 */
import { expect as baseExpect } from '@playwright/test'
import { benchUrl } from './bench.js'
import { caretToEnd } from './keys.js'
import { proofPath } from './proof.js'
import { compileChanges, handler as changeBoardTool } from '../../../server/agent-v2/tools/changeBoard.js'
import { buildEditResult, editResultLines } from '../../../server/agent-v2/scene/editResult.js'

/** The part of the board Em plans against unless a spec says otherwise. */
const EM_VIEW = { x: 0, y: 0, w: 1280, h: 800 }

// ── Shapes a spec puts on the board ─────────────────────────────────────────

export const stickyNote = (id, text, x, y, { w = 200, h = 200, ...props } = {}) => ({
  id, type: 'note', x, y, w, h, props: { content: text, variant: 'sticky', color: 'yellow', ...props },
})

/** A card keeps the size it is given, so edges can be compared. */
export const card = (id, text, x, y, w, h) => ({
  id, type: 'note', x, y, w, h, props: { content: text, variant: 'card', color: 'white', fitPolicy: 'fixed' }, meta: { fitPolicy: 'fixed' },
})

export const frame = (id, label, x, y, { w = 480, h = 300 } = {}) => ({ id, type: 'frame', x, y, w, h, props: { label } })

export const mindMapNode = (id, text, parentId, order, x, y) => ({
  id, type: 'mindnode', x, y, w: 200, h: 44, props: { content: text }, meta: { mindmap: { mapId: 'proof-map', parentId, order, author: 'human' } },
})

/** Put a shape inside a frame. */
export const inFrame = (frameId, shape) => ({ ...shape, parentId: frameId })

// ── The board ───────────────────────────────────────────────────────────────

/** Open an empty board and put these shapes on it. */
export async function openBoard(page, shapes = []) {
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto(benchUrl('test=1'))
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.waitForFunction(() => typeof window.__executeEmAction === 'function', { timeout: 20_000 })
  await page.evaluate(() => window.__resetCanvas?.())
  await page.evaluate((list) => {
    const store = window.__canvasStore()
    for (const id of Object.keys(store.shapes)) store.deleteShape(id)
    for (const shape of list) store.addShape(shape)
  }, shapes)
  await page.waitForTimeout(400)
}

const textOf = (shape) => shape?.props?.content || ''

/** What is on the board right now, with the questions a spec asks of it. */
export async function readBoard(page) {
  const shapes = await page.evaluate(() => JSON.parse(JSON.stringify(window.__canvasStore().shapes)))
  const all = Object.values(shapes)
  return {
    all,
    has: (id) => Boolean(shapes[id]),
    shape: (id) => shapes[id],
    shapes: (ids) => ids.map((id) => shapes[id]),
    ofType: (type) => all.filter((s) => s.type === type),
    notes: () => all.filter((s) => s.type === 'note'),
    arrows: () => all.filter((s) => s.type === 'arrow'),
    insideFrame: (frameShape) => all.filter((s) => s.parentId === frameShape.id),
    /** Where every shape sits and what it says: the part one undo must restore. */
    placesAndWords: () => all.map((s) => `${s.id}:${s.x},${s.y}:${textOf(s)}`).sort(),
  }
}

/** Save a PR proof picture of the whole board. */
export async function proofShot(page, name) {
  await page.evaluate(() => window.__canvasStore().zoomToFit?.())
  // The camera eases to the fit; wait it out.
  await page.waitForTimeout(1000)
  await page.screenshot({ path: proofPath(name) })
}

// ── What Em does ────────────────────────────────────────────────────────────

/** Compile a change list against the board as it is, without applying it. */
export async function planEmChanges(page, changes, { goal, view = EM_VIEW } = {}) {
  const board = await readBoard(page)
  const shapes = Object.fromEntries(board.all.map((s) => [s.id, s]))
  return compileChanges({ ...(goal ? { goal } : {}), changes }, { shapes, viewport: view })
}

/** Apply compiled operations as one batch, the way Em's turn does. */
export async function applyAsOneBatch(page, operations, goal = 'proof') {
  const result = await page.evaluate((batch) => window.__executeEmAction('batch', { batch }), { id: `em-${Date.now()}`, goal, operations })
  await page.waitForTimeout(300)
  return result
}

// ── What Em was not asked to touch ──────────────────────────────────────────

const asList = (value) => (Array.isArray(value) ? value : value == null ? [] : [value])

// The words that ask to change an item, and the words for a frame that items go into
// (server/agent-v2/tools/changeBoard.js reads the same ones). The words that only point
// at an item, `from`, `to` and `beside`, give no leave to change it, so they are not read here.
const NAMING_KEYS = ['id', 'ids', 'target', 'targets', 'shapeId', 'shapeIds']
const INTO_KEYS = ['into', 'parentId', 'frame', 'inside']
// "show" and the other words the change tool reads as a show.
const SHOW_OPS = ['show', 'zoom', 'focus', 'highlight', 'navigate', 'select']
const isShow = (change) => SHOW_OPS.includes(String(change?.op || '').toLowerCase())

/**
 * What a change list may alter, as two groups.
 *   named    items the list asks to change: anything about them may change.
 *   carried  items that move because of the change: the notes inside a named
 *            frame, and arrows joined to a named item. They may move or be
 *            redrawn, but their words and look may not change.
 *   grown    a frame that items were put into. It may move and grow to hold
 *            them, but its label and look may not change.
 */
export function touchedBy(changes, shapes) {
  const named = new Set()
  for (const change of changes) {
    // Showing an item points at it. It gives no leave to change it.
    if (isShow(change)) continue
    for (const key of NAMING_KEYS) for (const id of asList(change[key])) named.add(id)
  }
  const grown = new Set()
  for (const change of changes) {
    for (const key of INTO_KEYS) for (const id of asList(change[key])) if (!named.has(id)) grown.add(id)
  }
  const carried = new Set()
  const moves = (id) => named.has(id) || carried.has(id)
  // A frame carries everything inside it, however deep.
  let grew = true
  while (grew) {
    grew = false
    for (const shape of shapes) {
      if (shape.parentId && moves(shape.parentId) && !moves(shape.id)) { carried.add(shape.id); grew = true }
    }
  }
  // An arrow redraws when either end moves.
  for (const shape of shapes) {
    const ends = [shape.props?.startBinding?.shapeId, shape.props?.endBinding?.shapeId]
    if (shape.type === 'arrow' && !moves(shape.id) && ends.some(moves)) carried.add(shape.id)
  }
  return { named, carried, grown }
}

const PLACE = ['x', 'y']
const SHAPE = ['w', 'h', 'rotation', 'parentId', 'type']
// What an arrow is, as opposed to the path it happens to take between its ends.
const ARROW_LOOK = ['routing', 'dash', 'arrowheadStart', 'arrowheadEnd', 'color', 'stroke', 'strokeWidth', 'label', 'startBinding', 'endBinding']

/**
 * What changed on one item between two reads of the board, in words.
 * `carried` items may have moved: a note inside a frame keeps everything but
 * its place, and an arrow keeps its ends and its look but not its path.
 */
export function whatChanged(before, after, { carried = false, grown = false } = {}) {
  if (!after) return ['it is gone']
  const isArrow = before.type === 'arrow'
  const fields = grown ? ['rotation', 'parentId', 'type'] : carried ? (isArrow ? ['parentId', 'type'] : SHAPE) : [...PLACE, ...SHAPE]
  const changed = fields.filter((key) => (before[key] ?? null) !== (after[key] ?? null)).map((key) => `${key} ${before[key] ?? 'none'} → ${after[key] ?? 'none'}`)
  const was = before.props || {}
  const now = after.props || {}
  const props = carried && isArrow ? ARROW_LOOK : [...new Set([...Object.keys(was), ...Object.keys(now)])]
  for (const key of props) {
    if (JSON.stringify(was[key] ?? null) !== JSON.stringify(now[key] ?? null)) changed.push(`${key} ${JSON.stringify(was[key] ?? null)} → ${JSON.stringify(now[key] ?? null)}`)
  }
  return changed
}

/**
 * Every item Em was not asked to touch is exactly as it was, and nothing is
 * on the board that Em did not say it made. `madeIds` are the new items the
 * change reported.
 */
export function expectUntouchedItemsUnchanged(changes, before, after, madeIds = null) {
  const { named, carried, grown } = touchedBy(changes, before.all)
  const problems = []
  for (const item of before.all) {
    if (named.has(item.id)) continue
    const changed = whatChanged(item, after.shape(item.id), { carried: carried.has(item.id), grown: grown.has(item.id) })
    if (changed.length) problems.push(`"${textOf(item) || item.props?.label || item.id}": ${changed.join(', ')}`)
  }
  if (madeIds) {
    const made = new Set(madeIds)
    for (const item of after.all) {
      if (!before.has(item.id) && !made.has(item.id)) problems.push(`a new ${item.type} "${textOf(item) || item.props?.label || item.id}" that the change did not report making`)
    }
  }
  baseExpect(problems, `Em was not asked to touch these, but they changed:\n  ${problems.join('\n  ')}`).toEqual([])
}

/**
 * Em changes the board: one change_board call, compiled and applied.
 * Fails the spec if the call does not compile, does not fully apply, or
 * changes an item it did not name.
 */
export async function emChanges(page, changes, options = {}) {
  const before = await readBoard(page)
  const plan = await planEmChanges(page, changes, options)
  baseExpect(plan.error, 'the change list compiles').toBeUndefined()
  // A call that only shows things sends the board no changes at all.
  const result = plan.operations.length ? await applyAsOneBatch(page, plan.operations, options.goal) : { success: true, applied: 0, errors: [] }
  baseExpect(result.errors || [], 'the board applies every change').toEqual([])
  baseExpect(result.success, JSON.stringify(result).slice(0, 1500)).toBe(true)
  baseExpect(result.applied, 'every operation lands').toBe(plan.operations.length)
  for (const view of plan.views || []) {
    const shown = await showOnBoard(page, view)
    baseExpect(shown.success, `the board shows ${view.ids.join(', ')}: ${shown.error || ''}`).toBe(true)
  }
  expectUntouchedItemsUnchanged(changes, before, await readBoard(page), [...plan.created.map((item) => item.id), ...(result.createdIds || [])])
  return {
    /** The shapes this call made, in the order Em asked for them. */
    created: plan.created,
    /** The new shape Em named with `ref`. */
    createdAs: (ref) => plan.created.find((item) => item.ref === ref),
  }
}

/** The person starts typing in a note, the way a double-click does. */
export async function startTypingIn(page, id) {
  await page.evaluate((noteId) => {
    const store = window.__canvasStore()
    store.setSelection([noteId])
    store.setEditingId(noteId)
  }, id)
  await page.waitForSelector(`.nce-shape[data-id="${id}"] .ProseMirror`, { timeout: 5000 })
  await page.locator(`.nce-shape[data-id="${id}"] .ProseMirror`).click()
  await caretToEnd(page)
}

/** Which note the person is typing in right now, if any. */
export const noteBeingTyped = (page) => page.evaluate(() => window.__canvasStore().editingId)

/** The words showing in a note while it is being typed in. */
export const wordsShowingIn = (page, id) => page.locator(`.nce-shape[data-id="${id}"] .ProseMirror`).innerText()

/**
 * Carry out one show, the way Em's turn does after its changes
 * (runView in server/agent-v2/tools/changeBoard.js).
 */
async function showOnBoard(page, view) {
  const [action, params] = view.how === 'select'
    ? ['manipulate', { operation: 'select', targets: view.ids }]
    : view.how === 'highlight'
      ? ['navigate', { operation: 'highlight_group', shape_ids: view.ids, label: view.label }]
      : ['navigate', { operation: 'camera_focus_on_shape', shape_id: view.ids[0], shape_ids: view.ids }]
  const result = await page.evaluate(([type, args]) => window.__executeEmAction(type, args), [action, params])
  // The camera eases to its new place; wait it out.
  await page.waitForTimeout(700)
  return result || { success: false, error: 'the board gave no answer' }
}

/** Where the person is looking: the board's camera. */
export const viewOfBoard = (page) => page.evaluate(() => ({ ...window.__canvasStore().camera }))

/** The ids of the items the person has selected. */
export const selectedItems = (page) => page.evaluate(() => [...window.__canvasStore().selectedIds].sort())

/** The outline Em draws around a group she is talking about, and its label. */
export const outlineOnBoard = (page) => page.locator('.nce-cluster-hull')

/**
 * Em sends a change list through the real change tool, wired to the real board.
 *
 * Unlike emChanges, this does not expect the list to be right. The tool itself
 * decides whether anything is sent, so a spec can show what happens when a
 * change has an error. Returns what Em is told, and how many times the board
 * was asked to change.
 */
export async function emSends(page, changes, { goal = 'proof' } = {}) {
  const before = await readBoard(page)
  let timesBoardWasAsked = 0
  const run = (action, params) => page.evaluate(([type, args]) => window.__executeEmAction(type, args), [action, params])
  const told = await changeBoardTool({ goal, changes }, {
    getStoreState: () => ({ shapes: Object.fromEntries(before.all.map((shape) => [shape.id, shape])) }),
    viewport: EM_VIEW,
    clientBridge: {
      applyCanvasBatch: async (batch) => { timesBoardWasAsked += 1; return run('batch', { batch }) },
      selectShapes: (ids) => run('manipulate', { operation: 'select', targets: ids }),
      navigate: (operation, params) => run('navigate', { operation, ...params }),
    },
  })
  await page.waitForTimeout(300)
  return { told, timesBoardWasAsked, afterwards: await whatEmIsToldAfterwards(page, before, told) }
}

/**
 * The second half of what Em is told about a change: the board read back
 * after it, as the app builds it for her turn (scene/editResult.js). Lists
 * what landed and where, and any problem the change caused.
 */
async function whatEmIsToldAfterwards(page, before, told) {
  const shapesOf = (board) => Object.fromEntries(board.all.map((shape) => [shape.id, shape]))
  const result = buildEditResult({ before: shapesOf(before), after: shapesOf(await readBoard(page)), receipt: told })
  const problems = (result?.problems || []).map((problem) => problem.message)
  return { landed: (result?.items || []).map((item) => item.id), problems, lines: result ? editResultLines(result) : [] }
}

export async function undoOnce(page) {
  await page.keyboard.press('Control+Z')
}

// ── What a spec can say about the board ─────────────────────────────────────

const right = (s) => s.x + s.w
const bottom = (s) => s.y + s.h
const name = (s) => textOf(s) || s?.props?.label || s?.id || 'shape'
const names = (list) => list.map(name).join(', ')
const overlap = (a, b) => a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a)
const distinct = (values) => new Set(values).size

function verdict(pass, positive, negative) {
  return { pass, message: () => (pass ? negative : positive) }
}

export const expect = baseExpect.extend({
  /** The shape shows exactly these words. */
  toSay(shape, text) {
    const pass = textOf(shape) === text
    return verdict(pass, `expected ${shape?.id} to say "${text}", it says "${textOf(shape)}"`, `expected ${shape?.id} not to say "${text}"`)
  },

  toHaveSameColourAs(shape, other) {
    const pass = shape.props?.color === other.props?.color
    return verdict(pass, `expected ${name(shape)} to keep colour ${other.props?.color}, it is ${shape.props?.color}`, `expected ${name(shape)} to change colour, it is still ${shape.props?.color}`)
  },

  /** The shape lies wholly within the frame's edges. */
  toSitInside(shape, frameShape) {
    const pass = shape.x >= frameShape.x && shape.y >= frameShape.y && right(shape) <= right(frameShape) && bottom(shape) <= bottom(frameShape)
    return verdict(pass, `expected ${name(shape)} to sit inside ${name(frameShape)}`, `expected ${name(shape)} not to sit inside ${name(frameShape)}`)
  },

  /** The frame owns the shape: it moves when the frame moves. */
  toBelongTo(shape, frameShape) {
    const pass = shape.parentId === frameShape.id
    return verdict(pass, `expected ${name(shape)} to belong to ${name(frameShape)}, it belongs to ${shape.parentId || 'the board'}`, `expected ${name(shape)} not to belong to ${name(frameShape)}`)
  },

  toBeAt(shape, x, y) {
    const pass = shape.x === x && shape.y === y
    return verdict(pass, `expected ${name(shape)} at ${x},${y}, it is at ${shape.x},${shape.y}`, `expected ${name(shape)} to have moved from ${x},${y}`)
  },

  toHaveSize(shape, w, h) {
    const pass = shape.w === w && shape.h === h
    return verdict(pass, `expected ${name(shape)} to be ${w}×${h}, it is ${shape.w}×${shape.h}`, `expected ${name(shape)} not to be ${w}×${h}`)
  },

  /** The shape starts below the other's bottom edge. */
  toBeBelow(shape, other) {
    const pass = shape.y > bottom(other)
    return verdict(pass, `expected ${name(shape)} to be below ${name(other)}`, `expected ${name(shape)} not to be below ${name(other)}`)
  },

  /** The arrow runs from one shape to the other. */
  toConnect(arrow, from, to) {
    const start = arrow?.props?.startBinding?.shapeId || null
    const end = arrow?.props?.endBinding?.shapeId || null
    const pass = start === from.id && end === to.id
    return verdict(pass, `expected an arrow from ${name(from)} to ${name(to)}, it runs from ${start} to ${end}`, `expected no arrow from ${name(from)} to ${name(to)}`)
  },

  /** The shape is drawn with these style settings. */
  toBeStyled(shape, style) {
    const got = shape?.props || {}
    const off = Object.entries(style).filter(([key, value]) => got[key] !== value)
    const pass = off.length === 0
    return verdict(pass, `expected ${name(shape)} styled ${JSON.stringify(style)}, differs on ${off.map(([key]) => `${key}=${JSON.stringify(got[key])}`).join(', ')}`, `expected ${name(shape)} not styled ${JSON.stringify(style)}`)
  },

  /** A filled shape has a fill colour of its own. */
  toBeFilled(shape) {
    const pass = Boolean(shape?.props?.fill)
    return verdict(pass, `expected ${name(shape)} to be filled`, `expected ${name(shape)} to have no fill, it has ${shape?.props?.fill}`)
  },

  // Groups of shapes.

  toShareRightEdge(shapes) {
    const pass = distinct(shapes.map(right)) === 1
    return verdict(pass, `expected ${names(shapes)} to line up on the right, right edges are ${shapes.map(right).join(', ')}`, `expected ${names(shapes)} not to line up on the right`)
  },

  toShareBottomEdge(shapes) {
    const pass = distinct(shapes.map(bottom)) === 1
    return verdict(pass, `expected ${names(shapes)} to line up at the bottom, bottom edges are ${shapes.map(bottom).join(', ')}`, `expected ${names(shapes)} not to line up at the bottom`)
  },

  /** The shapes sit in this many columns and rows. */
  toFormGrid(shapes, { columns, rows }) {
    const got = { columns: distinct(shapes.map((s) => s.x)), rows: distinct(shapes.map((s) => s.y)) }
    const pass = got.columns === columns && got.rows === rows
    return verdict(pass, `expected ${columns} columns and ${rows} rows, found ${got.columns} columns and ${got.rows} rows`, `expected not to find ${columns} columns and ${rows} rows`)
  },

  /** Reading left to right, the shapes come in the order given. */
  toRunLeftToRight(shapes) {
    const xs = shapes.map((s) => s.x)
    const pass = xs.every((x, i) => i === 0 || xs[i - 1] <= x)
    return verdict(pass, `expected ${names(shapes)} left to right, x positions are ${xs.join(', ')}`, `expected ${names(shapes)} not to run left to right`)
  },

  toHaveNoOverlaps(shapes) {
    const clashes = []
    for (const a of shapes) for (const b of shapes) if (a.id < b.id && overlap(a, b)) clashes.push(`${name(a)} overlaps ${name(b)}`)
    const pass = clashes.length === 0
    return verdict(pass, clashes.join('; '), `expected some of ${names(shapes)} to overlap`)
  },
})
