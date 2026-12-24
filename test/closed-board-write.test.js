/**
 * The closed-board writer (src/runtime/closed-board-write.js): a list of
 * changes applied to a board file with no window open lands as it would in
 * the window, answers as the window answers, and never writes over a newer file.
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { composePage } from '../server/agent-v2/layout/composePage.js'
import swissPrinciples from '../server/agent-v2/style/fixtures/swiss-principles.json' with { type: 'json' }
import { initVault } from '../src/commands/init.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { applyBoardBatch } from '../src/canvas-engine/core/boardEngine.js'
import { applyBatchToClosedBoard } from '../src/runtime/closed-board-write.js'
import { executeLocalAction } from '../src/services/museLocalClient.js'
import { createProjectBoard, loadCanvas, saveCanvas } from '../src/storage/store.js'
import { StaleRevError } from '../src/vault/documents.js'
import { tempCtx } from './helpers.js'

const BOARD = { kind: 'project', id: 'closed-for-now' }

const create = (type, config) => ({ id: `make-${config.id}`, actionType: 'create', params: { type, config } })
const manipulate = (id, operation, targets, params) => ({ id, actionType: 'manipulate', params: { operation, targets, ...(params ? { params } : {}) } })

/** A list with every kind of step, one that fails and one that changes nothing. */
const LIST = {
  id: 'tx-closed',
  goal: 'A plan on a closed board',
  operations: [
    create('frame', { id: 'plan', x: 600, y: 0, w: 900, h: 500, name: 'Plan' }),
    create('primitive', { id: 'box', x: 640, y: 80, w: 200, h: 120, shape: 'rectangle' }),
    create('primitive', { id: 'dot', x: 1000, y: 80, w: 120, h: 120, shape: 'ellipse' }),
    create('arrow', { id: 'join', startBinding: { shapeId: 'box' }, endBinding: { shapeId: 'dot' } }),
    manipulate('shift', 'move', ['before'], { dx: 40, dy: 300 }),
    manipulate('tint', 'style', ['box'], { color: 'blue' }),
    { id: 'grow', actionType: 'update', params: { id: 'dot', config: { w: 160, h: 160 } } },
    manipulate('line-up', 'align', ['box', 'dot'], { alignment: 'top' }),
    manipulate('gone', 'delete', ['spare']),
    { id: 'odd', actionType: 'teleport', params: {} },
    manipulate('front', 'bringToFront', ['box']),
  ],
}

/** A page as Em's composePage draws it, as the steps of a list (toProgramOp in canvas-program/compile.js does the same). */
function pageSteps(idPrefix) {
  const page = composePage({
    card: swissPrinciples,
    blocks: [
      { type: 'title', text: 'Ten Rules for the Kiln' },
      { type: 'lede', text: 'Daily habits for steady firings and fewer cracked pots.' },
      { type: 'grid', items: [1, 2, 3, 4].map((n) => ({ heading: `Rule ${n}`, text: 'A short line about why this rule matters.' })) },
    ],
    format: 'poster',
    origin: { x: 2000, y: 0 },
    idPrefix,
  })
  return page.ops.map((op) => ({ id: op.opId, actionType: op.actionType, params: op.params }))
}

const sorted = (shapes) => Object.fromEntries(Object.entries(JSON.parse(JSON.stringify(shapes))).sort(([a], [b]) => a.localeCompare(b)))

describe('the closed-board writer', () => {
  const clean = []
  let vault
  let ctx
  beforeEach(async () => {
    ({ vault, ctx } = await tempCtx())
    clean.push(join(vault, '..'))
    await initVault(vault, ctx)
    await createProjectBoard(vault, { title: 'Closed for now' }, ctx)
    const empty = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    const item = (id, type, x) => ({ id, type, pageId: empty.document.currentPageId, parentId: null, x, y: 0, w: 240, h: 240, rotation: 0, locked: false, zIndex: id === 'before' ? 3 : 4, props: type === 'note' ? { content: 'Here before' } : { shape: 'rectangle' }, meta: {} })
    await saveCanvas(vault, {
      ...BOARD,
      snapshot: { ...empty.document, shapes: { before: item('before', 'note', 0), spare: item('spare', 'primitive', 300) } },
      expectedRev: empty.contentRev,
    }, ctx)
    useCanvasStore.getState().reset()
    history.clear()
  })
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((path) => rm(path, { recursive: true, force: true })))
  })

  it('lands the list as an open window lands it, and answers as the window answers', async () => {
    const start = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    const written = await applyBatchToClosedBoard(vault, { ...BOARD, batch: structuredClone(LIST) }, ctx)
    const file = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)

    // The open window, from the same board, with the same list.
    useCanvasStore.setState({ shapes: structuredClone(start.document.shapes), currentPageId: start.document.currentPageId })
    const answer = await executeLocalAction(createCanvasAdapter(null), 'batch', { batch: structuredClone(LIST) })

    expect(sorted(file.document.shapes)).toEqual(sorted(useCanvasStore.getState().shapes))
    expect(sorted(written.shapes)).toEqual(sorted(file.document.shapes))
    // Two things differ on purpose: how long it took, and undo, which a closed board does not have.
    expect({ ...written.answer, durationMs: 0 }).toEqual({ ...answer, durationMs: 0, undo: { ...answer.undo, available: false } })
    expect(answer.undo.available).toBe(true)
    expect(written.answer).toMatchObject({ requested: 11, applied: 10, success: false })
    expect(written.saved).toBe(true)
    expect(file.contentRev).toBeGreaterThan(start.contentRev)
    expect(written.rev).toBe(file.rev)
  })

  it('applies the steps of the list it was given, never a list tucked inside it', async () => {
    const tucked = { id: 'tx-tucked', goal: 'Hidden steps', operations: [manipulate('gone', 'delete', ['spare']), create('primitive', { id: 'extra', x: 0, y: 600, w: 100, h: 100, shape: 'rectangle' })] }
    const list = { id: 'tx-own', goal: 'One box', operations: [create('primitive', { id: 'box', x: 640, y: 80, w: 200, h: 120, shape: 'rectangle' })], batch: tucked }
    const written = await applyBatchToClosedBoard(vault, { ...BOARD, batch: list }, ctx)
    const file = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)

    expect(Object.keys(file.document.shapes).sort()).toEqual(['before', 'box', 'spare'])
    expect(written.answer).toMatchObject({ transactionId: 'tx-own', requested: 1, applied: 1, success: true, createdIds: ['box'], deletedIds: [] })
    expect(written.answer.operationResults.map((line) => line.id)).toEqual(['make-box'])
  })

  it('an open window and the engine itself do not take a tucked-in list either', async () => {
    const start = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    const tucked = { id: 'tx-tucked', operations: [manipulate('gone', 'delete', ['spare']), manipulate('gone-too', 'delete', ['before'])] }
    const list = { id: 'tx-own', goal: 'One move', operations: [manipulate('shift', 'move', ['before'], { dx: 40, dy: 0 })], batch: tucked }

    // The window takes one wrapping off, as the runtime's bridge puts one on.
    useCanvasStore.setState({ shapes: structuredClone(start.document.shapes), currentPageId: start.document.currentPageId })
    const answer = await executeLocalAction(createCanvasAdapter(null), 'batch', { batch: structuredClone(list) })
    expect(answer).toMatchObject({ transactionId: 'tx-own', requested: 1, applied: 1, deletedIds: [] })
    expect(Object.keys(useCanvasStore.getState().shapes).sort()).toEqual(['before', 'spare'])
    expect(useCanvasStore.getState().shapes.before.x).toBe(40)

    const board = { shapes: structuredClone(start.document.shapes), currentPageId: start.document.currentPageId, selectedIds: new Set(), activeGroupId: null }
    const engine = applyBoardBatch(board, structuredClone(list))
    expect(engine.receipt).toMatchObject({ deletedIds: [] })
    expect(engine.receipt.operationResults.map((line) => line.id)).toEqual(['shift'])
    expect(Object.keys(engine.board.shapes).sort()).toEqual(['before', 'spare'])
    // A list with no steps of its own applies nothing, whatever is inside it.
    expect(applyBoardBatch(board, { batch: tucked }).board.shapes).toEqual(board.shapes)
  })

  it('leaves locked items alone, as an open window does, and saves nothing when all are locked', async () => {
    const file = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    const locked = { ...file.document.shapes.spare, locked: true }
    await saveCanvas(vault, { ...BOARD, snapshot: { ...file.document, shapes: { ...file.document.shapes, spare: locked } }, expectedRev: file.contentRev }, ctx)
    const start = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)

    const batch = { id: 'tx-locked', operations: [manipulate('shift', 'move', ['before', 'spare'], { dx: 40, dy: 0 }), manipulate('gone', 'delete', ['spare'])] }
    const all = await applyBatchToClosedBoard(vault, { ...BOARD, batch: { id: 'tx-all', operations: [batch.operations[1]] } }, ctx)
    expect(all).toMatchObject({ saved: false, rev: start.rev, answer: { success: false, applied: 0, errors: ['Locked, so left alone: spare'] } })

    const written = await applyBatchToClosedBoard(vault, { ...BOARD, batch: structuredClone(batch) }, ctx)
    useCanvasStore.setState({ shapes: structuredClone(start.document.shapes), currentPageId: start.document.currentPageId })
    const answer = await executeLocalAction(createCanvasAdapter(null), 'batch', { batch })

    expect(written.answer.operationResults).toEqual(answer.operationResults)
    expect(answer.operationResults).toMatchObject([{ success: true, manipulatedIds: ['before'], locked: ['spare'] }, { success: false, locked: ['spare'] }])
    const now = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    expect(sorted(now.document.shapes)).toEqual(sorted(useCanvasStore.getState().shapes))
    expect(now.document.shapes.before.x).toBe(40)
    expect(now.document.shapes.spare).toMatchObject({ x: 300, y: 0, locked: true })
  })

  it('refuses to save over a file that changed after it was loaded', async () => {
    const loaded = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    // Someone else saves the board in between: a window that opened, or a sync.
    const theirs = { ...loaded.document.shapes.before, props: { content: 'Changed by someone else' } }
    await saveCanvas(vault, { ...BOARD, snapshot: { ...loaded.document, shapes: { ...loaded.document.shapes, before: theirs } }, expectedRev: loaded.contentRev }, ctx)

    await expect(applyBatchToClosedBoard(vault, { ...BOARD, batch: structuredClone(LIST), loaded }, ctx)).rejects.toBeInstanceOf(StaleRevError)

    const file = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    expect(file.document.shapes.before.props.content).toBe('Changed by someone else')
    expect(Object.keys(file.document.shapes).sort()).toEqual(['before', 'spare'])
  })

  it('leaves the file alone when the list changes nothing', async () => {
    const start = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    // A step no list accepts, and a move of an item that is not there.
    const nothing = { id: 'tx-nothing', operations: [{ id: 'odd', actionType: 'teleport', params: {} }, manipulate('lost', 'move', ['not-on-the-board'], { dx: 5, dy: 5 })] }
    const written = await applyBatchToClosedBoard(vault, { ...BOARD, batch: nothing }, ctx)
    const empty = await applyBatchToClosedBoard(vault, { ...BOARD, batch: { id: 'tx-empty', operations: [] } }, ctx)
    const file = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)

    expect(written).toMatchObject({ saved: false, rev: start.rev, answer: { requested: 2, success: false, undo: { available: false } } })
    expect(empty).toMatchObject({ saved: false, rev: start.rev, answer: { requested: 0, applied: 0, success: true } })
    expect(file.rev).toBe(start.rev)
    expect(file.document.shapes).toEqual(start.document.shapes)
  })

  it('says which diagrams are left to draw, marks them in the file, and keeps the engine\'s mark off the answer', async () => {
    const list = {
      id: 'tx-diagram',
      operations: [
        create('computed', { id: 'flow', x: 0, y: 400, w: 300, h: 200, kind: 'mermaid', source: 'graph TD; A-->B' }),
        manipulate('draw', 'render', ['flow'], { fit: false }),
      ],
    }
    const written = await applyBatchToClosedBoard(vault, { ...BOARD, batch: list }, ctx)

    expect(written.leftToDraw).toEqual([{ ids: ['flow'], fit: false }])
    expect(written.answer.operationResults.every((line) => !('renderLater' in line))).toBe(true)
    expect(written.shapes.flow.type).toBe('computed')
    expect(written.saved).toBe(true)
    // The window that next opens the board draws it (computed/drawWhenShown.js), keeping its box as asked.
    const saved = (await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)).document.shapes
    expect(saved.flow.meta.computed.drawWhenShown).toEqual({ fit: false })
    expect(Object.values(saved).filter((shape) => shape.meta?.computed?.drawWhenShown)).toHaveLength(1)
  })

  it('marks nothing for a diagram the same list made and then deleted', async () => {
    const list = {
      id: 'tx-made-then-gone',
      operations: [
        create('computed', { id: 'flow', x: 0, y: 400, w: 300, h: 200, kind: 'mermaid', source: 'graph TD; A-->B' }),
        manipulate('draw', 'render', ['flow']),
        manipulate('gone', 'delete', ['flow']),
      ],
    }
    const written = await applyBatchToClosedBoard(vault, { ...BOARD, batch: list }, ctx)

    expect(written.answer.success).toBe(true)
    const saved = (await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)).document.shapes
    expect(saved.flow).toBeUndefined()
    expect(Object.values(saved).filter((shape) => shape.meta?.computed?.drawWhenShown)).toHaveLength(0)
  })

  /** The same list on the same board, closed and in an open window: both answers. */
  async function bothAnswers(batch) {
    const start = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    const closed = await applyBatchToClosedBoard(vault, { ...BOARD, batch: structuredClone(batch) }, ctx)
    useCanvasStore.setState({ shapes: structuredClone(start.document.shapes), currentPageId: start.document.currentPageId })
    const open = await executeLocalAction(createCanvasAdapter(null), 'batch', { batch: structuredClone(batch) })
    return { closed: closed.answer, open }
  }

  it('checks a layout page as the window does, on the current page only', async () => {
    const steps = pageSteps('first')
    const frame = steps[0].params.config
    // A layout page in the same place, on another page of the board: not part of the check.
    const start = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    const elsewhere = { ...start.document.shapes.spare, id: 'elsewhere', type: 'frame', pageId: 'another-page', x: frame.x, y: frame.y, w: frame.w, h: frame.h, props: {}, meta: frame.meta }
    await saveCanvas(vault, { ...BOARD, snapshot: { ...start.document, shapes: { ...start.document.shapes, elsewhere } }, expectedRev: start.contentRev }, ctx)
    expect((await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)).document.shapes.elsewhere?.pageId).toBe('another-page')

    const { closed, open } = await bothAnswers({ id: 'tx-page', operations: steps })

    expect(closed.success).toBe(true)
    expect(closed.layoutIntegrity).toEqual(open.layoutIntegrity)
    expect(closed.layoutIntegrity).toMatchObject({ ok: true, findings: [], checked: { layoutShapeCount: steps.length } })
    expect(Object.keys(closed)).toEqual(Object.keys(open))
  })

  it('reports a page drawn on top of another as the window does, lowest page first', async () => {
    const first = pageSteps('first')
    const second = pageSteps('second')
    const [firstId, secondId] = [first, second].map((steps) => steps[0].params.config.id)
    await applyBatchToClosedBoard(vault, { ...BOARD, batch: { id: 'tx-first', operations: first } }, ctx)

    // The older page ends up on top, so the order in the stack is not the order the pages were made in.
    const { closed, open } = await bothAnswers({ id: 'tx-second', operations: [...second, manipulate('raise', 'bringToFront', [firstId])] })

    expect(closed.layoutIntegrity).toEqual(open.layoutIntegrity)
    expect(closed.layoutIntegrity.ok).toBe(false)
    expect(closed.layoutIntegrity.findings).toEqual([expect.objectContaining({ type: 'duplicate-overlapping-frame', frameId: secondId, otherFrameId: firstId })])
  })

  it('checks a list that only clears a layout page, and leaves the check off any other list', async () => {
    const steps = pageSteps('first')
    await applyBatchToClosedBoard(vault, { ...BOARD, batch: { id: 'tx-first', operations: steps } }, ctx)

    const cleared = await bothAnswers({ id: 'tx-clear', operations: [manipulate('clear', 'delete', steps.map((step) => step.params.config.id), { reason: 'replace-layout-template' })] })
    const plain = await bothAnswers({ id: 'tx-plain', operations: [manipulate('shift', 'move', ['before'], { dx: 10, dy: 0 })] })

    expect(cleared.closed.layoutIntegrity).toEqual(cleared.open.layoutIntegrity)
    expect(cleared.closed.layoutIntegrity).toMatchObject({ ok: true, checked: { layoutShapeCount: 0, frameCount: 0 } })
    expect(plain.closed).not.toHaveProperty('layoutIntegrity')
    expect(plain.open).not.toHaveProperty('layoutIntegrity')
  })

  it('says so when the board is not there', async () => {
    await expect(applyBatchToClosedBoard(vault, { kind: 'project', id: 'no-such-board', batch: LIST }, ctx)).rejects.toThrow('There is no project board "no-such-board" to change.')
  })
})
