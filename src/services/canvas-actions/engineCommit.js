/**
 * Putting the board engine's work on the board in the window.
 *
 * The engine (canvas-engine/core/boardEngine.js) works out the next board
 * from the one in the store. This file writes that board as Em's own write,
 * tells the lesson log what the engine noted, has new pictures described, and
 * knows how to take a change back (undo) and put it on again (redo).
 */
import { history } from '../../canvas-engine/core/history.js'
import { applyBoardBatch } from '../../canvas-engine/core/boardEngine.js'
import { fieldStep, fieldStepper } from '../../canvas-engine/core/fieldStep.js'
import { applyNoteContentFit } from '../../canvas-engine/utils/noteContentFit.js'
import { markEmEdit, recordIgnoredWords, withEmWrite } from '../../canvas-engine/ai/lessonLog.js'
import { measureNodeSize } from '../../canvas-engine/mindmap/measure.js'
import { findJournal, withOneJournal } from '../../canvas-engine/utils/writtenShapes.js'

/** What the engine may use from the window: a real canvas to fit notes and to size mind map nodes, and the board's pictures. */
export const engineEnv = (editor) => ({ fitNote: applyNoteContentFit, measureNodeSize, assets: editor.assets?.() })

/**
 * How to take one of Em's changes back (undo) and put it on again (redo).
 *
 * Both touch only the fields the change touched. Whatever happened to the same
 * items afterwards without an undo step of its own stays: writing in the notes
 * pane, an arrow's label, a picture's final address or description. An item
 * Em made, taken off by undo, comes back on redo as it was when it left.
 * The selection and the open group go back to what they were, as before.
 */
export function takeBackAndPutOn(editor, before, applied) {
  const changed = (shapes) => Object.fromEntries(Object.keys(applied.inverse.shapes).filter((id) => shapes[id]).map((id) => [id, shapes[id]]))
  const { back, on } = fieldStepper(fieldStep(changed(before.shapes), changed(applied.board.shapes)))
  const drawn = []
  // A redo of the step that started the board's journal finds the one the Notes pane may have made since.
  const startedJournal = findJournal(before.shapes) ? null : findJournal(applied.board.shapes)?.id
  const board = (shapesNow, { selectedIds, activeGroupId }) => {
    const now = editor.readBoard()
    return { ...now, shapes: shapesNow(now.shapes), selectedIds: new Set(selectedIds), activeGroupId: activeGroupId ?? null }
  }
  return {
    undone: () => board((shapes) => back(drawn.reduceRight((left, part) => part.back(left), shapes)), before),
    redone: () => board((shapes) => withOneJournal(on(shapes), startedJournal), applied.board),
    /**
     * A write that is part of the same change though it lands a moment later:
     * a diagram drawn once its new source is in. Undo takes it back too. On
     * redo the caller draws again from what it kept.
     */
    alsoTakesBack: (write) => {
      const was = editor.readBoard().shapes
      write()
      drawn.push(fieldStepper(fieldStep(was, editor.readBoard().shapes)))
    },
  }
}

/** Tell the lesson log what the engine noted, and have the new pictures described. */
export function passOnEngineNotes(editor, notes) {
  for (const { id, props } of notes.emEdits) markEmEdit(id, props)
  for (const item of notes.ignoredWords) recordIgnoredWords([item], () => item.type)
  for (const id of notes.newImageIds) editor.describeNewImage?.(id)
}

/** Em's own write: the lesson log must not count it as the person's fix. */
export function writeBoardAsEm(editor, board) {
  withEmWrite(() => editor.writeBoard(board))
}

const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** True when undoing would change something: a shape, the selection or the open group. */
export function changedTheBoard(before, applied) {
  const after = applied.board
  if (Object.keys(applied.inverse.shapes).some((id) => !sameValue(before.shapes[id], after.shapes[id]))) return true
  if ((before.activeGroupId ?? null) !== (after.activeGroupId ?? null)) return true
  const was = [...before.selectedIds]
  const now = new Set(after.selectedIds)
  return was.length !== now.size || was.some((id) => !now.has(id))
}

/**
 * One step, applied by the engine as its own undo step. A step that changes
 * nothing (the engine refused it, or there was nothing to do) leaves the
 * board and the undo list as they were. Returns the step's line of the
 * engine's receipt, the step's full answer, and whether there is now
 * something to undo.
 */
export function commitOneStep(editor, step, label) {
  const before = editor.readBoard()
  const applied = applyBoardBatch(before, { operations: [step] }, engineEnv(editor))
  const line = applied.receipt.operationResults[0] || { success: false }
  const raw = applied.results[0] || line
  if (!changedTheBoard(before, applied)) {
    passOnEngineNotes(editor, applied.notes)
    return { line, raw, undoable: false }
  }
  const { undone, redone } = takeBackAndPutOn(editor, before, applied)
  writeBoardAsEm(editor, applied.board)
  passOnEngineNotes(editor, applied.notes)
  history.push({
    label,
    // Undo and redo are the person's doing: written plainly, so the lesson log sees them.
    apply: () => editor.writeBoard(redone()),
    revert: () => editor.writeBoard(undone()),
  })
  return { line, raw, undoable: true }
}
