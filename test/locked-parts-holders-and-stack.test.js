/**
 * Redraws around locked parts (A6-661), from the review of the second version:
 * frames and groups that hold a locked part, locked parts beside a locked
 * panel in the stack, locked parts in nested plain frames, and pages that are
 * a person's copy. Each redraw goes through the real tool, compiler, bridge
 * and board store, or straight to the board engine.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { compileCanvasProgram } from '../server/agent-v2/canvas-program/compile.js'
import { keepInSight } from '../server/agent-v2/canvas-program/lockedInRedraw.js'
import { besideHeld } from '../server/agent-v2/layout/trayLocked.js'
import { DEFAULT_STYLE_ID } from '../server/agent-v2/style/defaultStyleCard.js'
import { handler as runProgram } from '../server/agent-v2/tools/executeCanvasProgram.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { applyBoardBatch, revertBoardBatch } from '../src/canvas-engine/core/boardEngine.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { executeLocalAction } from '../src/services/museLocalClient.js'
import { getBuiltInStyleCard } from '../src/vault/styles.js'
import { bridgeOnBoard, onWire, seedBoard } from './support/bridgeOnBoard.js'

const store = () => useCanvasStore.getState()
const shapes = () => store().shapes
const all = () => Object.values(shapes())
const wordsOf = (shape) => shape.props.content || shape.props.label || shape.props.title
const saying = (words) => all().filter((shape) => wordsOf(shape) === words && shape.type !== 'frame')
const note = (text) => ({ kind: 'note', text })
const meets = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5
const inside = (outer, inner) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1
  && inner.x + inner.w <= outer.x + outer.w + 1 && inner.y + inner.h <= outer.y + outer.h + 1

/** The ids painted over a part. On one z-index the later one on the board is on top. */
function over(id, board = shapes()) {
  const list = Object.values(board)
  const isOver = (a, b) => a.zIndex > b.zIndex || (a.zIndex === b.zIndex && list.indexOf(a) > list.indexOf(b))
  return list.filter((shape) => shape.id !== id && shape.type !== 'group' && meets(shape, board[id]) && isOver(shape, board[id])).map((shape) => shape.id)
}

/** One program step as the window applies it. Undo must put the board back as it was. */
async function draw(step) {
  const { errors, operations } = compileCanvasProgram({
    program: { version: 1, steps: [step] }, mode: 'commit', styleCards: { [DEFAULT_STYLE_ID]: getBuiltInStyleCard() },
    storeState: { shapes: onWire(shapes()), currentPageId: 'page-1' },
  })
  expect(errors).toEqual([])
  const before = onWire(shapes())
  const receipt = await executeLocalAction(createCanvasAdapter(null), 'batch', { batch: { id: 'tx', operations } })
  expect(receipt.errors).toEqual([])
  expectUndoTo(before)
  return receipt
}

/** One program step as Em's own tool runs it, with the answer she gets. */
async function emDraws(step) {
  const { bridge, copy } = bridgeOnBoard()
  const before = onWire(shapes())
  const answer = await runProgram({ program: { version: 1, steps: [step] } }, { clientBridge: { applyCanvasBatch: (batch) => bridge.applyCanvasBatch(batch) }, getStoreState: () => copy })
  if (answer.applied) expectUndoTo(before)
  return answer
}

function expectUndoTo(before) {
  const after = onWire(shapes())
  history.undo()
  expect(onWire(shapes())).toEqual(before)
  history.redo()
  expect(onWire(shapes())).toEqual(after)
}

function lock(id) {
  store().updateShape(id, { locked: true })
  return onWire(shapes()[id])
}

const add = (shape) => store().addShape({ w: 100, h: 100, props: {}, ...shape })

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  seedBoard()
})

describe('a frame or group that holds a locked part stays as it is', () => {
  const stage = (more) => ({ op: 'stageArtifacts', title: 'Picks', idPrefix: 't', items: ['one', 'two', 'three', 'four'].map(note), ...more })
  const HOLDERS = {
    frame: () => {
      add({ id: 'inner-f', type: 'frame', parentId: 't-frame', x: 140, y: 490, w: 200, h: 120 })
      add({ id: 'inner-l', type: 'note', parentId: 'inner-f', x: 150, y: 500, w: 180, h: 100, zIndex: 15, props: { content: 'Mine' } })
      lock('inner-l')
      return { id: 'inner-f', ids: ['inner-f', 'inner-l'], name: 'inner-l note "Mine"' }
    },
    group: () => {
      const id = store().groupShapes(['t-s1-item-1', 't-s1-item-2'])
      lock('t-s1-item-1')
      return { id, ids: [id, 't-s1-item-1', 't-s1-item-2'], name: 't-s1-item-1 note "one"' }
    },
  }
  const STEPS = {
    'kept': () => ({ op: 'keepTray', frameId: 't-frame' }),
    'staged again with a new item': (id) => stage({ replaceFrameId: 't-frame', items: [note('new')], adopt: [id] }),
    'staged again with it alone': (id) => stage({ replaceFrameId: 't-frame', items: [], adopt: [id] }),
    'staged again with another item': (id) => stage({ replaceFrameId: 't-frame', items: [], adopt: [id, 't-s1-item-3'] }),
  }
  const cases = Object.keys(HOLDERS).flatMap((holder) => Object.keys(STEPS).map((step) => [holder, step]))

  it.each(cases)('a %s in a tray that is %s', async (holder, step) => {
    await draw(stage())
    const { id, ids, name } = HOLDERS[holder]()
    const was = onWire(ids.map((each) => shapes()[each]))
    const answer = await emDraws(STEPS[step](id))
    expect(answer).toMatchObject({ confirmed: true, errors: [], locked: [name] })
    expect(answer.warnings.filter((line) => line.includes('tidy'))).toEqual([])
    expect(ids.map((each) => onWire(shapes()[each]))).toEqual(was)
    for (const each of was.filter((shape) => shape.type === 'note')) {
      expect(over(each.id)).toEqual([])
      expect(inside(shapes()['t-frame'], each)).toBe(true)
    }
  })

  it.each(Object.keys(HOLDERS))('a %s is loose where it was when the tray is drawn somewhere else', async (holder) => {
    await draw(stage())
    const { id, ids, name } = HOLDERS[holder]()
    const was = onWire(ids.map((each) => shapes()[each]))
    const answer = await emDraws(stage({ replaceFrameId: 't-frame', items: [note('new')], adopt: [id, 't-s1-item-3'], origin: { x: 5000, y: 100 } }))
    expect(answer).toMatchObject({ confirmed: true, errors: [], locked: [name] })
    expect(ids.map((each) => onWire(shapes()[each]))).toEqual(was.map((shape) => (shape.id === id ? { ...shape, parentId: null } : shape)))
    expect(shapes()['t-frame']).toBeUndefined()
  })

  it('one from elsewhere on the board is not taken in', async () => {
    add({ id: 'far-f', type: 'frame', x: 3000, y: 100, w: 250, h: 200 })
    add({ id: 'far-l', type: 'note', parentId: 'far-f', x: 3010, y: 110, props: { content: 'Far' } })
    lock('far-l')
    const was = onWire(shapes())
    const answer = await emDraws(stage({ adopt: ['far-f'] }))
    expect(answer).toMatchObject({ confirmed: true, errors: [], locked: ['far-l note "Far"'] })
    expect(onWire(shapes())).toMatchObject(was)
    expect(all().filter((shape) => shape.meta?.role === 'tray-item')).toHaveLength(4)
    // With nothing else to stage, there is no empty tray.
    const alone = await emDraws(stage({ idPrefix: 'u', items: [], adopt: ['far-f'] }))
    expect(alone.errors).toEqual(['stageArtifacts: Locked, so left alone: far-l'])
    expect(shapes()['u-frame']).toBeUndefined()
  })
})

it('a new tray row starts inside the frame when a locked item reaches out of it', () => {
  const op = (actionType, config) => ({ actionType, params: { id: config.id, type: 'note', config } })
  const item = (id, x) => ({ id, x, y: 100, w: 200, h: 100, meta: { role: 'tray-item' } })
  const locked = { id: 'l', type: 'note', locked: true, x: -150, y: 90, w: 400, h: 120, zIndex: 1, props: { content: 'Mine' }, meta: {} }
  const ops = [op('create', { id: 'f', x: 0, y: 0, w: 280, h: 240 }), op('create', item('n', 40))]
  const [frame, moved] = besideHeld(ops, [locked], { l: locked }).map((each) => each.params.config)
  expect(moved.x).toBe(40)
  expect(inside(frame, moved)).toBe(true)
  expect(meets(moved, locked)).toBe(false)
})

// ── Straight to the board engine ──────────────────────────────────────────────

const boardOf = (...list) => ({
  shapes: Object.fromEntries(list.map((shape, i) => [shape.id, { pageId: 'page-1', parentId: null, zIndex: i + 1, props: {}, meta: {}, ...shape }])),
  currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null,
})
const make = (type, config) => ({ actionType: 'create', params: { type, config } })
const clear = (...targets) => ({ actionType: 'manipulate', params: { operation: 'delete', targets, params: { reason: 'replace-layout-template' } } })

/** A redraw on a board, with its locked parts left as they are and undo back to the board. */
function redrawn(board, operations) {
  const held = Object.values(board.shapes).filter((shape) => shape.locked)
  const { board: after, receipt, inverse } = applyBoardBatch(board, { operations: keepInSight(operations, { held, shapes: board.shapes }) })
  expect(receipt.errors).toEqual([])
  expect(revertBoardBatch(after, inverse).shapes).toEqual(board.shapes)
  for (const shape of held) expect(after.shapes[shape.id]).toEqual(shape)
  return after.shapes
}

describe('a new part never covers a locked one to be in front of a locked panel', () => {
  const page = { id: 'p', type: 'frame', x: 0, y: 0, w: 800, h: 600, zIndex: 1 }
  const panel = { id: 'panel', type: 'primitive', parentId: 'p', x: 100, y: 100, w: 400, h: 300, zIndex: 4, locked: true, meta: { source: 'layout:x' } }
  const onIt = { id: 'on-it', type: 'text', parentId: 'p', x: 120, y: 300, w: 100, h: 30, zIndex: 6, props: { content: 'Old' } }
  const drawPage = make('frame', { id: 'p', x: 0, y: 0, w: 800, h: 600 })
  const text = (config) => make('text', { id: 'n', parentId: 'p', text: 'New', ...config })

  it.each([
    ['at the panel\'s own place', { x: 120, y: 120, w: 200, h: 60, zIndex: 4 }, { x: 110, y: 130, w: 250, h: 40 }],
    ['lower than the panel, reaching out of it', { x: 40, y: 120, w: 120, h: 60, zIndex: 3 }, { x: 60, y: 130, w: 250, h: 40 }],
    ['higher than the panel', { x: 120, y: 120, w: 200, h: 60, zIndex: 5 }, { x: 110, y: 130, w: 250, h: 40 }],
  ])('with a locked note %s', (_, was, box) => {
    const mine = { id: 'mine', type: 'note', parentId: 'p', locked: true, props: { content: 'Mine' }, ...was }
    const after = redrawn(boardOf(page, panel, mine, onIt), [clear('p', 'panel', 'mine', 'on-it'), drawPage, make('frame', { id: 'box', parentId: 'p', x: 90, y: 90, w: 300, h: 200 }), text(box)])
    expect(over('mine', after).filter((id) => id !== 'panel')).toEqual([])
    expect(after.n.zIndex).toBeGreaterThan(after.p.zIndex)
  })

  it('and is still in front of it when no locked part is in the way', () => {
    const mine = { id: 'mine', type: 'note', parentId: 'p', locked: true, x: 600, y: 120, w: 100, h: 60, zIndex: 3, props: { content: 'Mine' } }
    const after = redrawn(boardOf(page, panel, mine, onIt), [clear('p', 'panel', 'mine', 'on-it'), drawPage, text({ x: 110, y: 130, w: 250, h: 40 })])
    expect(after.n.zIndex).toBeGreaterThan(after.panel.zIndex)
  })

  it('on a styled page, over two redraws', async () => {
    const body = (heading) => ({ heading, items: [`${heading} words`, 'More'] })
    const columns = { type: 'columns', framed: true, columns: [body('Left'), body('Right')] }
    const step = (...blocks) => ({ op: 'composeStyledPages', pages: [{ title: 'First', blocks: [{ type: 'title', text: 'First' }, ...blocks] }] })
    const pageId = () => all().find((shape) => shape.type === 'frame' && !shape.parentId).id
    await draw(step(columns))
    // A column's items are one text, a line each.
    const leftWords = () => all().find((shape) => shape.type === 'text' && wordsOf(shape)?.startsWith('Left words'))
    const left = leftWords()
    const back = all().find((shape) => shape.type === 'primitive' && shape.h > 10 && inside(shape, left))
    lock(back.id)
    add({ id: 'dropped', type: 'note', parentId: pageId(), x: left.x + 10, y: left.y, w: 60, h: 40, zIndex: back.zIndex + 1, props: { content: 'Dropped' } })
    lock('dropped')
    await draw({ ...step(columns), replaceFrameId: pageId() })
    expect(over('dropped')).toEqual([])
    store().deleteShapes(['dropped'])
    const { parentId: _box, ...mine } = lock(leftWords().id)
    await draw({ ...step({ type: 'lede', text: 'A longer lede that goes first. '.repeat(6) }, columns, { type: 'lede', text: 'End' }), replaceFrameId: pageId() })
    // Its box is drawn further down now, so it is loose on the board.
    expect(onWire(shapes()[mine.id])).toMatchObject(mine)
    expect(over(mine.id).filter((id) => id !== back.id)).toEqual([])
  })
})

describe('a locked part in a plain frame in a page that gets shorter', () => {
  const page = { id: 'p', type: 'frame', x: 0, y: 0, w: 400, h: 700 }
  const card = { id: 'c', type: 'frame', parentId: 'p', x: 20, y: 450, w: 300, h: 200 }
  const mine = { id: 'l', type: 'note', parentId: 'c', x: 40, y: 480, w: 200, h: 120, locked: true, props: { content: 'Mine' } }
  const shorter = make('frame', { id: 'p', x: 0, y: 0, w: 400, h: 350 })
  const sameCard = make('frame', { id: 'c', parentId: 'p', x: 20, y: 450, w: 300, h: 200 })

  it('is still inside both', () => {
    const after = redrawn(boardOf(page, card, mine), [clear('p', 'c', 'l'), shorter, sameCard])
    expect(after.l.parentId).toBe('c')
    expect(after.c.parentId).toBe('p')
    for (const id of ['p', 'c']) expect(inside(after[id], after.l)).toBe(true)
  })

  it('is still inside all of them two frames down', () => {
    const deep = { ...card, id: 'd', parentId: 'c', x: 30, y: 460, w: 250, h: 160 }
    const after = redrawn(boardOf(page, card, deep, { ...mine, parentId: 'd' }), [clear('p', 'c', 'd', 'l'), shorter, sameCard, make('frame', { id: 'd', parentId: 'c', x: 30, y: 460, w: 250, h: 160 })])
    for (const id of ['p', 'c', 'd']) expect(inside(after[id], after.l)).toBe(true)
  })

  it('the page stays as short as planned when the locked part is not in it', () => {
    const board = boardOf(page, { ...card, locked: true, parentId: null }, { ...mine, locked: false })
    expect(redrawn(board, [clear('p'), shorter]).p.h).toBe(350)
  })
})

it.each([1e20, 2 ** 53, -1e20, 1e9 + 1])('a step cannot put a new item at %d in the stack', (at) => {
  const board = boardOf({ id: 'a', type: 'note', x: 0, y: 0, w: 90, h: 90 })
  const operations = ['n', 'top'].map((id) => ({ actionType: 'create', params: { type: 'note', stack: id === 'n' ? { at } : undefined, config: { id, x: 0, y: 0, w: 90, h: 90, text: id } } }))
  const { board: after, receipt } = applyBoardBatch(board, { operations })
  expect(receipt.errors).toEqual([])
  expect([after.shapes.n.zIndex, after.shapes.top.zIndex]).toEqual([2, 3])
})

describe('of two styled pages drawn again, each says for itself if it is a copy', () => {
  const page = (title) => ({ title, blocks: [{ type: 'title', text: title }, { type: 'lede', text: `${title} words.` }] })
  const step = { op: 'composeStyledPages', pages: [page('Ant'), page('Bee')] }
  const pageWith = (words) => saying(words)[0].parentId
  const markCopied = (list) => { for (const shape of list) store().updateShape(shape.id, { meta: { ...shape.meta, theirs: 'copy' } }) }

  it.each([['Ant', 'Bee'], ['Bee', 'Ant']])('a locked part on the copied page %s is not drawn a second time', async (copied, other) => {
    await draw(step)
    const [copy, plain] = [pageWith(`${copied} words.`), pageWith(`${other} words.`)]
    markCopied(all().filter((shape) => shape.id === copy || shape.parentId === copy))
    const was = lock(saying(`${copied} words.`)[0].id)
    const count = all().length
    await draw({ ...step, replace: [copy, plain] })
    expect(onWire(shapes()[was.id])).toEqual(was)
    expect(saying(`${copied} words.`)).toHaveLength(1)
    expect(all()).toHaveLength(count)
  })

  it('a copy pasted on the page that is no copy still does not stand in for a part', async () => {
    await draw(step)
    const [copy, plain] = [pageWith('Ant words.'), pageWith('Bee words.')]
    markCopied(all().filter((shape) => shape.id === copy || shape.parentId === copy))
    const original = saying('Bee words.')[0]
    add({ ...onWire(original), id: 'pasted', meta: { ...original.meta, theirs: 'copy' } })
    lock('pasted')
    await draw({ ...step, replace: [copy, plain] })
    expect(saying('Bee words.')).toHaveLength(2)
  })
})
