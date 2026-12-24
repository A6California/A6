/**
 * Change a board that no window has open.
 *
 * The board's file is loaded, the list of changes is applied by the board
 * engine (the same code the window runs), and the file is saved. The answer
 * has the shape the window gives for an open board, so a caller reads both the
 * same way.
 *
 * What a closed board cannot do yet, and how this file says so:
 * - Nothing is drawn. Notes are sized by estimate. A diagram the list made or
 *   changed is saved with a mark, and the window that next opens the board
 *   draws it (src/canvas-engine/computed/drawWhenShown.js). Its ids come back in `leftToDraw`.
 * - No undo list holds the change, so the answer says undo is not available.
 * - The save is refused (StaleRevError) when the file's items changed after it
 *   was loaded. Nothing is written over someone else's change. The board's
 *   name, star and archive mark are never written, so a rename made meanwhile
 *   stays.
 */
import { applyBoardBatch, pageShapes } from '../canvas-engine/core/boardEngine.js'
import { isLayoutBatchOperation, verifyLayoutArtifactIntegrity } from '../canvas-engine/core/boardLayoutCheck.js'
import { normalizeNativeShape } from '../canvas-engine/core/boardRead.js'
import { batchAnswer } from '../canvas-engine/core/boardReceipt.js'
import { loadCanvas, productCanvasId, saveCanvas } from '../storage/store.js'
import { findJournal, isJournalStep, markdownToWrittenHtml } from '../canvas-engine/utils/writtenShapes.js'
import { isNotesBoardId, readBoardNotes } from '../vault/board-notes.js'

const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** The board the engine works on, from a board file's document. Nothing is selected on a closed board. */
function boardOf(document) {
  return {
    shapes: document.shapes || {},
    currentPageId: document.currentPageId,
    selectedIds: new Set(),
    activeGroupId: null,
  }
}

/** True when the list changed an item, so there is something to save. */
function changedAnItem(before, applied) {
  return Object.keys(applied.inverse.shapes).some((id) => !sameValue(before.shapes[id], applied.board.shapes[id]))
}

/**
 * The board with each diagram left to draw marked `drawWhenShown`, with
 * whether the drawing may resize it. The window takes the mark off once it has
 * tried.
 */
function withDrawMarks(board, leftToDraw) {
  const shapes = { ...board.shapes }
  for (const { ids, fit } of leftToDraw) {
    for (const id of ids.filter((each) => shapes[each])) {
      const { meta = {} } = shapes[id]
      shapes[id] = { ...shapes[id], meta: { ...meta, computed: { ...meta.computed, drawWhenShown: { fit } } } }
    }
  }
  return { ...board, shapes }
}

/** Take the "draw this later" marks off the step lines, as the window does once it has drawn them. */
function takeLeftToDraw(operationResults) {
  const left = []
  for (const result of operationResults) {
    const later = result.renderLater
    delete result.renderLater
    if (result.success && later?.ids?.length) left.push({ ids: later.ids, fit: later.fit !== false })
  }
  return left
}

/** What a journal this list starts begins with: the board's older notes, as when the Notes pane starts it. */
async function journalEnv(vaultRoot, { kind, id, before, operations }) {
  const boardId = productCanvasId(kind, id)
  if (!operations.some(isJournalStep) || findJournal(before.shapes) || !isNotesBoardId(boardId)) return {}
  const { content } = await readBoardNotes(vaultRoot, boardId)
  return { journal: { older: content.trim() ? markdownToWrittenHtml(content) : '' } }
}

/** Run the list through the engine. Returns the engine's result (null if it did not run) and what happened, as the answer needs it. */
function applyList(before, batch, operations, env) {
  const out = { errors: [], warnings: [], createdIds: [], updatedIds: [], manipulatedIds: [], deletedIds: [], operationResults: [] }
  let applied = null
  try {
    if (operations.length > 0) applied = applyBoardBatch(before, batch, env)
  } catch (error) {
    out.errors.push(error?.message || 'Batch execution failed')
  }
  if (applied) {
    const { receipt } = applied
    out.errors.push(...receipt.errors)
    for (const key of ['createdIds', 'updatedIds', 'manipulatedIds', 'deletedIds', 'operationResults']) out[key].push(...receipt[key])
  }
  return { applied, out }
}

/** The layout check for a list that draws layout pages, or null. It reads the current page's shapes as the window's editor hands them out. */
function layoutCheck(operations, board) {
  if (!operations.some(isLayoutBatchOperation)) return null
  return verifyLayoutArtifactIntegrity({ shapes: pageShapes(board).map(normalizeNativeShape) })
}

/**
 * Save the board when the list changed an item. Refused when the file's items
 * changed after `file` was loaded. The board's name, star and archive mark are
 * left out: they can change without that check noticing, and the save then
 * keeps what the file holds.
 */
async function saveIfChanged(vaultRoot, { kind, id, file, before, applied, after }, ctx) {
  if (!applied || !changedAnItem(before, applied)) return { saved: false, rev: file.rev, contentRev: file.contentRev }
  const { title: _title, starred: _starred, archived: _archived, ...content } = file.document
  const written = await saveCanvas(vaultRoot, {
    kind,
    id,
    snapshot: { ...content, shapes: after.shapes },
    expectedRev: file.contentRev,
  }, ctx)
  return { saved: true, rev: written.rev, contentRev: written.contentRev }
}

/**
 * Apply `batch` ({ id, goal, operations }) to the closed board `kind`/`id`.
 * `loaded` is the board as loadCanvas gave it, when the caller already has it.
 *
 * Returns { answer, shapes, notes, leftToDraw, saved, rev, contentRev }: the
 * answer in the window's shape, the board's items after the list, what the
 * engine noted for the lesson log and for picture captions, the diagrams left
 * to draw, whether the file was written, and the file's two revisions (the
 * next save checks `contentRev`).
 */
export async function applyBatchToClosedBoard(vaultRoot, { kind, id, batch, loaded = null }, ctx = {}) {
  const startedAt = Date.now()
  const operations = Array.isArray(batch?.operations) ? batch.operations : []
  const file = loaded || await loadCanvas(vaultRoot, kind, id, ctx)
  if (!file) throw new Error(`There is no ${kind} board "${id}" to change.`)
  const before = boardOf(file.document)
  const { applied, out } = applyList(before, batch, operations, await journalEnv(vaultRoot, { kind, id, before, operations }))
  const leftToDraw = takeLeftToDraw(out.operationResults)
  const after = applied ? withDrawMarks(applied.board, leftToDraw) : before
  const { saved, rev, contentRev } = await saveIfChanged(vaultRoot, { kind, id, file, before, applied, after }, ctx)
  return {
    answer: batchAnswer(batch || {}, operations, out, { durationMs: Date.now() - startedAt, layoutIntegrity: layoutCheck(operations, after), undoable: false }),
    shapes: after.shapes,
    notes: applied?.notes || null,
    leftToDraw,
    saved,
    rev,
    contentRev,
  }
}
