/**
 * The board engine against the window's own batch code.
 *
 * Each case makes up a board (notes, frames with items in them, nested
 * frames, groups, an arrow, a second page, and often a text block, a drawn
 * shape, a mind-map node, a document, a diagram, an image and a line) and a batch of the steps the
 * engine applies so far. The window's code runs the batch through the real
 * store, as the app does. The engine runs it on a plain copy of the same
 * board. The two must end with the same board and the same receipt.
 *
 * The engine's undo must then put the board back exactly as it was: every
 * shape, the selection and the open group. The window's own undo is not
 * compared, because it forgets some of that today (the stack order of items
 * lifted with their frame, and the selection after a delete).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from './store.js'
import { history } from './history.js'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter.js'
import { batchAction } from '../../services/canvas-actions/batchActions.js'
import { windowBatchBeforeEngine } from '../../../test/support/windowBatchBeforeEngine.js'
import { ENGINE_STEPS, applyBoardBatch, revertBoardBatch } from './boardEngine.js'
import { stepName } from './boardSteps.js'
import { applyNoteContentFit } from '../utils/noteContentFit.js'

// The window draws a diagram after the batch. Here the drawing is a stand-in that changes nothing,
// so what is compared is the board and the receipt the batch itself leaves.
vi.mock('../computed/renderComputed.js', async (original) => ({ ...(await original()), buildComputedRenderPatch: async () => ({ ok: true, patch: {}, receipt: {} }) }))

const madeIds = vi.hoisted(() => ({ count: 0 }))
vi.mock('../utils/nanoid', async (original) => ({ ...(await original()), nanoid: () => `made${++madeIds.count}` }))

/**
 * The window's own batch code, as it ran before the window switched to the
 * engine. It lives in test support now (nothing in the app uses it), so the
 * comparison stays a comparison of two programs.
 */
const windowBeforeTheEngine = (batch) => windowBatchBeforeEngine(createCanvasAdapter(null), batch)

/** What the window gives the engine: its own way to fit a note to its text. */
const WINDOW_ENV = { fitNote: applyNoteContentFit }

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
  const some = (list, lo, hi) => {
    const out = []
    const n = Math.min(list.length, int(lo, hi))
    while (out.length < n) {
      const item = pick(list)
      if (!out.includes(item) || chance(0.1)) out.push(item)
    }
    return out
  }
  return { int, pick, chance, some }
}

const coord = (t) => (t.chance(0.1) ? t.int(-800, 6400) + 0.5 : t.int(-800, 6400))

/** Put a made-up board in the store and return the ids on it. */
function seedBoard(t) {
  const store = useCanvasStore.getState()
  const ids = []
  const add = (shape) => { ids.push(store.addShape(shape)); return ids.at(-1) }
  const note = (id, parentId) => add({ id, type: 'note', x: coord(t), y: coord(t), w: t.pick([200, 200, 320]), h: t.pick([200, 140]), parentId, locked: t.chance(0.06), props: { content: id } })
  const frame = (id, parentId) => add({ id, type: 'frame', x: coord(t), y: coord(t), w: 900, h: 600, parentId, props: { label: id } })

  const loose = Array.from({ length: t.int(1, 6) }, (_, i) => note(`n${i}`))
  for (let f = 0; f < t.int(0, 3); f += 1) {
    const host = frame(`f${f}`)
    for (let k = 0; k < t.int(0, 3); k += 1) note(`f${f}k${k}`, host)
    if (t.chance(0.35)) {
      const inner = frame(`f${f}in`, host)
      for (let k = 0; k < t.int(0, 2); k += 1) note(`f${f}in${k}`, inner)
    }
  }
  if (loose.length >= 2 && t.chance(0.5)) {
    const groupId = useCanvasStore.getState().groupShapes(t.some(loose, 2, 3), { id: 'g0' })
    if (groupId) ids.push(groupId)
  }
  if (loose.length >= 2 && t.chance(0.4)) {
    add({ id: 'a0', type: 'arrow', x: 0, y: 0, w: 10, h: 10, props: { startBinding: { shapeId: loose[0] }, endBinding: { shapeId: loose[1] } } })
  }
  if (t.chance(0.6)) for (const other of otherShapes(t)) add(other)
  if (t.chance(0.2)) {
    const pageId = useCanvasStore.getState().addPage('Other')
    useCanvasStore.getState().setCurrentPage('page-1')
    add({ id: 'elsewhere', type: 'frame', pageId, x: 10, y: 10, w: 900, h: 600, props: {} })
    add({ id: 'elsewhere-item', type: 'note', pageId, parentId: 'elsewhere', x: 40, y: 40, w: 200, h: 200, props: {} })
  }
  if (t.chance(0.3)) useCanvasStore.getState().setSelection(t.some(ids, 1, 3))
  history.clear()
  return ids
}

/**
 * Lock some items of any kind, frames and groups too, on every other board.
 * It has its own random source, so the boards and batches are otherwise the
 * same cases as before locks were a rule.
 */
function lockSome(seed, ids) {
  const t = tools(seed + 1_000_000)
  if (!t.chance(0.5)) return
  for (const id of ids) if (t.chance(0.25)) useCanvasStore.getState().updateShape(id, { locked: true })
  history.clear()
}

const AUTO_LAYOUT = { mode: 'stack', direction: 'column', gap: 10, padding: 0 }

/**
 * Some frames get an auto layout, which decides what a locked item in them
 * does. Some boards are left on another, empty page, so a step names items on
 * a page that is not open. Its own chances, so the boards above stay the same.
 */
function layOutOrLeavePage(seed) {
  const t = tools(seed + 2_000_000)
  const store = useCanvasStore.getState()
  for (const shape of Object.values(store.shapes)) {
    if (shape.type === 'frame' && t.chance(0.4)) store.updateShape(shape.id, { props: { ...shape.props, layout: AUTO_LAYOUT } })
  }
  if (t.chance(0.1)) store.setCurrentPage(store.addPage('Another'))
  history.clear()
}

/** The items a step names itself. */
const namedBy = ({ params = {} }) => params.targets || [params.id || params.config?.id]

/**
 * What the locks did in one run: `left` something alone, `skipped` a whole
 * step, left something `inside` a frame, or `freed` it from a deleted one.
 * `updated` and `styled`: an update or style step that a lock kept from an
 * item. `raised`: the same for bringToFront. `replaced`: a create that asked for the id of a locked item.
 * `byGroup`: only the lock of its group held an item. `laidOut`: a locked item
 * went along with the auto-layout frame that places it. `away`: the items were
 * on a page that is not open.
 */
function lockFacts(batch, start, engine) {
  const lines = engine.receipt.operationResults
  const named = (line, i) => /Locked, so left alone/.test(line.error || '') || line.locked?.some((id) => namedBy(batch.operations[i]).includes(id))
  const left = (kind) => lines.some((line, i) => stepName(batch.operations[i]) === kind && named(line, i))
  const inside = lines.some((line, i) => line.locked?.some((id) => !namedBy(batch.operations[i]).includes(id)))
  const freed = lines.some((line) => line.locked?.some((id) => line.deletedIds?.includes(start.shapes[id]?.parentId) && engine.board.shapes[id]))
  const byGroup = lines.some((line) => line.locked?.some((id) => start.shapes[id] && !start.shapes[id].locked))
  const laidOut = Object.values(start.shapes).some((shape) => shape.locked && start.shapes[shape.parentId]?.props?.layout && engine.board.shapes[shape.id]?.x !== shape.x)
  const away = lines.some((line) => line.locked?.some((id) => start.shapes[id] && start.shapes[id].pageId !== start.currentPageId))
  return { byGroup, laidOut, away, left: lines.some((line) => line.locked), skipped: lines.some((line) => line.locked && !line.success), inside, freed, updated: left('update'), styled: left('style'), raised: left('bringToFront'), replaced: lines.some((line) => /cannot replace it/.test(line.error || '')) }
}

/** Shapes of the other kinds a style step meets, with the fields each kind draws from. */
function otherShapes(t) {
  const at = () => ({ x: coord(t), y: coord(t), w: t.pick([200, 320]), h: t.pick([140, 200]) })
  const words = () => t.pick(['hello world', '<h2>Title</h2><p>body text</p>', '', '- a\n- b', '**bold** words'])
  const all = [
    { id: 'text0', type: 'text', ...at(), props: { content: words() } },
    { id: 'card0', type: 'note', ...at(), props: { content: words(), variant: t.pick(['sticky', 'card']), ...(t.chance(0.4) ? { htmlContent: '<p>hello <b>world</b></p>' } : {}) } },
    { id: 'prim0', type: 'primitive', ...at(), props: { geo: t.pick(['rectangle', 'ellipse']), ...(t.chance(0.5) ? { label: 'Label' } : {}), ...(t.chance(0.4) ? { color: 'blue' } : {}) } },
    { id: 'node0', type: 'mindnode', ...at(), props: { label: 'node' } },
    { id: 'doc0', type: 'document', ...at(), props: { content: words() } },
    { id: 'diagram0', type: 'computed', ...at(), props: { source: 'graph TD; A-->B', kind: 'mermaid' } },
    { id: 'image0', type: 'image', ...at(), props: {} },
    { id: 'line0', type: 'line', ...at(), props: {} },
    { id: 'row0', type: 'frame', ...at(), props: { label: 'row', layout: { direction: 'row', gap: 12 } } },
  ]
  return all.filter(() => t.chance(0.5))
}

const COLOURS = ['yellow', 'blue', '#A8DAFF', 'emphasis', 'greenish', 'none', 'not-a-colour', '', 'rgb(10,20,30)', 'clear']

/** A style step's words: looks, sizes and places, a new home, new text, a search and replace. Many are words the shape does not take. */
function styleParams(t, ids) {
  const p = {}
  const maybe = (key, value) => { if (t.chance(0.2)) p[key] = value() }
  for (const key of ['color', 'fill', 'fillHex', 'background', 'stroke']) maybe(key, () => t.pick(COLOURS))
  maybe('fontSize', () => t.pick([12, 24, '18', null]))
  maybe('size', () => 20)
  maybe('font', () => 'serif')
  maybe('fontFamily', () => 'mono')
  maybe('fontWeight', () => t.pick([400, 700, 'bold']))
  maybe('textAlign', () => t.pick(['left', 'center', 'weird']))
  maybe('verticalAlign', () => 'middle')
  maybe('shadow', () => t.pick([true, false, 'soft', 'none', 3]))
  maybe('opacity', () => t.pick([0.5, 2, 'x']))
  maybe('dash', () => t.pick(['dashed', 'solid']))
  maybe('geo', () => t.pick(['ellipse', 'star']))
  maybe('title', () => 'T')
  maybe('matteFrame', () => t.chance(0.5))
  maybe('hairlineBorder', () => true)
  maybe('rotation', () => 15)
  maybe('variant', () => t.pick(['sticky', 'card']))
  maybe('layout', () => t.pick([null, { direction: 'column' }]))
  for (const key of ['x', 'y']) maybe(key, () => t.int(0, 900))
  for (const key of ['w', 'h', 'width', 'height']) maybe(key, () => t.int(50, 500))
  maybe('parentId', () => t.pick([null, 'nowhere', ...ids]))
  maybe('content', () => t.pick(['new words', '', '# Head\n\ntext', '<p>x</p>']))
  maybe('text', () => t.pick(['plain', '']))
  maybe('search', () => t.pick(['hello', 'world', 'body', 'zzz', '']))
  maybe('replace', () => t.pick(['HI', '', '<b>x</b>']))
  maybe('source', () => 'graph LR; X-->Y')
  return p
}

function moveParams(t) {
  const n = () => t.int(-500, 5000)
  return t.pick([
    () => ({ dx: n(), dy: n() }),
    () => ({ dx: n() }),
    () => ({ dy: 0 }),
    () => ({ x: n(), y: n() }),
    () => ({ x: n() }),
    () => ({ y: n(), dx: n() }),
    () => ({ toX: n(), toY: n() }),
    () => ({ toY: n() }),
    () => ({ toX: null, dx: n() }),
    () => ({ x: n(), toX: n(), toY: n() }),
    () => ({}),
  ])()
}

const ARRANGE_PARAMS = {
  align: (t) => t.pick([{ alignment: t.pick(['left', 'right', 'center', 'top', 'bottom', 'middle']) }, { alignment: 'sideways' }, {}]),
  distribute: (t) => t.pick([{}, { axis: 'vertical' }, { axis: 'horizontal', spacing: t.int(0, 200) }, { axis: 'diagonal' }, { spacing: 24 }]),
  layout: (t) => t.pick([{}, { layout: 'row' }, { layout: 'column', gap: t.int(0, 120) }, { layout: 'grid', columns: t.int(1, 4) }, { layout: 'spiral' }, { columns: 2, gap: 0 }]),
}

/** An update's config: a place, a size, a new home, new words, looks, and fields only some kinds take. */
function updateConfig(t, ids) {
  const c = {}
  const maybe = (key, value, p = 0.2) => { if (t.chance(p)) c[key] = value() }
  for (const key of ['x', 'y']) maybe(key, () => t.int(0, 3000), 0.4)
  for (const key of ['w', 'h', 'width', 'height']) maybe(key, () => t.int(60, 600))
  maybe('size', () => ({ w: 240, h: 160 }))
  maybe('parentId', () => t.pick([null, 'nowhere', ...ids]))
  maybe('content', () => t.pick(['new words', '', '# Head\n\ntext', '<p>x</p>', 'a much longer run of words that will not fit a small note without the box growing to hold all of it, line after line after line']), 0.4)
  maybe('text', () => t.pick(['plain', '']))
  maybe('htmlContent', () => '<p>x <b>y</b></p>')
  maybe('label', () => t.pick(['L', '', 'A longer label']))
  maybe('title', () => 'T')
  for (const key of ['color', 'fill', 'background', 'stroke']) maybe(key, () => t.pick(COLOURS))
  maybe('fontSize', () => t.pick([12, 36, '18pt', 'x']))
  maybe('fontFamily', () => 'serif')
  maybe('textAlign', () => t.pick(['left', 'center', 'odd']))
  maybe('verticalAlign', () => 'middle')
  maybe('variant', () => t.pick(['sticky', 'card']))
  maybe('shadow', () => t.pick([true, false, 'soft']))
  maybe('opacity', () => t.pick([0.4, 3]))
  maybe('rotation', () => t.pick([10, 'x']))
  maybe('geo', () => t.pick(['ellipse', 'diamond', 'nope']))
  maybe('dash', () => 'dashed')
  maybe('layoutItem', () => t.pick([{ grow: 1 }, null]))
  maybe('layout', () => t.pick([{ direction: 'row', gap: 8 }, null]))
  maybe('meta', () => t.pick([{ source: 'x', fitPolicy: 'fixed' }, { lockSize: true }, { a: 1 }]))
  maybe('fitPolicy', () => 'fixed')
  maybe('src', () => t.pick(['https://example.com/a.png', '']))
  maybe('matteFrame', () => t.chance(0.5))
  maybe('source', () => 'graph LR; X-->Y')
  maybe('routing', () => t.pick(['elbow', 'straight', 'odd']))
  maybe('startBinding', () => ({ shapeId: t.pick(ids) }))
  return c
}

/** An update step, with the id and config in each of the places a caller may put them. */
function updateStep(t, ids, i) {
  const config = updateConfig(t, ids)
  const id = t.chance(0.93) ? t.pick([...ids, 'not-on-the-board']) : undefined
  const params = t.pick([{ id, config }, { ...config, id }, { config: { ...config, id } }, { id, type: t.pick(['note', 'frame', 'text']), config }])
  return { ...(t.chance(0.9) ? { id: `step-${i}` } : {}), actionType: 'update', params }
}

const CREATE_TYPES_MADE = ['note', 'note', 'text', 'frame', 'primitive', 'mindnode', 'document', 'text-document', 'computed', 'image', 'arrow', 'line', 'group', 'portal', 'unheard-of']

/** A create step: any kind, with or without an id (an id already on the board replaces that item), a copy of an item, a picture that is refused. */
function createStep(t, ids, i) {
  const config = updateConfig(t, ids)
  if (t.chance(0.7)) config.id = t.pick([`new${t.int(1, 4)}`, `new${t.int(1, 4)}`, ...ids])
  if (t.chance(0.2)) config.points = t.pick([[{ x: 0, y: 0 }, { x: 50, y: 80 }], [{ x: 1, y: 1 }]])
  if (t.chance(0.15)) config.src = t.pick(['data:image/png;base64,AAAA', 'file:///x', 'https://example.com/a.png'])
  if (t.chance(0.12)) {
    config.copyOf = t.pick([...ids, ...ids, 'not-on-the-board'])
    if (t.chance(0.3)) config.parentId = t.pick(['nowhere', ...ids])
  }
  if (t.chance(0.15)) config.endBinding = { shapeId: t.pick(ids) }
  const type = t.pick(CREATE_TYPES_MADE)
  const params = t.pick([{ type, config }, { ...config, type }, { config: { ...config, type } }, { config }])
  return { ...(t.chance(0.9) ? { id: `step-${i}` } : {}), actionType: 'create', params }
}

function madeUpStep(t, ids, i) {
  if (t.chance(0.25)) return updateStep(t, ids, i)
  if (t.chance(0.3)) return createStep(t, ids, i)
  const targets = t.chance(0.08) ? [...t.some(ids, 0, 3), 'not-on-the-board'] : t.some(ids, 0, 5)
  const operation = t.pick(['move', 'move', 'delete', 'bringToFront', 'align', 'distribute', 'layout', 'style', 'style', 'render'])
  const params = { operation, targets }
  if (Object.hasOwn(ARRANGE_PARAMS, operation) && !t.chance(0.05)) params.params = ARRANGE_PARAMS[operation](t)
  if (operation === 'move' && !t.chance(0.05)) params.params = moveParams(t)
  if (operation === 'style' && !t.chance(0.05)) params.params = styleParams(t, ids)
  if (operation === 'delete' && t.chance(0.3)) params.params = { reason: 'tidy' }
  if (operation === 'render') {
    // Mostly the diagram alone, so the step is not always refused.
    if (t.chance(0.7)) params.targets = ids.includes('diagram0') ? ['diagram0'] : []
    if (t.chance(0.4)) params.params = { fit: t.chance(0.5) }
  }
  return { ...(t.chance(0.9) ? { id: `step-${i}` } : {}), actionType: 'manipulate', params }
}

/** Steps no batch accepts: both sides must refuse them in the same words. */
function refusedStep(t) {
  return t.pick([
    { id: 'odd', actionType: 'manipulate', params: { operation: 'explode', targets: [] } },
    { id: 'odd', actionType: 'teleport', params: {} },
    { actionType: 'manipulate' },
  ])
}

function madeUpBatch(t, ids) {
  const operations = Array.from({ length: t.int(0, 5) }, (_, i) => (t.chance(0.04) ? refusedStep(t) : madeUpStep(t, ids, i)))
  return {
    ...(t.chance(0.9) ? { id: `tx-${t.int(1, 99)}` } : {}),
    ...(t.chance(0.2) ? { transactionId: 'named' } : {}),
    ...(t.chance(0.5) ? { goal: 'made-up change' } : {}),
    operations,
  }
}

const plain = (value) => JSON.parse(JSON.stringify(value))

/** The part of the store's state that is the board. */
function boardNow() {
  const { shapes, currentPageId, selectedIds, activeGroupId } = useCanvasStore.getState()
  return { shapes, currentPageId, selectedIds, activeGroupId }
}

/** What two boards are compared on: every shape, the selection and the open group. */
function boardFacts(board) {
  return plain({ shapes: board.shapes, selectedIds: [...board.selectedIds], activeGroupId: board.activeGroupId ?? null })
}

/** New ids come from random numbers and a counter. Both sides start from the same ones, so they make up the same ids. */
function sameNewIds(seed) {
  madeIds.count = 0
  vi.spyOn(Math, 'random').mockImplementation(mulberry32(seed * 7919))
}

/**
 * The engine's receipt as the window leaves it once it has drawn. The window
 * draws after the whole batch, so a diagram a later step removed or replaced
 * is not there to draw: that line fails, and the batch's counts follow.
 */
function afterDrawing(receipt, board) {
  const errors = [...receipt.errors]
  const operationResults = receipt.operationResults.map(({ renderLater, ...line }) => {
    const gone = line.success && renderLater ? renderLater.ids.filter((id) => board.shapes[id]?.type !== 'computed') : []
    if (!gone.length) return line
    errors.push(`The diagram did not draw: ${gone.join(', ')}.`)
    return { ...line, success: false, error: errors.at(-1) }
  })
  const applied = operationResults.filter((line) => line.success).length
  const confirmedCount = operationResults.filter((line) => line.success && line.confirmed !== false).length
  return {
    ...receipt,
    operationResults,
    errors,
    applied,
    confirmedCount,
    success: errors.length === 0 && confirmedCount === receipt.requested,
    undo: { ...receipt.undo, available: applied > 0 },
  }
}

function windowReceiptFacts(receipt) {
  const { durationMs: _durationMs, layoutIntegrity: _layoutIntegrity, ...rest } = receipt
  return plain(rest)
}

describe('the board engine and the window agree', () => {
  beforeEach(() => {
    // A style step on a diagram stamps the time of the edit: both sides get the same clock.
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z'), toFake: ['Date'] })
    useCanvasStore.getState().reset()
    history.clear()
  })
  afterEach(() => vi.useRealTimers())

  it('the made-up batches only use steps the engine applies', () => {
    const t = tools(7)
    const names = new Set()
    for (let i = 0; i < 400; i += 1) names.add(stepName(madeUpStep(t, ['a', 'b'], i)))
    // The mindmap step is played in boardEngine.mindmap.compare.test.js: the window's batch code never had it.
    expect([...names, 'mindmap'].sort()).toEqual([...ENGINE_STEPS].sort())
  })

  it('a style step hands back what the lesson log is told: the props Em set and the words not taken', () => {
    useCanvasStore.getState().addShape({ id: 'n', type: 'note', x: 0, y: 0, w: 200, h: 200, props: { content: 'n' } })
    const step = { id: 's', actionType: 'manipulate', params: { operation: 'style', targets: ['n'], params: { fontSize: 24, matteFrame: true } } }
    const { notes, receipt } = applyBoardBatch(boardNow(), { id: 'tx', operations: [step] })
    expect(notes.emEdits).toEqual([{ id: 'n', props: ['fontSize', 'matteFrame'] }])
    expect(notes.ignoredWords).toEqual([expect.objectContaining({ id: 'n', word: 'matteFrame', type: 'note' })])
    expect(receipt.success).toBe(false)
  })

  it('a render step leaves the diagrams to draw on its line of the receipt', () => {
    useCanvasStore.getState().addShape({ id: 'd', type: 'computed', x: 0, y: 0, w: 200, h: 200, props: { source: 'graph TD; A-->B', kind: 'mermaid' } })
    useCanvasStore.getState().addShape({ id: 'n', type: 'note', x: 0, y: 0, w: 200, h: 200, props: {} })
    const render = (targets, params) => ({ actionType: 'manipulate', params: { operation: 'render', targets, params } })
    const { receipt, board } = applyBoardBatch(boardNow(), { id: 'tx', operations: [render(['d'], { fit: false }), render(['d', 'n'])] })
    expect(receipt.operationResults[0].renderLater).toEqual({ ids: ['d'], fit: false })
    expect(receipt.operationResults[1]).toMatchObject({ success: false, error: 'Not a diagram: n' })
    expect(board.shapes).toBe(boardNow().shapes)
  })

  it(`same board and receipt, and an exact undo, on ${CASES} made-up boards and batches`, async () => {
    let stepsRun = 0
    let boardsChanged = 0
    const locks = { left: 0, skipped: 0, inside: 0, freed: 0, updated: 0, styled: 0, raised: 0, replaced: 0, byGroup: 0, laidOut: 0, away: 0 }
    for (let seed = 1; seed <= CASES; seed += 1) {
      useCanvasStore.getState().reset()
      const t = tools(seed)
      const ids = seedBoard(t)
      lockSome(seed, ids)
      layOutOrLeavePage(seed)
      const batch = madeUpBatch(t, ids)
      const start = boardNow()
      const startFacts = boardFacts(start)

      sameNewIds(seed)
      const engine = applyBoardBatch(start, plain(batch), WINDOW_ENV)
      expect(boardFacts(start), `seed ${seed}: the engine changed the board it was given`).toEqual(startFacts)

      sameNewIds(seed)
      const receipt = await windowBeforeTheEngine({ batch: plain(batch) })
      vi.restoreAllMocks()
      const where = `seed ${seed}: ${JSON.stringify(batch)}`
      expect(plain(afterDrawing(engine.receipt, engine.board)), `receipt, ${where}`).toEqual(windowReceiptFacts(receipt))
      expect(boardFacts(engine.board), `board, ${where}`).toEqual(boardFacts(boardNow()))

      // The engine's undo puts back the board exactly as it was.
      expect(boardFacts(revertBoardBatch(engine.board, engine.inverse)), `undo, ${where}`).toEqual(startFacts)
      for (const [fact, happened] of Object.entries(lockFacts(batch, start, engine))) if (happened) locks[fact] += 1
      stepsRun += batch.operations.length
      if (JSON.stringify(boardFacts(engine.board)) !== JSON.stringify(startFacts)) boardsChanged += 1
    }
    // The cases must be worth something: most batches change the board.
    expect(stepsRun).toBeGreaterThan(CASES * 2)
    expect(boardsChanged).toBeGreaterThan(CASES / 2)
    // Enough of the made-up boards must run into a lock for the comparison to mean something.
    expect(locks.left).toBeGreaterThan(150)
    expect(locks.skipped).toBeGreaterThan(60)
    expect(locks.inside).toBeGreaterThan(20)
    expect(locks.freed).toBeGreaterThan(5)
    expect(locks.updated).toBeGreaterThan(70)
    expect(locks.styled).toBeGreaterThan(60)
    expect(locks.raised).toBeGreaterThan(25)
    expect(locks.replaced).toBeGreaterThan(35)
    expect(locks.byGroup).toBeGreaterThan(10)
    expect(locks.laidOut).toBeGreaterThan(2)
    expect(locks.away).toBeGreaterThan(25)
  }, 120_000)

  it('in the window, the batch goes through the engine: one undo puts the board back exactly, one redo brings the change back exactly', async () => {
    let undone = 0
    let unchanged = 0
    for (let seed = 1; seed <= 500; seed += 1) {
      useCanvasStore.getState().reset()
      history.clear()
      const t = tools(seed)
      const ids = seedBoard(t)
      lockSome(seed, ids)
      layOutOrLeavePage(seed)
      const batch = madeUpBatch(t, ids)
      const startFacts = boardFacts(boardNow())

      sameNewIds(seed)
      const receipt = await batchAction(createCanvasAdapter(null), { batch: plain(batch) })
      vi.restoreAllMocks()
      const afterFacts = boardFacts(boardNow())
      const where = `seed ${seed}: ${JSON.stringify(batch)}`
      if (!batch.operations.length) continue

      // A batch that changes nothing leaves the undo list as it was.
      const changed = JSON.stringify(afterFacts) !== JSON.stringify(startFacts)
      expect(history.canUndo(), `one undo step when the board changed, none when it did not, ${where}`).toBe(changed)
      if (!changed) {
        unchanged += 1
        continue
      }
      history.undo()
      expect(boardFacts(boardNow()), `undo, ${where}`).toEqual(startFacts)
      expect(history.canUndo(), `only one undo step, ${where}`).toBe(false)
      history.redo()
      expect(boardFacts(boardNow()), `redo, ${where}`).toEqual(afterFacts)
      expect(receipt.undo.available, where).toBe(receipt.applied > 0)
      undone += 1
    }
    expect(undone + unchanged).toBeGreaterThan(400)
    expect(undone).toBeGreaterThan(350)
    expect(unchanged).toBeGreaterThan(20)
  }, 120_000)
})
