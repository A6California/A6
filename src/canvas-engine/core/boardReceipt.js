/**
 * The answer to a list of changes, as every caller reads it: what landed, by
 * id, and whether it can be undone. The window builds it for an open board
 * and the runtime for a closed one, both from the board engine's receipt.
 */

const uniqueIds = (ids) => [...new Set((ids || []).filter(Boolean))]

/**
 * `out` holds what happened: errors, warnings, the ids made, updated, moved
 * and deleted, and one line per step. `undoable` is false where no undo list
 * holds the change (a closed board).
 */
export function batchAnswer(batch, operations, out, { durationMs, layoutIntegrity = null, undoable = true }) {
  const applied = out.operationResults.filter(result => result.success).length
  const confirmedCount = out.operationResults.filter(result => result.success && result.confirmed !== false).length
  const transactionId = batch.transactionId || batch.id
  return {
    action: 'batch',
    transactionId,
    requested: operations.length,
    applied,
    confirmedCount,
    createdIds: uniqueIds(out.createdIds),
    updatedIds: uniqueIds(out.updatedIds),
    manipulatedIds: uniqueIds(out.manipulatedIds),
    deletedIds: uniqueIds(out.deletedIds),
    operationResults: out.operationResults,
    ...(layoutIntegrity ? { layoutIntegrity } : {}),
    success: out.errors.length === 0 && confirmedCount === operations.length,
    errors: out.errors,
    warnings: out.warnings,
    durationMs,
    undo: { available: undoable && applied > 0, transactionId },
  }
}
