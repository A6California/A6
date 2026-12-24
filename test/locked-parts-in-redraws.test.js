/**
 * A part the person locked stays in sight, untouched, when A6 draws its page
 * or tray again, and Em is told (A6-661). Each redraw goes through the real
 * tool, compiler, bridge and board store.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { compileCanvasProgram } from '../server/agent-v2/canvas-program/compile.js'
import { planKeepTray } from '../server/agent-v2/layout/trayKeep.js'
import { handler as changeBoard } from '../server/agent-v2/tools/changeBoard.js'
import { handler as runProgram } from '../server/agent-v2/tools/executeCanvasProgram.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { layoutPatches } from '../src/canvas-engine/layout/flowLayout.js'
import { executeLocalAction } from '../src/services/museLocalClient.js'
import { DEFAULT_STYLE_ID } from '../server/agent-v2/style/defaultStyleCard.js'
import { getBuiltInStyleCard } from '../src/vault/styles.js'
import { bridgeOnBoard, onWire, seedBoard } from './support/bridgeOnBoard.js'

const store = () => useCanvasStore.getState()
const shapes = () => store().shapes
const all = () => Object.values(shapes())
const saying = (words) => all().find((shape) => (shape.props.content ?? shape.props.label) === words && shape.type !== 'frame')
const pageId = () => all().find((shape) => shape.type === 'frame' && !shape.parentId).id

/** One program step as the window applies it. */
async function draw(step) {
  const compiled = compileCanvasProgram({
    program: { version: 1, steps: [step] }, mode: 'commit', styleCards: { [DEFAULT_STYLE_ID]: getBuiltInStyleCard() },
    storeState: { shapes: onWire(shapes()), currentPageId: 'page-1' },
  })
  expect(compiled.errors).toEqual([])
  return apply(compiled.operations)
}

async function apply(operations) {
  const receipt = await executeLocalAction(createCanvasAdapter(null), 'batch', { batch: { id: 'tx', operations } })
  expect(receipt.errors).toEqual([])
  return receipt
}

/** One program step as Em's own tool runs it, with the answer she gets. */
async function emDraws(step) {
  const { bridge, copy } = bridgeOnBoard()
  // Only the changes: there is no window here to take a picture of.
  const clientBridge = { applyCanvasBatch: (batch) => bridge.applyCanvasBatch(batch) }
  return runProgram({ program: { version: 1, steps: [step] } }, { clientBridge, getStoreState: () => copy })
}

const inside = (outer, inner) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1
  && inner.x + inner.w <= outer.x + outer.w + 1 && inner.y + inner.h <= outer.y + outer.h + 1
const meets = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5
const covering = (id) => all().filter((shape) => shape.id !== id && shape.type !== 'group' && shape.zIndex > shapes()[id].zIndex && meets(shape, shapes()[id])).map((shape) => shape.id)
const lyingUnder = (id) => all().filter((shape) => shape.id !== id && shape.type !== 'frame' && meets(shape, shapes()[id])).map((shape) => shape.id)
const orphans = () => all().filter((shape) => shape.parentId && !shapes()[shape.parentId]).map((shape) => shape.id)

/** Lock a part, with the person's words in it when given. Returns it as it then is. */
function lock(id, words) {
  store().updateShape(id, { locked: true, ...(words ? { props: { content: words } } : {}) })
  return onWire(shapes()[id])
}

/** The locked part is as it was, nothing lies over it, it is in its frame, and no item points at a frame that is gone. */
function expectInSight(was) {
  expect(onWire(shapes()[was.id])).toEqual(was)
  expect(covering(was.id)).toEqual([])
  if (was.parentId) expect(inside(shapes()[was.parentId], was)).toBe(true)
  expect(orphans()).toEqual([])
  // The browser ignores a z-index that is not a whole number.
  expect(all().filter((shape) => shape.type !== 'group' && !Number.isInteger(shape.zIndex))).toEqual([])
  // Every part is above the frame it is in, or the frame would hide it.
  const behind = all().filter((shape) => shapes()[shape.parentId]?.type === 'frame' && shape.zIndex <= shapes()[shape.parentId].zIndex)
  expect(behind.map((shape) => shape.id)).toEqual([])
}

const STEPS = [{ label: 'Mon', items: ['One', 'Two'] }, { label: 'Tue', items: ['Three'] }]
const TREE = { type: 'stack', children: [{ type: 'text', name: 'Lead', text: 'Lead' }, { type: 'stack', fill: '#ffffff', children: [{ type: 'text', text: 'Body' }, { type: 'text', text: 'More' }] }] }
const TEMPLATE = { op: 'applyTemplate', templateId: 'magazine-3col', content: { title: 'Kiln', headline: 'Fire', quote: 'Hot', footer: 'End' } }
const note = (text) => ({ kind: 'note', text })
const KINDS = {
  layout: { step: { op: 'composeLayout', layout: TREE }, part: 'Body' },
  recipe: { step: { op: 'composeRecipe', recipe: 'timeline', inputs: { title: 'Trip', steps: STEPS } }, part: 'One' },
  'styled page': { step: { op: 'composeStyledPages', pages: [{ title: 'First', blocks: [{ type: 'title', text: 'First' }, { type: 'lede', text: 'Slow down.' }] }] }, part: 'Slow down.' },
  template: { step: TEMPLATE, part: 'Fire' },
  tray: { step: { op: 'stageArtifacts', title: 'Picks', items: ['one', 'two', 'three'].map(note) }, part: 'one' },
}
const again = (step) => ({ ...step, replace: pageId(), replaceFrameId: pageId() })

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  seedBoard()
})

describe.each(Object.keys(KINDS))('%s drawn again', (kind) => {
  const { step, part } = KINDS[kind]

  it.each([['as A6 wrote it', undefined], ['rewritten by the person', 'My own words']])('a locked part %s stands in its slot, once, in sight, and undo takes the redraw back', async (_, words) => {
    await draw(step)
    const was = lock(saying(part).id, words)
    const count = all().length
    const before = onWire(shapes())
    const layOn = lyingUnder(was.id).length
    await draw(again(step))
    expectInSight(was)
    // No second one was drawn for its slot, over it or under it.
    expect(all()).toHaveLength(count)
    expect(lyingUnder(was.id)).toHaveLength(layOn)
    history.undo()
    expect(onWire(shapes())).toEqual(before)
  })

  it('Em\'s answer names it', async () => {
    await draw(step)
    const was = lock(saying(part).id, 'My own words')
    const answer = await emDraws(again(step))
    expectInSight(was)
    expect(answer.confirmed).toBe(true)
    expect(answer.locked).toEqual([`${was.id} ${was.type} "My own words"`])
    expect(answer.warnings[0]).toBe(`Left alone because locked: ${was.id} ${was.type} "My own words"`)
  })
})

describe('a locked part and the auto layout around it', () => {
  it.each(['layout', 'recipe'])('%s: the canvas has nothing to move once the page is drawn again', async (kind) => {
    const { step, part } = KINDS[kind]
    await draw(step)
    store().updateShapes(layoutPatches(all()))
    const was = lock(saying(part).id)
    await draw(again(step))
    expect(layoutPatches(all()).filter(({ id }) => id === was.id)).toEqual([])
  })

  it('new items beside it are all drawn, and its box makes room', async () => {
    const { step } = KINDS.recipe
    await draw(step)
    const was = lock(saying('Two').id, 'Mine')
    await draw({ ...again(step), inputs: { steps: [{ label: 'Mon', items: ['Zero', 'One', 'Two'] }, STEPS[1]] } })
    expectInSight(was)
    for (const words of ['Zero', 'One']) expect(saying(words)).toBeTruthy()
    store().updateShapes(layoutPatches(all()))
    expect(lyingUnder(was.id)).toEqual([])
  })

  it('a locked part whose box is gone from the new page is loose on the board, over what is drawn there', async () => {
    const { step } = KINDS.recipe
    await draw(step)
    const { parentId: _box, ...was } = lock(saying('Three').id)
    await draw({ ...again(step), inputs: { steps: [{ label: 'Only', items: ['A'] }] } })
    expect(onWire(shapes()[was.id])).toEqual({ ...was, parentId: null })
    expect(covering(was.id)).toEqual([])
  })

  it('a locked card keeps what it holds and stands for the whole new one, and two locked parts are both in sight', async () => {
    const { step } = KINDS.recipe
    await draw(step)
    const card = lock(shapes()[saying('One').id].parentId)
    const other = lock(saying('Three').id)
    const held = all().filter((shape) => shape.parentId === card.id).map(onWire)
    const count = all().length
    await draw(again(step))
    expect(all()).toHaveLength(count)
    expect(onWire(shapes()[card.id])).toEqual(card)
    for (const shape of held) expectInSight(shape)
    expectInSight(other)
  })

  it('a locked group stands for the parts in it, and is still in its box', async () => {
    const { step } = KINDS.recipe
    await draw(step)
    const count = all().length
    const group = lock(store().groupShapes([saying('One').id, saying('Two').id]))
    const parts = [onWire(saying('One')), onWire(saying('Two'))]
    await draw(again(step))
    expect(all()).toHaveLength(count + 1)
    expect(onWire(shapes()[group.id])).toEqual(group)
    expect(shapes()[group.parentId].type).toBe('frame')
    for (const part of parts) expectInSight(part)
  })

  it('a link arrow is tied to the locked screen, and does not cross over it', async () => {
    const screens = [{ name: 'A', parts: [{ button: 'Go', to: 'B' }] }, { name: 'B', parts: [{ text: 'Hi' }] }]
    const step = { op: 'composeRecipe', recipe: 'screens', inputs: { title: 'Flow', screens } }
    await draw(step)
    const arrow = all().find((shape) => shape.type === 'arrow')
    const screen = lock(arrow.props.endBinding.shapeId)
    store().deleteShapes([arrow.id])
    await draw(again(step))
    const [drawn] = all().filter((shape) => shape.type === 'arrow')
    expect(drawn.props.endBinding.shapeId).toBe(screen.id)
    expect(drawn.zIndex).toBeLessThan(shapes()[screen.id].zIndex)
    expect(onWire(shapes()[screen.id])).toEqual(screen)
  })
})

it('drawn again many times, a locked part stays in sight and the parts keep their own places in the stack', async () => {
  const { step, part } = KINDS.recipe
  await draw(step)
  const was = lock(saying(part).id)
  for (let i = 0; i < 40; i += 1) await draw(again(step))
  expectInSight(was)
  expect(new Set(all().map((shape) => shape.zIndex)).size).toBe(all().length)
})

it('change_board compose answers with the locked part by name', async () => {
  await draw(KINDS.recipe.step)
  const was = lock(saying('One').id, 'My own words')
  const { bridge, copy } = bridgeOnBoard()
  const answer = await changeBoard({ changes: [{ op: 'compose', recipe: 'timeline', replace: pageId(), inputs: { steps: STEPS } }] }, { clientBridge: bridge, getStoreState: () => copy })
  expectInSight(was)
  expect(answer.locked).toEqual([`${was.id} text "My own words"`])
  expect(answer.summary).toContain(`Left alone because locked: ${was.id} text "My own words". Nothing to fix or send again; the person can unlock it.`)
})

it('a template series drawn a second time leaves the first, with its locked part, as it was', async () => {
  const series = { op: 'applyTemplateSeries', templateId: 'magazine-3col', idPrefix: 'p', pages: [{ content: { title: 'A', headline: 'Fire' } }, { content: { title: 'B' } }] }
  await draw(series)
  const was = lock(saying('Fire').id, 'Mine')
  const before = onWire(shapes())
  const over = covering(was.id)
  await draw(series)
  expect(onWire(shapes())).toMatchObject(before)
  expect(covering(was.id)).toEqual(over)
})

it('text on a panel the person locked is still drawn on it', async () => {
  await draw({ op: 'stageArtifacts', title: 'Picks', finish: 'committed', idPrefix: 't', items: ['one', 'two'].map(note) })
  const was = lock('t-s1-panel')
  await draw({ op: 'stageArtifacts', title: 'Picks', finish: 'committed', replaceFrameId: 't-frame', items: ['one', 'two'].map(note) })
  expect(onWire(shapes()['t-s1-panel'])).toEqual(was)
  for (const words of ['one', 'two']) expect(saying(words).zIndex).toBeGreaterThan(was.zIndex)
})

describe('trays', () => {
  const stage = (items, more) => draw({ op: 'stageArtifacts', title: 'Picks', idPrefix: 'tray-a', items: items.map(note), ...more })

  it('new items are all staged beside a locked one, in a frame that holds them', async () => {
    await stage(['one', 'two', 'three', 'four'])
    const was = lock('tray-a-s1-item-2', 'Mine')
    await stage(['a', 'b', 'c', 'd', 'e'], { replaceFrameId: 'tray-a-frame' })
    expectInSight(was)
    const items = all().filter((shape) => shape.meta.role === 'tray-item')
    expect(items.map((shape) => shape.props.content).toSorted()).toEqual(['Mine', 'a', 'b', 'c', 'd', 'e'])
    for (const item of items) {
      expect(items.filter((each) => each !== item && meets(each, item))).toEqual([])
      expect(inside(shapes()['tray-a-frame'], item)).toBe(true)
    }
  })

  it('an adopted item is not laid over a locked one', async () => {
    await stage(['one', 'two', 'three'])
    const was = lock('tray-a-s1-item-1')
    await stage(['new'], { replaceFrameId: 'tray-a-frame', adopt: ['tray-a-s1-item-3'] })
    expectInSight(was)
    expect(lyingUnder(was.id)).toEqual([])
  })

  const keep = () => planKeepTray({ shapes: onWire(shapes()), frameId: 'tray-a-frame' }).operations

  it.each([['item', 'tray-a-s1-item-1'], ['title', 'tray-a-title'], ['group name', 'tray-a-s1-label']])('Keep this leaves a locked %s in sight, and undo puts the tray back', async (_, id) => {
    await stage(['one', 'two', 'three'])
    const was = lock(id)
    const before = onWire(shapes())
    const receipt = await apply(keep())
    expectInSight(was)
    expect(receipt.operationResults.flatMap((line) => line.locked || [])).toContain(id)
    const items = all().filter((shape) => shape.meta.role === 'tray-item')
    for (const item of items) expect(items.filter((each) => each !== item && meets(each, item))).toEqual([])
    history.undo()
    expect(onWire(shapes())).toEqual(before)
  })

  it('Keep this through Em\'s tool names it and is not an error', async () => {
    await stage(['one', 'two', 'three'])
    const was = lock('tray-a-s1-item-2', 'Mine')
    const answer = await emDraws({ op: 'keepTray', frameId: 'tray-a-frame' })
    expectInSight(was)
    expect(answer).toMatchObject({ errors: [], confirmed: true, locked: ['tray-a-s1-item-2 note "Mine"'] })
  })

  it('Keep this keeps a tray in which every item is locked', async () => {
    await stage(['one', 'two'])
    const locked = [lock('tray-a-s1-item-1'), lock('tray-a-s1-item-2')]
    await apply(keep())
    for (const was of locked) expectInSight(was)
    expect(shapes()['tray-a-frame'].meta.tray.finish).toBe('committed')
  })
})
