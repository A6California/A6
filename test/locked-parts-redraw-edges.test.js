/**
 * The edges of a redraw around locked parts (A6-661), from the review of #907:
 * what a batch may do to a locked item, locked panels, pages drawn somewhere
 * else, what Em is told, trays with groups and items of the person's, and the
 * stack over many redraws. Each redraw goes through the real tool, compiler,
 * bridge and board store. locked-parts-in-redraws.test.js has the plain cases.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { compileCanvasProgram } from '../server/agent-v2/canvas-program/compile.js'
import { DEFAULT_STYLE_ID } from '../server/agent-v2/style/defaultStyleCard.js'
import { handler as runProgram } from '../server/agent-v2/tools/executeCanvasProgram.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { applyBoardBatch } from '../src/canvas-engine/core/boardEngine.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { summarizeBatch } from '../src/runtime/bulk-approval.js'
import { executeLocalAction } from '../src/services/museLocalClient.js'
import { getBuiltInStyleCard } from '../src/vault/styles.js'
import { bridgeOnBoard, onWire, seedBoard } from './support/bridgeOnBoard.js'

const store = () => useCanvasStore.getState()
const shapes = () => store().shapes
const all = () => Object.values(shapes())
const wordsOf = (shape) => shape.props.content || shape.props.label || shape.props.title
const saying = (words) => all().filter((shape) => wordsOf(shape) === words && shape.type !== 'frame')
const pages = () => all().filter((shape) => shape.type === 'frame' && !shape.parentId).map((shape) => shape.id)
const note = (text) => ({ kind: 'note', text })

function compiled(step) {
  return compileCanvasProgram({
    program: { version: 1, steps: [step] }, mode: 'commit', styleCards: { [DEFAULT_STYLE_ID]: getBuiltInStyleCard() },
    storeState: { shapes: onWire(shapes()), currentPageId: 'page-1' },
  })
}

/** One program step as the window applies it. */
async function draw(step) {
  const { errors, operations } = compiled(step)
  expect(errors).toEqual([])
  const receipt = await executeLocalAction(createCanvasAdapter(null), 'batch', { batch: { id: 'tx', operations } })
  expect(receipt.errors).toEqual([])
  return receipt
}

/** One program step as Em's own tool runs it, with the answer she gets. */
async function emDraws(step) {
  const { bridge, copy } = bridgeOnBoard()
  return runProgram({ program: { version: 1, steps: [step] } }, { clientBridge: { applyCanvasBatch: (batch) => bridge.applyCanvasBatch(batch) }, getStoreState: () => copy })
}

function lock(id, words) {
  store().updateShape(id, { locked: true, ...(words ? { props: { content: words } } : {}) })
  return onWire(shapes()[id])
}

const inside = (outer, inner) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1
  && inner.x + inner.w <= outer.x + outer.w + 1 && inner.y + inner.h <= outer.y + outer.h + 1
const meets = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5

/** Is `a` painted over `b`? On one z-index the later one in the store is. */
const isOver = (a, b) => a.zIndex > b.zIndex || (a.zIndex === b.zIndex && all().indexOf(a) > all().indexOf(b))
const isPanel = (shape) => shape.type === 'primitive' && !wordsOf(shape) && shape.h > 10
const over = (id) => all().filter((shape) => shape.id !== id && shape.type !== 'group' && meets(shape, shapes()[id]) && isOver(shape, shapes()[id]))

/** Every part that says something is in front of the panels and frames it lies on, and inside the frame it is in. */
function expectAllInSight() {
  for (const shape of all().filter((each) => wordsOf(each) && !['frame', 'group'].includes(each.type))) {
    expect(over(shape.id).filter((each) => isPanel(each) || each.type === 'frame').map((each) => [shape.id, each.id])).toEqual([])
    if (shapes()[shape.parentId]?.type === 'frame') expect([shape.id, inside(shapes()[shape.parentId], shape)]).toEqual([shape.id, true])
  }
  expect(all().filter((shape) => shape.parentId && !shapes()[shape.parentId])).toEqual([])
  expect(all().filter((shape) => shape.type !== 'group' && !Number.isInteger(shape.zIndex))).toEqual([])
}

/** Draw a step, and check the locked parts are as they were, all is in sight, and undo puts the board back. */
async function redraw(step, locked) {
  const before = onWire(shapes())
  const receipt = await draw(step)
  for (const was of locked) expect(onWire(shapes()[was.id])).toEqual(was)
  expectAllInSight()
  const after = onWire(shapes())
  // A redraw that changes nothing leaves nothing to undo.
  if (JSON.stringify(after) === JSON.stringify(before)) return receipt
  history.undo()
  expect(onWire(shapes())).toEqual(before)
  history.redo()
  expect(onWire(shapes())).toEqual(after)
  return receipt
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  seedBoard()
})

describe('nothing in a batch gets past a lock', () => {
  const at = { x: 0, y: 0, w: 90, h: 90, pageId: 'page-1', parentId: null, props: {}, meta: {} }
  const boardOf = (...list) => ({ shapes: Object.fromEntries(list.map((shape, i) => [shape.id, { ...at, zIndex: i + 1, ...shape }])), currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null })
  const l = { id: 'l', type: 'note', locked: true }
  const remove = (id, stayIn) => ({ actionType: 'manipulate', params: { operation: 'delete', targets: [id], params: stayIn === undefined ? {} : { stayIn } } })
  const make = (type, config) => ({ actionType: 'create', params: { type, config: { id: 'f', x: 0, y: 0, w: 90, h: 90, ...config } } })
  const move = { actionType: 'manipulate', params: { operation: 'move', targets: ['f'], params: { dx: 500 } } }

  it('deleting a group leaves its locked item, whatever the step asks', () => {
    const board = boardOf({ id: 'g', type: 'group' }, { id: 'u', type: 'note', parentId: 'g' }, { ...l, parentId: 'g' })
    const { board: after, receipt } = applyBoardBatch(board, { operations: [remove('g', ['l'])] })
    expect(after.shapes.l).toEqual({ ...board.shapes.l, parentId: null })
    expect(receipt.operationResults[0].locked).toEqual(['l'])
  })

  const REUSES = { group: make('group', {}), 'auto layout': make('frame', { layout: { mode: 'stack' } }), note: make('note', { text: 'x' }), frame: make('frame', {}) }
  it.each(Object.keys(REUSES))('a frame deleted and made again as a %s does not take the locked item back', (kind) => {
    const board = boardOf({ id: 'f', type: 'frame' }, { ...l, parentId: 'f' })
    for (const then of [move, remove('f', ['l'])]) {
      const { board: after } = applyBoardBatch(board, { operations: [remove('f', ['l']), REUSES[kind], then] })
      expect(after.shapes.l).toEqual({ ...board.shapes.l, parentId: null })
    }
  })

  it('a delete with null in it is an ordinary delete', () => {
    const { board: after, receipt } = applyBoardBatch(boardOf({ id: 'f', type: 'frame' }, { ...l, parentId: 'f' }), { operations: [remove('f', null)] })
    expect(receipt.errors).toEqual([])
    expect(after.shapes.f).toBeUndefined()
    expect(after.shapes.l.parentId).toBe(null)
  })

  it('what a create says of the stack never touches another item', () => {
    const board = boardOf({ id: 'f', type: 'frame' }, { ...l, parentId: 'f' })
    for (const stack of [null, {}, { at: 'x', kept: 'l' }, { at: 1.5, kept: ['l', 'gone'] }, { at: -9, kept: ['f'] }]) {
      const { board: after, receipt } = applyBoardBatch(board, { operations: [{ actionType: 'create', params: { type: 'note', stack, config: { id: 'n', text: 'x' } } }] })
      expect(receipt.errors).toEqual([])
      expect(after.shapes).toMatchObject(board.shapes)
      expect(Number.isInteger(after.shapes.n.zIndex)).toBe(true)
    }
  })

  it('when the frame cannot be drawn again, the old one is still there with the locked item in it', async () => {
    await draw({ op: 'stageArtifacts', title: 'Picks', idPrefix: 't', items: [note('one'), note('two')] })
    const was = lock('t-s1-item-1')
    const { operations } = compiled({ op: 'stageArtifacts', title: 'Picks', replaceFrameId: 't-frame', items: [note('new')] })
    const broken = operations.map((op) => (op.params.config?.id === 't-frame' ? { ...op, params: { ...op.params, type: 'mindnode' } } : op))
    const board = { ...store(), shapes: onWire(shapes()) }
    const { board: after, receipt } = applyBoardBatch(board, { operations: broken })
    expect(receipt.success).toBe(false)
    expect(after.shapes['t-s1-item-1']).toEqual(was)
    expect(after.shapes['t-frame']).toEqual(board.shapes['t-frame'])
  })
})

describe('what is drawn on a locked panel is in front of it', () => {
  const stage = (items, more) => ({ op: 'stageArtifacts', title: 'Picks', finish: 'committed', idPrefix: 't', items, ...more })
  const two = [{ ...note('one'), section: 'A' }, { ...note('two'), section: 'A' }, { ...note('three'), section: 'B' }, { ...note('four'), section: 'B' }]

  it.each([
    ['the title and a panel', [note('one'), note('two')], ['t-title', 't-s1-panel']],
    ['an item and the other group\'s panel', two, ['t-s1-item-1', 't-s2-panel']],
    ['a panel and an item on it', [note('one'), note('two')], ['t-s1-panel', 't-s1-item-1']],
    ['every panel and title', two, ['t-title', 't-s1-panel', 't-s2-panel', 't-s1-label']],
  ])('a kept tray with %s locked', async (_, items, ids) => {
    await draw(stage(items))
    const locked = ids.map((id) => lock(id))
    await redraw(stage(items, { replaceFrameId: 't-frame' }), locked)
    for (const { text } of items) expect(saying(text)).toHaveLength(1)
    // Each part has a place of its own.
    expect(new Set(all().map((shape) => shape.zIndex)).size).toBe(all().length)
  })

  it('a styled page with its title and a framed column locked', async () => {
    const body = (heading) => ({ heading, items: [`${heading} words`, 'More'] })
    const step = { op: 'composeStyledPages', pages: [{ title: 'First', blocks: [{ type: 'title', text: 'First' }, { type: 'columns', framed: true, columns: [body('Left'), body('Right')] }] }] }
    await draw(step)
    const panels = all().filter((shape) => isPanel(shape) && all().some((each) => each.type === 'text' && each.zIndex > shape.zIndex && inside(shape, each)))
    expect(panels.length).toBeGreaterThan(0)
    const locked = [lock(saying('First')[0].id), lock(panels[0].id)]
    const count = all().length
    await redraw({ ...step, replaceFrameId: pages()[0] }, locked)
    expect(all()).toHaveLength(count)
  })

  it('a new part that does not touch the locked one is not moved behind it', async () => {
    await draw(stage([note('one'), note('two')]))
    const was = lock('t-title')
    await redraw(stage([note('one'), note('two')], { replaceFrameId: 't-frame' }), [was])
    for (const id of ['t-s1-panel', 't-s1-label', 't-s1-item-1']) expect(shapes()[id].zIndex).toBeGreaterThan(was.zIndex)
  })
})

describe('a page drawn again somewhere else leaves its locked part where it is, in sight', () => {
  const content = { title: 'Kiln', headline: 'Fire', quote: 'Hot', footer: 'End' }
  const template = { op: 'applyTemplate', templateId: 'magazine-3col', content }

  it('a template', async () => {
    await draw({ ...template, origin: { x: 100, y: 100 } })
    const [page] = pages()
    const { parentId, ...was } = lock(saying('Fire')[0].id)
    expect(parentId).toBe(page)
    const receipt = await redraw({ ...template, replaceFrameId: page, origin: { x: 2000, y: 100 } }, [{ ...was, parentId: null }])
    expect(shapes()[page].x).toBe(2000)
    expect(over(was.id)).toEqual([])
    // The new page is whole: the locked part is not on it.
    expect(saying('Fire')).toHaveLength(2)
    expect(receipt.operationResults.flatMap((line) => line.locked || [])).toContain(was.id)
  })

  it('a template moved a little, with the locked part still on it, keeps it', async () => {
    await draw({ ...template, origin: { x: 100, y: 100 } })
    const was = lock(saying('Hot')[0].id)
    await redraw({ ...template, replaceFrameId: pages()[0], origin: { x: 90, y: 90 } }, [was])
    expect(saying('Hot')).toHaveLength(1)
  })

  it.each([['with an adopted item', ['t-s1-item-2']], ['with new items only', []]])('a tray %s', async (_, adopt) => {
    await draw({ op: 'stageArtifacts', title: 'Picks', idPrefix: 't', items: ['one', 'two', 'three'].map(note) })
    const { parentId: _frame, ...was } = lock('t-s1-item-1', 'Mine')
    await redraw({ op: 'stageArtifacts', title: 'Picks', replaceFrameId: 't-frame', origin: { x: 5000, y: 100 }, items: [note('new')], adopt }, [{ ...was, parentId: null }])
    expect(pages()).toHaveLength(1)
    expect(shapes()[pages()[0]].x).toBe(5000)
    for (const id of [...adopt, saying('new')[0].id]) expect(shapes()[id].parentId).toBe(pages()[0])
  })

  it('a tray that only takes in what is locked says so, and is not moved', async () => {
    await draw({ op: 'stageArtifacts', title: 'Picks', idPrefix: 't', items: ['one', 'two'].map(note) })
    lock('t-s1-item-1')
    const { errors, operations } = compiled({ op: 'stageArtifacts', replaceFrameId: 't-frame', origin: { x: 5000, y: 100 }, items: [], adopt: ['t-s1-item-1'] })
    expect(operations).toEqual([])
    expect(errors).toEqual(['stageArtifacts: Locked, so left alone: t-s1-item-1'])
  })

  it('a styled page: only the pages drawn in place keep their locked parts', async () => {
    const page = (title) => ({ title, blocks: [{ type: 'title', text: title }, { type: 'lede', text: `${title} words.` }] })
    const step = { op: 'composeStyledPages', pages: [page('Ant'), page('Bee')] }
    await draw(step)
    const { parentId: _page, ...was } = lock(saying('Ant words.')[0].id)
    await redraw({ ...step, replace: pages(), origin: { x: 100, y: 4000 } }, [{ ...was, parentId: null }])
    expect(saying('Ant words.')).toHaveLength(2)
  })
})

describe('Em is told which locked parts stood in', () => {
  const template = { op: 'applyTemplate', templateId: 'magazine-3col', content: { title: 'Kiln', headline: 'Fire' } }

  it('when every part of a template is locked', async () => {
    await draw(template)
    const [page] = pages()
    const locked = all().filter((shape) => shape.id !== page).map((shape) => lock(shape.id))
    const answer = await emDraws({ ...template, content: { title: 'New', headline: 'Words' }, replaceFrameId: page })
    expect(answer.locked).toHaveLength(locked.length)
    expect(answer.warnings[0]).toMatch(/^Left alone because locked: /)
    for (const was of locked) expect(onWire(shapes()[was.id])).toEqual(was)
  })

  it('when a tray\'s own parts and one item are locked', async () => {
    await draw({ op: 'stageArtifacts', title: 'Picks', idPrefix: 't', items: [note('one'), note('two')] })
    const locked = all().filter((shape) => shape.parentId && shape.id !== 't-s1-item-2').map((shape) => lock(shape.id))
    const answer = await emDraws({ op: 'stageArtifacts', title: 'New words', replaceFrameId: 't-frame', items: [], adopt: ['t-s1-item-2'] })
    expect(answer.locked).toHaveLength(locked.length)
    expect(answer.warnings[0]).toContain('t-title text "Picks"')
  })
})

describe('trays', () => {
  const stage = (items, more) => ({ op: 'stageArtifacts', title: 'Picks', idPrefix: 't', items, ...more })
  const again = (items, more) => stage(items, { replaceFrameId: 't-frame', ...more })

  it('a new item is only the locked one when it is of its kind and in its group', async () => {
    await draw(stage([{ ...note('Sync'), section: 'Keep' }]))
    const was = lock('t-s1-item-1')
    await redraw(again([{ kind: 'document', title: 'Sync', section: 'Cut' }, { ...note('Sync'), section: 'Cut' }, { ...note('Sync'), section: 'Keep' }]), [was])
    const items = all().filter((shape) => shape.meta.role === 'tray-item')
    expect(items.map((shape) => [shape.type, shape.meta.section]).toSorted()).toEqual([['document', 'Cut'], ['note', 'Cut'], ['note', 'Keep']])
    expect(saying('Cut · 2')).toHaveLength(1)
  })

  it.each([
    ['shape', { kind: 'shape', label: 'Option A' }, 'primitive'],
    ['document', { kind: 'document', title: 'Plan', content: 'Do it' }, 'document'],
    ['long note', note(`${'Many words '.repeat(60)}end`), 'note'],
  ])('a locked %s is not staged a second time', async (_, item, type) => {
    await draw(stage([item]))
    const was = lock('t-s1-item-1')
    await redraw(again([item]), [was])
    expect(all().filter((shape) => shape.type === type && shape.meta.role === 'tray-item')).toHaveLength(1)
  })

  it.each([
    ['staged again', again(['one', 'two', 'three', 'four'].map(note))],
    ['kept', { op: 'keepTray', frameId: 't-frame' }],
  ])('a locked group of items in a tray that is %s is not an error', async (_, step) => {
    await draw(stage(['one', 'two', 'three', 'four'].map(note)))
    const group = lock(store().groupShapes(['t-s1-item-1', 't-s1-item-2']))
    const answer = await emDraws(step)
    expect(answer).toMatchObject({ confirmed: true, errors: [] })
    expect(answer.warnings.filter((line) => line.includes('mismatch'))).toEqual([])
    expect(onWire(shapes()[group.id])).toEqual(group)
    expectAllInSight()
  })

  it.each([['alone', []], ['with a new item', [note('new')]]])('the person\'s own locked note is taken in %s', async (_, items) => {
    await draw(stage(['one', 'two'].map(note)))
    const { x, y } = shapes()['t-s1-item-1']
    store().addShape({ id: 'dropped', type: 'note', parentId: 't-frame', x, y, w: 150, h: 100, props: { content: 'Dropped' } })
    const was = lock('dropped')
    const answer = await emDraws(again(items, { adopt: ['dropped'] }))
    expect(answer).toMatchObject({ confirmed: true, errors: [], locked: ['dropped note "Dropped"'] })
    expect(onWire(shapes().dropped)).toEqual(was)
    expectAllInSight()
  })
})

const timeline = (title, steps) => ({ op: 'composeRecipe', recipe: 'timeline', inputs: { title, steps } })
const replacing = (step, page) => ({ ...step, replace: page })

it('two pages drawn again in turn stay where they are in the stack', async () => {
  const steps = [timeline('A', [{ label: 'Mon', items: ['One'] }]), timeline('B', [{ label: 'Tue', items: ['Two'] }])]
  for (const step of steps) await draw(step)
  const ids = [all().find((shape) => shape.type === 'frame' && !shape.parentId && inside(shape, saying('One')[0])).id]
  ids.push(pages().find((id) => id !== ids[0]))
  const locked = [lock(saying('One')[0].id), lock(saying('Two')[0].id)]
  const round = async () => { for (const [i, step] of steps.entries()) await redraw(replacing(step, ids[i]), locked) }
  const lowest = () => Math.min(...all().map((shape) => shape.zIndex))
  await round()
  const first = lowest()
  for (let i = 0; i < 20; i += 1) await round()
  expect(lowest()).toBe(first)
})

it('a rewritten, locked item stands in for its own, when another card still has the words it had', async () => {
  const step = timeline('Trip', [{ label: 'Mon', items: ['One'] }, { label: 'Tue', items: ['One'] }])
  await draw(step)
  const mon = saying('One').toSorted((a, b) => a.x - b.x || a.y - b.y)[0]
  const was = lock(mon.id, 'Mine')
  const count = all().length
  await redraw(replacing(step, pages()[0]), [was])
  expect(all()).toHaveLength(count)
  expect(saying('One')).toHaveLength(1)
})

it('a locked part stands in on its own page only, not in the same slot of another', async () => {
  const page = (title) => ({ title, blocks: [{ type: 'title', text: title }, { type: 'lede', text: `${title} words.` }] })
  const step = { op: 'composeStyledPages', pages: [page('Ant'), page('Bee')] }
  await draw(step)
  const was = lock(saying('Bee words.')[0].id, 'Mine')
  const count = all().length
  await redraw({ ...step, replace: pages() }, [was])
  expect(all()).toHaveLength(count)
  expect(saying('Ant words.')).toHaveLength(1)
  expect(saying('Bee words.')).toHaveLength(0)
})

it('a locked part does not stand in for one of the same name in another card', async () => {
  const card = (name) => ({ type: 'stack', name, fill: '#ffffff', children: [{ type: 'text', name: 'Lead', text: `${name} lead` }] })
  const page = (...names) => ({ op: 'composeLayout', layout: { type: 'row', children: names.map(card) } })
  await draw(page('Ant', 'Bee'))
  // Names are numbered through the page: this one is "Lead 2", and so is the middle card's in the new page.
  const was = lock(saying('Bee lead')[0].id, 'Mine')
  const before = onWire(shapes())
  await draw({ ...page('Ant', 'Cat', 'Bee'), replace: pages()[0] })
  expect(onWire(shapes()[was.id])).toMatchObject({ locked: true, props: was.props, x: was.x, y: was.y })
  expect(saying('Ant lead')).toHaveLength(1)
  expect(saying('Cat lead')).toHaveLength(1)
  history.undo()
  expect(onWire(shapes())).toEqual(before)
})

it('a card the person recoloured is still counted as theirs, and the locked part in it stays in sight', async () => {
  const step = { op: 'composeLayout', layout: { type: 'stack', children: [{ type: 'stack', name: 'Card', fill: '#ffffff', children: [{ type: 'text', text: 'Body' }, { type: 'text', text: 'More' }] }] } }
  await draw(step)
  const { parentId: card, ...was } = lock(saying('Body')[0].id)
  store().updateShape(card, { props: { background: '#ff0000' } })
  const again = { ...step, replace: pages()[0] }
  expect(summarizeBatch(compiled(again), { shapes: onWire(shapes()) }).counts.delete).toBe(1)
  await redraw(again, [{ ...was, parentId: null }])
  expect(over(was.id)).toEqual([])
})
