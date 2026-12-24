/**
 * A batch of Em's changes in the window: the board engine applies it, this
 * file puts the result on the board as one undo step, draws the diagrams the
 * batch left to draw, and builds the batch's receipt.
 */
import { history } from '../../canvas-engine/core/history.js'
import { applyBoardBatch } from '../../canvas-engine/core/boardEngine.js'
import { isLayoutBatchOperation, verifyLayoutArtifactIntegrity } from '../../canvas-engine/core/boardLayoutCheck.js'
import { isGroup } from '../../canvas-engine/core/groups.js'
import { batchAnswer } from '../../canvas-engine/core/boardReceipt.js'
import { changedTheBoard, engineEnv, passOnEngineNotes, takeBackAndPutOn, writeBoardAsEm } from './engineCommit.js'
import { buildComputedRenderPatch } from '../../canvas-engine/computed/renderComputed.js'
import { withNewMapsInView } from './newMapPlace.js'
import { findJournal, isJournalStep } from '../../canvas-engine/utils/writtenShapes.js'
import { journalStart } from '../notesPane.js'
import { cloneShape, updateShape } from './shapeHistory.js'

function applyCachedRenderedPatches(editor, renderedPatches) {
  for (const [id, patch] of renderedPatches) {
    if (!editor.getShape?.(id)) continue
    updateShape(editor, id, cloneShape(patch))
  }
}

// What a render step left to draw, and whether its render may fit the shape to the output.
function pendingRender(result) {
  const later = result.renderLater
  return { ids: later?.ids, fit: later?.fit !== false }
}

/** Draw one diagram a batch made or changed; returns what did not draw, or null. */
async function renderBatchDiagram(editor, id, fit, renderedPatches, asPartOfTheStep) {
  const shape = editor.getShape?.(id)
  if (!shape || shape.type !== 'computed') return id
  try {
    const rendered = await buildComputedRenderPatch(shape, { actor: 'muse', fit })
    asPartOfTheStep(() => updateShape(editor, id, rendered.patch))
    renderedPatches.set(id, cloneShape(rendered.patch))
    return rendered.ok ? null : `${id} (${rendered.receipt?.error || 'render failed'})`
  } catch (error) {
    return `${id} (${error?.message || 'render failed'})`
  }
}

/**
 * Diagrams made or changed in the batch are drawn now, after the sync
 * history command. Cache each rendered patch so redo restores the drawn
 * output along with the source edit. Each drawing is written through
 * `asPartOfTheStep`, so undo takes the drawing back along with the source edit.
 */
async function renderBatchDiagrams(editor, out, renderedPatches, asPartOfTheStep) {
  for (const result of out.operationResults) {
    const { ids, fit } = pendingRender(result)
    delete result.renderLater
    if (!result.success || !ids?.length) continue
    const failed = []
    for (const id of ids) {
      const problem = await renderBatchDiagram(editor, id, fit, renderedPatches, asPartOfTheStep)
      if (problem) failed.push(problem)
    }
    if (failed.length) {
      result.success = false
      result.error = `The diagram did not draw: ${failed.join(', ')}.`
      out.errors.push(result.error)
    }
  }
}

/** The batch's receipt: what landed, by id, and whether it can be undone. */
function batchReceipt(editor, batch, operations, out, { startedAt, verifyLayout }) {
  const layoutIntegrity = verifyLayout && typeof editor.getCurrentPageShapes === 'function'
    ? verifyLayoutArtifactIntegrity({ shapes: editor.getCurrentPageShapes() })
    : null
  return batchAnswer(batch, operations, out, { durationMs: Date.now() - startedAt, layoutIntegrity })
}

// ── The board engine's batch ──────────────────────────────────────────────────
//
// A batch is applied by the board engine
// (canvas-engine/core/boardEngine.js): it works out the next board from the
// one in the store, and this file puts that board in the store as one undo
// step, tells the lesson log what the engine noted, has new pictures
// described, and draws the diagrams the batch left to draw.

/** Each drawn diagram and the groups around it: drawing may resize the diagram, and its groups then refit. */
function drawnIds(shapes, renderedPatches) {
  const ids = [...renderedPatches.keys()]
  for (const drawn of renderedPatches.keys()) {
    for (let id = shapes[drawn]?.parentId; isGroup(shapes[id]); id = shapes[id].parentId) ids.push(id)
  }
  return ids
}

/**
 * The items a batch touched as they are on the board now, in the form the
 * runtime gets the whole board in (collectCanvasContext in museLocalClient.js),
 * in the board's order, and the ids taken off the board. An item deleted and
 * made again under its id is in both: it has a new place in that order.
 *
 * Beside the ids the answer names, this holds what followed from them: items
 * carried along with a frame, a group that refit or dissolved. A change the
 * person made elsewhere meanwhile is not in it: the runtime reads what Em
 * moved from its copy (last-moves.js).
 */
function boardChanges(editor, answer, applied, renderedPatches) {
  const { shapes } = editor.readBoard()
  const ids = new Set([
    ...answer.createdIds,
    ...answer.updatedIds,
    ...answer.manipulatedIds,
    ...answer.deletedIds,
    ...Object.keys(applied?.inverse.shapes || {}),
    ...drawnIds(shapes, renderedPatches),
  ])
  return {
    items: Object.values(shapes).filter((shape) => ids.has(shape.id)),
    removedIds: [...ids].filter((id) => !shapes[id] || answer.deletedIds.includes(id)),
  }
}

/**
 * What a journal this list starts begins with, or undefined when it starts
 * none. It is read before the list is applied, so when it cannot be read, or
 * another board opened meanwhile, nothing in the list is applied.
 */
async function journalForBatch(editor, operations) {
  if (!operations.some(isJournalStep) || findJournal(editor.readBoard().shapes)) return undefined
  const start = await journalStart()
  if (!start) throw new Error('the board journal could not be started just now')
  return start
}

async function engineBatchAction(editor, batch, operations, { withItems }) {
  const startedAt = Date.now()
  const renderedPatches = new Map()
  const out = { errors: [], warnings: [], createdIds: [], updatedIds: [], manipulatedIds: [], deletedIds: [], operationResults: [] }
  let applied = null
  let step = null
  let landed = false
  const apply = () => {
    // The first time, the board the engine worked out. A redo: what the batch changed, put on again.
    writeBoardAsEm(editor, landed ? step.redone() : applied.board)
    landed = true
    passOnEngineNotes(editor, applied.notes)
    applyCachedRenderedPatches(editor, renderedPatches)
  }
  try {
    if (operations.length > 0) {
      const journal = await journalForBatch(editor, operations)
      const before = editor.readBoard()
      applied = applyBoardBatch(before, { ...batch, operations: withNewMapsInView(editor, operations) }, { ...engineEnv(editor), journal })
      if (changedTheBoard(before, applied)) {
        step = takeBackAndPutOn(editor, before, applied)
        history.execute({
          label: batch.goal || 'Em canvas program',
          apply,
          // An undo is the person's doing: written plainly, so the lesson log sees them take Em's change back.
          revert: () => editor.writeBoard(step.undone()),
        })
      } else {
        // Nothing to take back: the undo list stays as it was, as after a lone step that changes nothing.
        passOnEngineNotes(editor, applied.notes)
      }
    }
  } catch (error) {
    out.errors.push(error?.message || 'Batch execution failed')
  }
  if (applied) {
    const { receipt } = applied
    out.errors.push(...receipt.errors)
    for (const key of ['createdIds', 'updatedIds', 'manipulatedIds', 'deletedIds', 'operationResults']) out[key].push(...receipt[key])
  }
  await renderBatchDiagrams(editor, out, renderedPatches, step ? step.alsoTakesBack : (write) => write())
  const answer = batchReceipt(editor, batch, operations, out, { startedAt, verifyLayout: operations.some(isLayoutBatchOperation) })
  return withItems ? { ...answer, boardChanges: boardChanges(editor, answer, applied, renderedPatches) } : answer
}

/**
 * batch: a list of changes applied as one undo step (change_board, canvas
 * programs). The runtime asks `withItems` to also get `boardChanges`, for its
 * own copy of the board.
 */
export async function batchAction(editor, params) {
  const batch = params.batch || params
  const operations = Array.isArray(batch.operations) ? batch.operations : []
  return engineBatchAction(editor, batch, operations, { withItems: params.withItems === true })
}
