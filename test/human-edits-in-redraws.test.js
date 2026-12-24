/**
 * A person's edit or copy of a part A6 drew is the person's work when A6 draws
 * the page or tray again (A6-661). Each redraw is compiled by the real
 * compiler, counted by the Apply card and applied on the real board store.
 */
import { rm } from 'node:fs/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { compileCanvasProgram } from '../server/agent-v2/canvas-program/compile.js'
import { planKeepTray } from '../server/agent-v2/layout/trayKeep.js'
import { compileChanges } from '../server/agent-v2/tools/changeBoard.js'
import { initVault } from '../src/commands/init.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { applyBoardBatch } from '../src/canvas-engine/core/boardEngine.js'
import { history, updateShapesCommand } from '../src/canvas-engine/core/history.js'
import { isPersonsWork } from '../src/canvas-engine/core/ownership.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { pasteShapeCopies } from '../src/canvas-engine/utils/pasteShapeCopies.js'
import { needsApproval, summarizeBatch } from '../src/runtime/bulk-approval.js'
import { executeLocalAction } from '../src/services/museLocalClient.js'
import { loadCanvas, saveCanvas } from '../src/storage/store.js'
import { tempCtx } from './helpers.js'
import { onWire, seedBoard } from './support/bridgeOnBoard.js'

const STEPS = [{ label: 'Mon', items: ['One', 'Two'] }, { label: 'Tue', items: ['Three'] }, { label: 'Wed', items: ['Four'] }]
const store = () => useCanvasStore.getState()
const shapes = () => store().shapes
const all = () => Object.values(shapes())
const theirs = () => all().filter(isPersonsWork).map((shape) => shape.id)
const saying = (words) => all().find((shape) => shape.type === 'text' && shape.props.content === words)

/** Em's list of steps, counted by the card and then put on the board. */
async function em(operations) {
  const before = onWire(shapes())
  const summary = summarizeBatch({ operations }, { shapes: before })
  const receipt = await executeLocalAction(createCanvasAdapter(null), 'batch', { batch: { id: 'tx', operations } })
  expect(receipt.errors).toEqual([])
  return { summary, asks: needsApproval(summary, 'deletes'), before }
}

function change(...changes) {
  const compiled = compileChanges({ changes }, { shapes: onWire(shapes()) })
  expect(compiled.error).toBeUndefined()
  return em(compiled.operations)
}

function program(step) {
  const compiled = compileCanvasProgram({ program: { version: 1, steps: [step] }, mode: 'commit', storeState: { shapes: onWire(shapes()), currentPageId: 'page-1' } })
  expect(compiled.errors).toEqual([])
  return em(compiled.operations)
}

/** A timeline Em drew. Returns its page id. */
async function timeline() {
  await change({ op: 'compose', recipe: 'timeline', inputs: { title: 'Trip', steps: STEPS } })
  return all().find((shape) => shape.type === 'frame' && !shape.parentId).id
}
const redraw = (page, steps = STEPS) => change({ op: 'compose', recipe: 'timeline', replace: page, inputs: { steps } })

const personWrites = (words, next) => {
  const { id } = saying(words)
  history.execute(updateShapesCommand(store(), [{ id, props: { content: next } }]))
  return id
}
const copy = (...ids) => pasteShapeCopies(useCanvasStore, ids.map((id) => shapes()[id]), { dx: 5, dy: 5 }).newIds

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  seedBoard()
})

describe('whose a part is', () => {
  it('a page A6 drew is hers, and so is one she draws again: no part counts as deleted', async () => {
    const page = await timeline()
    expect(theirs()).toEqual([])
    const { summary, asks } = await redraw(page, STEPS.slice(0, 1))
    expect(summary.counts.delete).toBe(0)
    expect(asks).toBe(false)
    expect(theirs()).toEqual([])
  })

  it('what Em writes and styles stays hers, through every one of her steps', async () => {
    await timeline()
    const { id } = saying('One')
    await change({ op: 'update', id, text: 'Uno' })
    expect(shapes()[id].props.content).toBe('Uno')
    await em([{ actionType: 'manipulate', params: { operation: 'style', targets: [id], params: { color: '#ff0000' } } }])
    expect(shapes()[id].props.color).toBe('#ff0000')
    expect(theirs()).toEqual([])
    history.undo()
    history.undo()
    expect(shapes()[id].props.content).toBe('One')
    expect(theirs()).toEqual([])
  })

  it('a connector Em restyles stays hers, and one the person restyles is theirs', async () => {
    await change({ op: 'compose', recipe: 'screens', inputs: { title: 'Flow', screens: [{ name: 'A', parts: [{ button: 'Go', to: 'B' }] }, { name: 'B', parts: [{ text: 'Hi' }] }] } })
    const { id } = all().find((shape) => shape.type === 'arrow')
    const restyle = (color) => executeLocalAction(createCanvasAdapter(null), 'manipulate', { operation: 'connector', targets: [id], params: { color, label: 'next' } })
    await restyle('#00ff00')
    expect(shapes()[id].props).toMatchObject({ color: '#00ff00', label: 'next' })
    expect(theirs()).toEqual([])
    store().updateShape(id, { props: { label: 'mine' } })
    await restyle('#0000ff')
    expect(theirs()).toEqual([id])
  })

  it('what the canvas writes on its own is nobody\'s edit: place, fitted height, a picture\'s address and description, a drawn diagram', async () => {
    await timeline()
    for (const { id } of all()) {
      store().updateShape(id, {
        x: 7, y: 7, w: 300, h: 300, rotation: 0,
        props: { fixedHeight: undefined, _userMinH: undefined, src: 'a6-asset://x', naturalWidth: 9, svg: '<svg/>', lastGoodOutput: '<svg/>' },
        meta: { visualSummary: 'A cat' },
      })
    }
    expect(theirs()).toEqual([])
  })

  it('a person\'s words or colour make it theirs, one undo gives it back, and redo takes it again', async () => {
    await timeline()
    const id = personWrites('One', 'My own words')
    expect(theirs()).toEqual([id])
    history.undo()
    expect(theirs()).toEqual([])
    history.redo()
    expect(theirs()).toEqual([id])
    store().updateShape(saying('Two').id, { props: { color: '#123456' } })
    expect(theirs()).toHaveLength(2)
  })

  it('stays theirs when Em changes it afterwards, and says still where it came from', async () => {
    await timeline()
    const id = personWrites('One', 'My own words')
    await change({ op: 'update', id, text: 'Em tidied this' })
    expect(theirs()).toEqual([id])
    expect(shapes()[id].meta.source).toBe('layout:compose-layout')
  })

  it('a copy is theirs and the original is not; a copy Em makes is hers', async () => {
    await timeline()
    const { id } = saying('One')
    const [pasted] = copy(id)
    expect(theirs()).toEqual([pasted])
    await em([{ actionType: 'create', params: { type: 'text', config: { id: 'ems', copyOf: pasted } } }])
    expect(shapes().ems.props.content).toBe('One')
    expect(theirs()).toEqual([pasted])
  })

  it('a copy of anything else carries no mark', () => {
    seedBoard([{ id: 'n', type: 'note', meta: { clusterId: 'c' }, props: { content: 'x' } }])
    const [id] = copy('n')
    expect(shapes()[id].meta).toEqual({ clusterId: 'c', gridAddress: 'A-1' })
  })
})

describe('a page drawn again', () => {
  it('three edited parts count as three of the person\'s items, though the new page takes over their ids', async () => {
    const page = await timeline()
    // Rewritten words are drawn anew; a recoloured text keeps its id for the new one.
    personWrites('One', 'Mine 1')
    personWrites('Two', 'Mine 2')
    const { id } = saying('Three')
    store().updateShape(id, { props: { color: '#123456' } })
    const { summary, asks, before } = await redraw(page)
    expect(asks).toBe(true)
    expect(summary.counts.delete).toBe(3)
    expect(summary.labels.slice(0, 3)).toEqual(['Mine 1', 'Mine 2', 'Three'])
    // The rest of the page is still revised in place.
    expect(summary.counts.update).toBe(Object.keys(before).length - 3)
    expect(shapes()[id].props.color).not.toBe('#123456')
    history.undo()
    expect(onWire(shapes())).toEqual(before)
  })

  it('copies left on the page count, and never stand in for the part they were made from', async () => {
    const page = await timeline()
    const one = saying('One')
    const ids = [...copy(one.id), ...copy(one.id), ...copy(one.id)]
    for (const id of ids) store().setParent(id, one.parentId)
    const { asks, summary } = await redraw(page)
    expect(summary.counts.delete).toBe(3)
    expect(asks).toBe(true)
    expect(saying('One').id).toBe(one.id)
    expect(ids.filter((id) => shapes()[id])).toEqual([])
  })

  it('a page the person copied is theirs to lose, and its parts keep their ids', async () => {
    const page = await timeline()
    const ids = copy(...all().map((shape) => shape.id))
    const { summary, asks } = await redraw(ids[0])
    expect(shapes()[page]).toBeTruthy()
    expect(summary.counts.delete).toBe(ids.length - 1)
    expect(asks).toBe(true)
    expect(ids.filter((id) => !shapes()[id])).toEqual([])
  })

  it('a copy put elsewhere on the board is left alone, a copied link arrow too', async () => {
    const screens = [{ name: 'A', parts: [{ button: 'Go', to: 'B' }] }, { name: 'B', parts: [{ text: 'Hi' }] }]
    await change({ op: 'compose', recipe: 'screens', inputs: { title: 'Flow', screens } })
    const arrow = all().find((shape) => shape.type === 'arrow' && shape.meta.recipeRoot)
    expect(arrow).toBeTruthy()
    const [arrowCopy] = copy(arrow.id)
    const { summary } = await change({ op: 'compose', recipe: 'screens', replace: arrow.meta.recipeRoot, inputs: { screens: [screens[1]] } })
    expect(shapes()[arrow.id]).toBeUndefined()
    expect(shapes()[arrowCopy]).toBeTruthy()
    expect(summary.counts.delete).toBe(0)
  })

  it('a box the person recoloured counts once, without A6\'s parts in it', async () => {
    const page = await timeline()
    const box = all().find((shape) => shape.type === 'frame' && shape.parentId === page && all().some((kid) => kid.parentId === shape.id))
    store().updateShape(box.id, { props: { background: '#abcdef' } })
    expect((await redraw(page)).summary.counts.delete).toBe(1)
  })

  it('renaming or moving the page itself loses nothing', async () => {
    const page = await timeline()
    store().updateShape(page, { x: 900, props: { label: 'My trip' } })
    expect((await redraw(page)).summary.counts.delete).toBe(0)
    expect(shapes()[page].x).toBe(900)
  })

  it('a locked edit stays where it is and does not stop the redraw', async () => {
    const page = await timeline()
    const id = personWrites('Three', 'Locked and mine')
    store().updateShape(id, { locked: true })
    await redraw(page, STEPS.slice(0, 1))
    expect(shapes()[id].props.content).toBe('Locked and mine')
  })

  it('a template drawn over itself counts them too', async () => {
    const step = { op: 'applyTemplate', templateId: 'magazine-3col', idPrefix: 'layout-m', content: { title: 'Kiln', headline: 'Fire', quote: 'Hot', footer: 'End' } }
    await program(step)
    const texts = all().filter((shape) => shape.parentId && shape.props.content).slice(0, 3)
    expect(texts).toHaveLength(3)
    for (const { id } of texts) store().updateShape(id, { props: { content: `Mine ${id}` } })
    const { summary, asks } = await program({ ...step, replaceFrameId: 'layout-m-frame' })
    expect(summary.counts.delete).toBe(3)
    expect(asks).toBe(true)
  })
})

describe('after save and reopen', () => {
  it('the vault file remembers edits and copies', async () => {
    const page = await timeline()
    const edited = [personWrites('One', 'Mine 1'), personWrites('Two', 'Mine 2')]
    const one = shapes()[edited[0]]
    const [pasted] = copy(saying('Three').id)
    store().setParent(pasted, one.parentId)
    const mine = theirs()
    expect(mine.toSorted()).toEqual([...edited, pasted].toSorted())

    const { root, vault, ctx } = await tempCtx()
    try {
      await initVault(vault, ctx)
      await saveCanvas(vault, { kind: 'project', id: 'trip', snapshot: onWire(store().getSnapshot()) }, ctx)
      const { document } = await loadCanvas(vault, 'project', 'trip', ctx)
      store().reset()
      history.clear()
      store().loadSnapshot(document)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
    expect(theirs().toSorted()).toEqual(mine.toSorted())
    const { summary, asks } = await redraw(page)
    expect(summary.counts.delete).toBe(3)
    expect(asks).toBe(true)
  })
})

describe('a tray staged again', () => {
  const tray = (more) => program({ op: 'stageArtifacts', title: 'Picks', ...more })
  const notes = (...texts) => texts.map((text) => ({ kind: 'note', text }))
  const draw = () => tray({ idPrefix: 'tray-a', items: notes('one', 'two', 'three', 'four') })

  it('edited items count, also when a new item takes the same slot', async () => {
    await draw()
    for (const n of [1, 2, 3]) store().updateShape(`tray-a-s1-item-${n}`, { props: { content: `Mine ${n}` } })
    const { summary, asks } = await tray({ replaceFrameId: 'tray-a-frame', items: notes('a', 'b', 'c', 'd') })
    expect(summary.counts.delete).toBe(3)
    expect(asks).toBe(true)
  })

  it('an item the new tray adopts stays, with its words, when a new item wants its slot', async () => {
    await draw()
    const id = 'tray-a-s1-item-1'
    store().updateShape(id, { props: { content: 'Mine' } })
    await tray({ replaceFrameId: 'tray-a-frame', adopt: [id], items: notes('new') })
    expect(shapes()[id]).toMatchObject({ parentId: 'tray-a-frame', props: { content: 'Mine' } })
    expect(all().filter((shape) => shape.type === 'note').map((shape) => shape.props.content).toSorted()).toEqual(['Mine', 'new'])
    expect(theirs()).toEqual([id])
  })

  it('an adopted item in a slot the new tray leaves empty stays too', async () => {
    await draw()
    await tray({ replaceFrameId: 'tray-a-frame', adopt: ['tray-a-s1-item-4'], items: notes('new') })
    expect(shapes()['tray-a-s1-item-4'].props.content).toBe('four')
  })

  it('a group the new tray adopts keeps what it holds', async () => {
    await draw()
    const group = store().groupShapes(['tray-a-s1-item-1', 'tray-a-s1-item-2'])
    await tray({ replaceFrameId: 'tray-a-frame', adopt: [group], items: notes('new') })
    expect(all().filter((shape) => shape.parentId === group).map((shape) => shape.props.content)).toEqual(['one', 'two'])
  })

  it('an item dragged out of the tray keeps its id and words when the tray is staged again', async () => {
    await draw()
    const id = 'tray-a-s1-item-1'
    store().updateShape(id, { x: 3000, parentId: null, props: { content: 'Mine' } })
    await tray({ replaceFrameId: 'tray-a-frame', items: notes('new') })
    expect(shapes()[id]).toMatchObject({ x: 3000, parentId: null, props: { content: 'Mine' } })
    expect(shapes()['tray-a-s1-item-1-2']).toMatchObject({ parentId: 'tray-a-frame', props: { content: 'new' } })
  })

  it('untouched items Em drew stay hers after Keep this; the person\'s own note stays theirs', async () => {
    await draw()
    store().addShape({ id: 'own', type: 'note', x: 0, y: 0, parentId: 'tray-a-frame', props: { content: 'My note' } })
    await em(planKeepTray({ shapes: onWire(shapes()), frameId: 'tray-a-frame' }).operations)
    expect(theirs()).toEqual(['own'])
  })

  it('Keep this uses the title and group name the person wrote, and draws them once', async () => {
    await draw()
    store().updateShape('tray-a-title', { props: { content: 'Kiln picks' } })
    store().updateShape('tray-a-s1-label', { props: { content: 'Decisions' } })
    store().updateShape('tray-a-s1-rule', { props: { fill: '#ff0000' } })
    const { plan, operations } = planKeepTray({ shapes: onWire(shapes()), frameId: 'tray-a-frame' })
    expect(plan.sections.map((section) => section.label)).toEqual(['Decisions'])
    await em(operations)
    expect(all().filter((shape) => shape.type === 'text' && /Kiln picks|Decisions/.test(shape.props.content))).toHaveLength(2)
    expect(shapes()['tray-a-frame'].props.label).toBe('Kiln picks')
  })

  it('Keep this on a copied tray clears its old headings like the original\'s', async () => {
    await draw()
    const ids = copy('tray-a-frame', ...all().filter((shape) => shape.parentId).map((shape) => shape.id))
    const { plan } = planKeepTray({ shapes: onWire(shapes()), frameId: ids[0] })
    expect(plan.stats.itemCount).toBe(4)
  })

  it('Keep this on a copied tray keeps the copies the person then put in it, and its group names', async () => {
    await draw()
    const ids = copy('tray-a-frame', ...all().filter((shape) => shape.parentId).map((shape) => shape.id))
    const inCopy = (slotId) => all().find((shape) => shape.parentId === ids[0] && shape.meta?.slotId === slotId).id
    const [label, hint] = copy(inCopy('s1-label'), inCopy('hint'))
    store().setParent(label, ids[0])
    store().setParent(hint, ids[0])
    store().updateShape(label, { props: { content: 'Callout: check with legal' } })
    const was = planKeepTray({ shapes: onWire(shapes()), frameId: 'tray-a-frame' }).plan.sections.map((section) => section.label)
    const kept = planKeepTray({ shapes: onWire(shapes()), frameId: ids[0] })
    await em(kept.operations)
    expect(shapes()[label].props.content).toBe('Callout: check with legal')
    expect(shapes()[hint]).toBeTruthy()
    expect(kept.plan.sections.map((section) => section.label)).toEqual([...was, 'Added later'])
  })

  it('Keep this keeps a heading the person rewrote and a copy they made', async () => {
    await draw()
    store().updateShape('tray-a-hint', { props: { content: 'Ask Kim first' } })
    const [pasted] = copy('tray-a-s1-label')
    store().setParent(pasted, 'tray-a-frame')
    const kept = planKeepTray({ shapes: onWire(shapes()), frameId: 'tray-a-frame' })
    await em(kept.operations)
    expect(shapes()['tray-a-hint'].props.content).toBe('Ask Kim first')
    expect(shapes()[pasted]).toBeTruthy()
  })
})

describe('a redraw takes no id that is still in use', () => {
  const CARD = {
    id: 'studio', name: 'Studio', format: 'letter',
    palette: { paper: '#FAFAF7', ink: '#2B2620', mutedInk: '#8A8175', accent: null, rule: '#2B2620', surface: '#EFEDE7' },
    type: {
      display: { family: 'serif', weight: 400, tracking: 0, lineHeight: 1.06, scale: 4, case: 'as written' },
      body: { family: 'sans', weight: 400, tracking: 0, lineHeight: 1.5, scale: 1 },
      label: { family: 'mono', weight: 500, tracking: 0.08, lineHeight: 1.3, scale: 0.85 },
      hierarchy: 'Serif title, sans body.',
    },
    grid: { margins: 0.08, columns: 1, density: 'balanced', alignment: 'left', rhythm: 'One subject.' },
    line: { weight: 1.5, corners: 'rounded', radius: 0 },
    motifs: [], formats: [], imagery: 'Line drawings.', voice: 'Plain.', referenceNotes: 'Studio.', confidence: 0.9,
  }
  const compiledProgram = (step) => compileCanvasProgram({
    program: { version: 1, steps: [step] }, mode: 'commit',
    storeState: { shapes: onWire(shapes()), currentPageId: 'page-1' },
    styleCards: step.op === 'composeStyledPages' ? { studio: CARD } : {},
  })
  const draw = async (step) => {
    const compiled = compiledProgram(step)
    expect(compiled.errors).toEqual([])
    await em(compiled.operations)
    return compiled
  }
  const lock = (id) => store().updateShape(id, { locked: true })
  const pageId = () => all().find((shape) => shape.type === 'frame' && !shape.parentId).id
  const orphans = () => all().filter((shape) => shape.parentId && !shapes()[shape.parentId]).map((shape) => shape.id)

  const TREE = { type: 'stack', children: [{ type: 'text', name: 'Lead', text: 'Lead' }, { type: 'text', text: 'Body' }] }
  const DRAWS = {
    layout: { op: 'composeLayout', layout: TREE, idPrefix: 'p' },
    recipe: { op: 'composeRecipe', recipe: 'timeline', inputs: { title: 'Trip', steps: STEPS }, idPrefix: 'p' },
    'styled page': { op: 'composeStyledPages', styleId: 'studio', pages: [{ title: 'First', blocks: [{ type: 'lede', text: 'Slow down.' }] }], idPrefix: 'p' },
    template: { op: 'applyTemplate', templateId: 'magazine-3col', idPrefix: 'p', content: { title: 'Kiln', headline: 'Fire', quote: 'Hot', footer: 'End' } },
    tray: { op: 'stageArtifacts', title: 'Picks', items: [{ kind: 'note', text: 'one' }, { kind: 'note', text: 'two' }], idPrefix: 'p' },
  }
  const KINDS = Object.keys(DRAWS)
  const aText = () => all().find((shape) => shape.parentId && shape.props.content && shape.type === 'text')

  it.each(KINDS)('%s: an edited part dragged out of the page stays, and the page is whole', async (kind) => {
    await draw(DRAWS[kind])
    const { id } = aText()
    const count = all().length
    store().updateShape(id, { x: 5000, parentId: null, props: { content: 'Mine' } })
    await draw({ ...DRAWS[kind], replace: pageId(), replaceFrameId: pageId() })
    expect(shapes()[id]).toMatchObject({ x: 5000, parentId: null, props: { content: 'Mine' } })
    expect(all()).toHaveLength(count + 1)
    expect(orphans()).toEqual([])
  })

  it.each(KINDS.filter((kind) => kind !== 'template'))('%s: drawn anew with the ids of a page on the board, it takes nothing from it', async (kind) => {
    await draw(DRAWS[kind])
    const before = onWire(shapes())
    const compiled = await draw(DRAWS[kind])
    const after = onWire(shapes())
    for (const id of Object.keys(before)) expect(after[id]).toMatchObject({ x: before[id].x, y: before[id].y, props: before[id].props })
    expect(Object.keys(after)).toHaveLength(2 * Object.keys(before).length)
    expect(orphans()).toEqual([])
    const [anchor] = compiled.plannedAnchors
    const frameId = anchor.frameId || anchor.tray.frameId
    expect(before[frameId]).toBeUndefined()
    expect(after[frameId].type).toBe('frame')
  })

  it('a series of template pages drawn twice stays two series', async () => {
    const series = { op: 'applyTemplateSeries', templateId: 'magazine-3col', idPrefix: 'p', pages: [{ content: { title: 'A' } }, { content: { title: 'B' } }] }
    await draw(series)
    const count = all().length
    await draw(series)
    expect(all()).toHaveLength(2 * count)
    expect(orphans()).toEqual([])
  })

  it.each(KINDS)('%s: a locked part stays as it is, and no second one is drawn for its slot', async (kind) => {
    await draw(DRAWS[kind])
    const { id, props } = aText()
    const count = all().length
    lock(id)
    await draw({ ...DRAWS[kind], replace: pageId(), replaceFrameId: pageId() })
    expect(shapes()[id]).toMatchObject({ locked: true, props: { content: props.content } })
    expect(all()).toHaveLength(count)
    expect(all().filter((shape) => shape.props.content === props.content)).toHaveLength(1)
    expect(orphans()).toEqual([])
  })

  it.each(['frame', 'group'])('what a locked %s holds stays with it, with its id', async (type) => {
    await draw(DRAWS.recipe)
    const page = pageId()
    const { id } = saying('One')
    const box = type === 'group'
      ? store().groupShapes([id, saying('Two').id])
      : all().find((shape) => shape.id === shapes()[id].parentId).id
    expect(shapes()[box].type).toBe(type)
    lock(box)
    const held = all().filter((shape) => shape.parentId === box).map((shape) => shape.id)
    await draw({ ...DRAWS.recipe, replace: page })
    expect(all().filter((shape) => shape.parentId === box).map((shape) => shape.id)).toEqual(held)
    expect(shapes()[id].props.content).toBe('One')
    expect(all().filter((shape) => shape.props.content === 'One')).toHaveLength(1)
    expect(orphans()).toEqual([])
  })

  it.each(KINDS)('%s: a locked page is left alone, and Em is told', async (kind) => {
    await draw(DRAWS[kind])
    lock(pageId())
    const compiled = compiledProgram({ ...DRAWS[kind], replace: pageId(), replaceFrameId: pageId() })
    expect(compiled.operations).toEqual([])
    expect(compiled.errors.join()).toContain(`Locked, so left alone: ${pageId()}`)
  })

  it('a part that takes over an old id never shares it with another new part', async () => {
    await draw(DRAWS.layout)
    const [lead, body] = ['Lead', 'Body'].map((words) => saying(words).id)
    // The new first text has the raw id of the old one, which "Lead" takes over by name.
    await draw({ ...DRAWS.layout, replace: pageId(), layout: { type: 'stack', children: [{ type: 'text', text: 'New' }, { type: 'text', name: 'Lead', text: 'Lead' }, { type: 'text', text: 'Body' }] } })
    expect(saying('New')).toBeTruthy()
    expect(saying('Lead').id).toBe(lead)
    expect(saying('Body').id).toBe(body)
  })

  it('a new tray whose frame id is taken holds the item it adopts, and says its own id', async () => {
    await draw(DRAWS.tray)
    store().addShape({ id: 'own', type: 'note', x: 3000, y: 0, w: 100, h: 100, props: { content: 'My note' } })
    const compiled = await draw({ ...DRAWS.tray, adopt: ['own'] })
    expect(compiled.plannedAnchors[0].tray.frameId).toBe('p-frame-2')
    expect(shapes().own.parentId).toBe('p-frame-2')
    expect(shapes()['p-s1-item-1'].parentId).toBe('p-frame')
  })

  it('a tray replaced under the prefix of another tray leaves the other alone', async () => {
    await draw(DRAWS.tray)
    await draw({ ...DRAWS.tray, idPrefix: 'q' })
    const compiled = await draw({ ...DRAWS.tray, replaceFrameId: 'q-frame', adopt: ['q-s1-item-1'], items: [{ kind: 'note', text: 'new' }] })
    const { frameId } = compiled.plannedAnchors[0].tray
    expect(frameId).toBe('p-frame-2')
    expect(shapes()['q-s1-item-1'].parentId).toBe(frameId)
    expect(shapes()['q-frame']).toBeUndefined()
    expect(all().filter((shape) => shape.parentId === 'p-frame' && shape.type === 'note').map((shape) => shape.props.content)).toEqual(['one', 'two'])
  })
})

describe('Keep this, by the tray\'s own frame', () => {
  const draw = () => program({ op: 'stageArtifacts', title: 'Picks', idPrefix: 'tray-a', items: ['one', 'two'].map((text) => ({ kind: 'note', text })) })
  const everything = () => ['tray-a-frame', ...all().filter((shape) => shape.parentId === 'tray-a-frame').map((shape) => shape.id)]
  const keep = async (frameId) => {
    const kept = planKeepTray({ shapes: onWire(shapes()), frameId })
    expect(kept.ok).toBe(true)
    await em(kept.operations)
    return kept
  }
  const words = (frameId) => all().filter((shape) => shape.parentId === frameId && shape.type === 'text').map((shape) => shape.props.content)

  it('a copied tray is kept in its own frame, with no empty one left', async () => {
    await draw()
    const [frameId] = copy(...everything())
    expect(frameId.endsWith('-frame')).toBe(false)
    expect((await keep(frameId)).frameId).toBe(frameId)
    expect(all().filter((shape) => shape.type === 'frame').map((shape) => shape.id).toSorted()).toEqual(['tray-a-frame', frameId].toSorted())
    expect(shapes()[frameId].meta.tray.finish).toBe('committed')
    expect(all().filter((shape) => shape.parentId === frameId && shape.type === 'note').map((shape) => shape.props.content)).toEqual(['one', 'two'])
  })

  const personNames = (title, label) => {
    store().updateShape(title, { props: { content: 'Kiln picks' } })
    store().updateShape(label, { props: { content: 'Decisions' } })
  }
  const emTouches = (...targets) => em([{ actionType: 'manipulate', params: { operation: 'style', targets, params: { color: '#ff0000' } } }])

  it('names the person wrote, Em then restyled, and the person copied are used', async () => {
    await draw()
    personNames('tray-a-title', 'tray-a-s1-label')
    await emTouches('tray-a-title', 'tray-a-s1-label')
    const [frameId] = copy(...everything())
    await keep(frameId)
    expect(words(frameId).toSorted()).toEqual(['Decisions', 'Kiln picks'])
  })

  it('names the person wrote on a copy and Em then restyled are used', async () => {
    await draw()
    const ids = everything()
    const copies = copy(...ids)
    const of = (id) => copies[ids.indexOf(id)]
    personNames(of('tray-a-title'), of('tray-a-s1-label'))
    await emTouches(of('tray-a-title'), of('tray-a-s1-label'))
    await keep(copies[0])
    expect(words(copies[0]).toSorted()).toEqual(['Decisions', 'Kiln picks'])
  })

  it('a locked tray is left alone, and a locked title stands for the new one', async () => {
    await draw()
    store().updateShape('tray-a-title', { locked: true })
    await keep('tray-a-frame')
    expect(shapes()['tray-a-title'].props.content).toBe('Picks')
    expect(shapes()['tray-a-title'].parentId).toBe('tray-a-frame')
    expect(shapes()['tray-a-title-2']).toBeUndefined()
    await program({ op: 'stageArtifacts', title: 'More', idPrefix: 'tray-b', items: [{ kind: 'note', text: 'x' }] })
    store().updateShape('tray-b-frame', { locked: true })
    expect(planKeepTray({ shapes: onWire(shapes()), frameId: 'tray-b-frame' })).toEqual({ ok: false, error: 'Locked, so left alone: tray-b-frame' })
  })
})

describe('items a tray took in before fingerprints', () => {
  const oldNote = (id, meta) => ({ id, type: 'note', x: 0, y: 0, w: 9, h: 9, parentId: 'tray-a-frame', props: { content: id }, meta: { source: 'layout:staging-tray', role: 'tray-item', slotId: 's1-item-1', ...meta } })

  it('count as the person\'s, also after Em changes them; a copy Em makes does not', async () => {
    seedBoard([oldNote('old', { adopted: true }), oldNote('hers', {})])
    expect(theirs()).toEqual(['old'])
    await em([{ actionType: 'manipulate', params: { operation: 'style', targets: ['old', 'hers'], params: { color: '#ff0000' } } }, { actionType: 'create', params: { type: 'note', config: { id: 'ems', copyOf: 'old' } } }])
    expect(theirs()).toEqual(['old'])
    expect(shapes().ems.meta.adopted).toBeUndefined()
  })

  it('`adopted`, which #886 counts by, says the same as the ownership mark', async () => {
    await program({ op: 'stageArtifacts', title: 'Picks', idPrefix: 'tray-a', items: [{ kind: 'note', text: 'hers' }] })
    store().addShape({ id: 'own', type: 'note', x: 0, y: 0, parentId: 'tray-a-frame', props: { content: 'My note' } })
    await em(planKeepTray({ shapes: onWire(shapes()), frameId: 'tray-a-frame' }).operations)
    expect(shapes().own.meta.adopted).toBe(true)
    expect(shapes()['tray-a-s1-item-1'].meta.adopted).toBe(false)
  })
})

it('a part from before fingerprints counts as A6\'s until Em writes it again', () => {
  const old = { id: 't', type: 'text', x: 0, y: 0, w: 9, h: 9, pageId: 'page-1', parentId: null, props: { content: 'old' }, meta: { source: 'layout:compose-layout' } }
  expect(isPersonsWork(old)).toBe(false)
  const { board } = applyBoardBatch({ shapes: { t: old }, currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null }, { operations: [{ actionType: 'update', params: { id: 't', config: { text: 'new' } } }] })
  expect(isPersonsWork(board.shapes.t)).toBe(false)
  expect(isPersonsWork({ ...board.shapes.t, props: { content: 'mine' } })).toBe(true)
})
