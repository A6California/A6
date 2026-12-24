/**
 * The window's own batch code, as it ran before the window switched to the
 * board engine (PR 844). Nothing in the app uses it any more. It is kept here
 * as the second program the engine is compared against
 * (src/canvas-engine/core/boardEngine.compare.test.js), and for the unit tests
 * that were written against its steps.
 *
 * It applies each step straight to an editor (the canvas adapter), one store
 * write at a time, and undoes a batch by putting back snapshots.
 *
 * It is frozen but for the changes listed here, each made on purpose:
 *  1. A group moves as far as asked. The store carries a group's items when the
 *     group moves, and this code then carried them again, so they went twice as
 *     far. The engine had copied that bug, and both are fixed. Here: the group
 *     lines in windowShapeWrites.js, and applyBatchMove below leaves out a
 *     target that sits inside another target that is a group.
 *  2. A locked item is left alone (Espen's choice, 2026-12-22). move, delete,
 *     align, distribute and layout skip a locked target and name it on the
 *     step's receipt. A locked item inside a frame stays put when the frame
 *     moves and stays on the board when it is deleted. Here: the "Locked
 *     items" part of windowShapeWrites.js and the calls to it below.
 *  3. A locked item is not moved, resized, re-parented or replaced by the other
 *     steps either (the same choice). An update or style step that sets a
 *     place, a size or a parent skips a locked target whole, and a create
 *     refuses the id of a locked item. Here: `styleWithoutLocked` and the lock
 *     check in applyBatchUpdate below, and `replacesLocked` in windowShapeWrites.js.
 *  4. What a lock holds, and what a moved or deleted item takes along, in more
 *     detail (the review of changes 2 and 3). An item in a locked group counts
 *     as locked. A step looks inside a target on the target's own page. An item
 *     that an auto-layout frame places goes where the frame goes, locked or
 *     not, and a locked item that a named frame brings is not said to be left.
 *     Here: `lockHolds`, `comesAlong` and `heldDirectlyBy` in
 *     windowShapeWrites.js.
 *  5. The steps of change 3 leave a locked item alone whatever they set, and so
 *     does bringToFront (the same choice). Only render still reaches a locked item.
 */
import { history } from '../../src/canvas-engine/core/history.js'
import { applyNoteContentFit } from '../../src/canvas-engine/utils/noteContentFit.js'
import { markEmEdit, recordIgnoredWords } from '../../src/canvas-engine/ai/lessonLog.js'
import { missingGroupReason } from '../../src/canvas-engine/utils/imageSrcProblem.js'
import { buildComputedRenderPatch } from '../../src/canvas-engine/computed/renderComputed.js'
import { applyStyleSteps } from '../../src/canvas-engine/core/boardStyle.js'
import { applyUpdateStep, shapeUpdatesFromConfig as coreShapeUpdatesFromConfig } from '../../src/canvas-engine/core/boardUpdate.js'
import {
  MINDNODE_GENERIC_CREATE_ERROR,
  buildShapeFromConfig as coreBuildShapeFromConfig,
  imageCreateRefusal,
  isRawMindnodeCreateType,
} from '../../src/canvas-engine/core/boardCreate.js'
import { verifyLayoutArtifactIntegrity } from '../../src/canvas-engine/core/boardLayoutCheck.js'
import {
  MOVING_OPERATIONS,
  cloneShape,
  deletableIds,
  deleteShapes,
  frameDescendantIds,
  lockHolds,
  movingWithChildren,
  replacesLocked,
  restoreShape,
  ridesWithTargetGroup,
  setLockedFree,
  snapshotShapes,
  uniqueIds,
  updateShape,
  withLockedNamed,
  withoutLockedTargets,
} from './windowShapeWrites.js'

// ── create ────────────────────────────────────────────────────────────────────

const buildShapeFromConfig = (type, config) => coreBuildShapeFromConfig(type, config, applyNoteContentFit)

// ── style ─────────────────────────────────────────────────────────────────────

const STYLE_EFFECTS = { write: updateShape, markEdit: markEmEdit, recordIgnored: recordIgnoredWords }

export function applyStyleOperation(editor, targets, opParams, { pushUndo = null } = {}) {
  return applyStyleSteps(editor, targets, opParams, { pushUndo, effects: STYLE_EFFECTS })
}

// ── update ────────────────────────────────────────────────────────────────────

/** Store the update, then bring along what sits inside a frame that moved. */
function writeUpdate(editor, id, updates) {
  movingWithChildren(editor, [id], () => updateShape(editor, id, updates))
}

const UPDATE_EFFECTS = { fitNote: applyNoteContentFit, write: writeUpdate, recordIgnored: recordIgnoredWords }

export function shapeUpdatesFromConfig(type, config, existingShape = null) {
  return coreShapeUpdatesFromConfig(type, config, existingShape, applyNoteContentFit)
}

export function applyBatchUpdate(editor, params) {
  const before = editor.readBoard().shapes
  const id = params.id || params.config?.id
  if (lockHolds(before, id)) {
    return { action: 'update', success: false, error: `Locked, so left alone: ${id}`, locked: [id] }
  }
  return withLockedNamed(editor, before, applyUpdateStep(editor, params, UPDATE_EFFECTS))
}

// ── move, delete, align, distribute, layout, render ───────────────────────────

// A move that names a place (x, y, toX or toY) rather than only a distance.
function moveNamesPlace(opParams) {
  return opParams.x !== undefined || opParams.y !== undefined || opParams.toX != null || opParams.toY != null
}

// The write a batch move makes: through updateShape, so the lesson log knows it was Em.
const batchWrite = (editor) => (id, patch) => updateShape(editor, id, patch)

// Move several targets as one block, so its top-left corner lands on the named place.
function moveTargetsAsBlock(editor, targets, opParams, write) {
  const boundsList = targets
    .map((id) => editor.getShapePageBounds?.(id))
    .filter(Boolean)
  if (boundsList.length > 0) {
    const minX = Math.min(...boundsList.map((bounds) => bounds.x))
    const minY = Math.min(...boundsList.map((bounds) => bounds.y))
    const dx = (opParams.x ?? opParams.toX ?? minX) - minX
    const dy = (opParams.y ?? opParams.toY ?? minY) - minY
    for (const id of targets) {
      const shape = editor.getShape(id)
      if (shape) {
        write(id, {
          x: (shape.x || 0) + dx,
          y: (shape.y || 0) + dy,
        })
      }
    }
  }
}

// Move one shape on its own: to x,y, else by dx,dy, else to toX,toY.
function moveTargetAlone(editor, id, shape, opParams, write) {
  if (opParams.x !== undefined || opParams.y !== undefined) {
    write(id, {
      x: opParams.x ?? shape.x,
      y: opParams.y ?? shape.y,
    })
  } else if (opParams.dx !== undefined || opParams.dy !== undefined) {
    write(id, {
      x: (shape.x || 0) + (opParams.dx || 0),
      y: (shape.y || 0) + (opParams.dy || 0),
    })
  } else if (opParams.toX != null || opParams.toY != null) {
    write(id, {
      x: opParams.toX ?? shape.x,
      y: opParams.toY ?? shape.y,
    })
  }
}

// The batch "move" step: several targets sent to a place move as a block, otherwise each moves alone.
function applyBatchMove(editor, targets, opParams) {
  const write = batchWrite(editor)
  const movers = targets.filter((id) => !ridesWithTargetGroup(editor, targets, id))
  if (moveNamesPlace(opParams) && targets.length > 1) {
    moveTargetsAsBlock(editor, movers, opParams, write)
  } else {
    for (const id of movers) {
      const shape = editor.getShape(id)
      if (!shape) continue

      moveTargetAlone(editor, id, shape, opParams, write)
    }
  }
  return { action: 'move', count: targets.length, manipulatedIds: targets, success: true }
}

// The batch "delete" step: remove the targets and everything inside them.
function applyBatchDelete(editor, targets) {
  const expandedTargets = deletableIds(editor, targets)
  setLockedFree(editor, expandedTargets)
  deleteShapes(editor, expandedTargets)
  return { action: 'delete', count: expandedTargets.length, deletedIds: expandedTargets, success: true }
}

// The batch "render" step: check the targets are diagrams and hand them back to be drawn later.
function applyBatchRender(editor, targets, opParams = {}) {
  // Drawing Mermaid is async and a batch applies in one synchronous undo
  // step, so the batch draws these once its changes are in (below).
  const notComputed = targets.filter((id) => editor.getShape?.(id)?.type !== 'computed')
  if (notComputed.length) return { action: 'render', success: false, error: `Not a diagram: ${notComputed.join(', ')}` }
  // fit: false (an SVG created with an explicit w and h) keeps that box on its first render.
  return { action: 'render', success: true, manipulatedIds: [...targets], renderLater: { ids: [...targets], fit: opParams.fit !== false } }
}

// What a batch render step left to draw, and whether its render may fit the shape to the output.
export function pendingBatchRender(result) {
  const later = result.renderLater
  return { ids: later?.ids, fit: later?.fit !== false }
}

// The batch "align" step: line the targets up when the editor can.
function applyBatchAlign(editor, targets, opParams) {
  if (typeof editor.alignShapes === 'function' && opParams.alignment) {
    editor.alignShapes(targets, opParams.alignment)
  }
  return { action: 'align', count: targets.length, manipulatedIds: targets, success: true }
}

// The batch "distribute" step: space the targets out when the editor can.
function applyBatchDistribute(editor, targets, opParams) {
  if (typeof editor.distributeShapes === 'function') {
    editor.distributeShapes(targets, opParams.axis || 'horizontal', opParams.spacing)
  }
  return { action: 'distribute', count: targets.length, manipulatedIds: targets, success: true }
}

// The batch "layout" step: arrange the targets when the editor can.
function applyBatchLayout(editor, targets, opParams) {
  if (typeof editor.layoutShapes === 'function') {
    editor.layoutShapes(targets, opParams)
  }
  return { action: 'layout', count: targets.length, manipulatedIds: targets, success: true }
}

function applyBatchManipulationOnly(editor, params) {
  const { operation, targets = [], params: opParams = {} } = params || {}
  switch (operation) {
    case 'bringToFront':
      // Moved (adopted) items keep their old stacking; lift them above shapes
      // the same batch just created around them (a kept tray's panels).
      editor.bringToFront?.(targets)
      return { action: 'bringToFront', count: targets.length, manipulatedIds: [...targets], success: true }

    case 'delete':
      return applyBatchDelete(editor, targets)

    case 'move':
      return applyBatchMove(editor, targets, opParams)

    case 'style':
      return applyStyleOperation(editor, targets, opParams)

    case 'render':
      return applyBatchRender(editor, targets, opParams)

    case 'align':
      return applyBatchAlign(editor, targets, opParams)

    case 'distribute':
      return applyBatchDistribute(editor, targets, opParams)

    case 'layout':
      return applyBatchLayout(editor, targets, opParams)

    default:
      return { action: operation, success: false, error: `Unsupported batch manipulate operation "${operation}"` }
  }
}

/** A style step without its locked targets (deliberate change 3). It carries nothing, so nothing inside a frame is named. */
function styleWithoutLocked(editor, targets, runOn) {
  const { shapes } = editor.readBoard()
  const left = uniqueIds(targets).filter((id) => lockHolds(shapes, id))
  if (!left.length) return runOn(targets)
  const words = `Locked, so left alone: ${left.join(', ')}`
  const rest = targets.filter((id) => !left.includes(id))
  if (!rest.some((id) => shapes[id])) return { action: 'style', success: false, error: words, locked: left }
  const result = runOn(rest)
  return result.success ? { ...result, locked: left } : { ...result, error: `${result.error.replace(/\.$/, '')}. ${words}` }
}

export function applyBatchManipulation(editor, params) {
  const { operation, targets = [] } = params || {}
  const runOn = (ids) => applyBatchManipulationOnly(editor, { ...params, targets: ids })
  if (MOVING_OPERATIONS.has(operation)) return withoutLockedTargets(editor, { operation, targets }, (ids) => movingWithChildren(editor, ids, () => runOn(ids)))
  if (operation === 'delete') return withoutLockedTargets(editor, { operation, targets }, runOn)
  if (operation === 'bringToFront') return withoutLockedTargets(editor, { operation, targets }, runOn)
  if (operation === 'style') return styleWithoutLocked(editor, targets, runOn)
  return applyBatchManipulationOnly(editor, params)
}

// ── the batch ─────────────────────────────────────────────────────────────────

function manipulateTargetIds(params, editor) {
  const targets = Array.isArray(params.targets) ? params.targets : []
  const expands = params.operation === 'delete' || MOVING_OPERATIONS.has(params.operation)
  return expands ? frameDescendantIds(editor, targets) : targets
}

function existingCreateTargetIds(params, editor) {
  // A create that reuses an id already on the board replaces that shape (a
  // tray or template rebuilt in place). Snapshot it so undo can put it back:
  // the revert deletes every created id, then restores these snapshots.
  const id = params.config?.id || params.id
  return id && editor.getShape?.(id) ? [id] : []
}

function targetIdsForBatchOperation(op, editor) {
  const params = op?.params || {}
  if (op?.actionType === 'update') {
    // A frame that moves carries its items, so they go back on undo too.
    const id = params.id || params.config?.id
    return frameDescendantIds(editor, id ? [id] : [])
  }
  if (op?.actionType === 'manipulate') return manipulateTargetIds(params, editor)
  if (op?.actionType === 'create') return existingCreateTargetIds(params, editor)
  return []
}

function isLayoutBatchOperation(op) {
  const config = op?.params?.config || op?.params || {}
  return String(config?.meta?.source || '').startsWith('layout:')
    || op?.params?.params?.reason === 'replace-layout-template'
}

/**
 * A create that names copyOf (Em's change_board duplicate): the board copies
 * that item whole, picture and rich text included, to the id and place given.
 */
function applyBatchCopy(editor, config) {
  const fail = (error) => ({ action: 'create', success: false, error, createdIds: [] })
  if (config.parentId && !editor?.getShape?.(config.parentId)) return fail(missingGroupReason(config.parentId))
  if (typeof editor?.copyShape !== 'function') return fail('This board cannot copy items.')
  const id = editor.copyShape(config.copyOf, config)
  if (!id) return fail(`"${config.copyOf}" is not on the board to copy.`)
  return { action: 'create', success: true, createdIds: [id], id }
}

function withPinnedId(config, pinnedId) {
  if (!pinnedId || config?.id === pinnedId) return config
  return { ...(config || {}), id: pinnedId }
}

function applyBatchCreate(editor, params, pinnedId) {
  const taken = replacesLocked(editor, params)
  if (taken) return { action: 'create', success: false, error: taken, createdIds: [] }
  if (params.config?.copyOf) return applyBatchCopy(editor, withPinnedId(params.config, pinnedId))
  const config = withPinnedId(params.config || params, pinnedId)
  const type = params.type || config.type || 'note'
  if (isRawMindnodeCreateType(type)) {
    return {
      action: 'create',
      success: false,
      error: MINDNODE_GENERIC_CREATE_ERROR,
      createdIds: [],
    }
  }
  const imageReason = imageCreateRefusal(editor, type, config)
  if (imageReason) return { action: 'create', success: false, error: imageReason, createdIds: [] }
  const shape = buildShapeFromConfig(type, config)
  const created = editor.createShape(shape)
  const id = created?.id || created || shape.id
  return { action: 'create', success: true, createdIds: [id], id }
}

function applyBatchOperation(editor, op, pinnedId) {
  const params = op?.params || {}
  if (op?.actionType === 'create') return applyBatchCreate(editor, params, pinnedId)
  if (op?.actionType === 'update') return applyBatchUpdate(editor, params)
  if (op?.actionType === 'manipulate') return applyBatchManipulation(editor, params)
  return { action: op?.actionType || 'unknown', success: false, error: `Unsupported batch action "${op?.actionType}"` }
}

function applyCachedRenderedPatches(editor, renderedPatches) {
  for (const [id, patch] of renderedPatches) {
    if (!editor.getShape?.(id)) continue
    updateShape(editor, id, cloneShape(patch))
  }
}

/** The per-change receipt words a batch step may carry (A6-585), in their order. */
function batchReceiptExtras(r) {
  const extras = {}
  if (r.confirmed === false) extras.confirmed = false
  if (r.looks) extras.looks = r.looks
  if (r.ignored) extras.ignored = r.ignored
  if (r.locked) extras.locked = r.locked
  if (typeof r.settled === 'boolean') extras.settled = r.settled
  if (r.containment) extras.containment = r.containment
  if (r.renderLater) extras.renderLater = r.renderLater
  return extras
}

/** One step's line in a batch receipt. */
function batchOperationReceipt(op, result) {
  const r = result || {}
  return {
    id: op?.id,
    actionType: op?.actionType,
    success: r.success !== false,
    action: r.action,
    createdIds: r.createdIds,
    updatedIds: r.updatedIds,
    manipulatedIds: r.manipulatedIds,
    deletedIds: r.deletedIds,
    error: r.error,
    // A6-585: per-change receipts, so a list of changes can say
    // which words landed on which item.
    ...batchReceiptExtras(r),
  }
}

/** Add the ids one step made, changed, moved or removed to the batch's lists. */
function addBatchIds(out, r) {
  out.createdIds.push(...(r.createdIds || []))
  out.updatedIds.push(...(r.updatedIds || []))
  out.manipulatedIds.push(...(r.manipulatedIds || []))
  out.deletedIds.push(...(r.deletedIds || []))
}

function recordBatchOpFailure(op, result, out) {
  const label = op?.id || op?.actionType || 'unknown'
  if (result?.success === false) {
    out.errors.push(result.error || `Batch operation ${label} failed`)
    return true
  }
  if (result?.confirmed === false) {
    out.errors.push(result.error || `Batch operation ${label} was not confirmed`)
  }
  return false
}

function rememberCreatedId(op, result, opIndex, createdIdsByOpIndex) {
  if (op?.actionType !== 'create' || !createdIdsByOpIndex || createdIdsByOpIndex.has(opIndex)) return
  const id = result?.createdIds?.[0]
  if (id) createdIdsByOpIndex.set(opIndex, id)
}

/** Apply one batch step and add what it did to the batch's lists. */
function runOneBatchOperation(editor, op, out, opIndex, createdIdsByOpIndex) {
  try {
    const pinnedId = op?.actionType === 'create' ? createdIdsByOpIndex?.get(opIndex) : undefined
    const result = applyBatchOperation(editor, op, pinnedId)
    out.operationResults.push(batchOperationReceipt(op, result))
    if (recordBatchOpFailure(op, result, out)) return
    rememberCreatedId(op, result, opIndex, createdIdsByOpIndex)
    addBatchIds(out, result || {})
  } catch (error) {
    const message = error?.message || 'Batch operation failed'
    out.errors.push(message)
    out.operationResults.push({
      id: op?.id,
      actionType: op?.actionType,
      success: false,
      error: message,
    })
  }
}

/** Apply every step of a batch. A redo runs this again, so the lists start empty each time. */
function runBatchOperations(editor, operations, out, renderedPatches, createdIdsByOpIndex) {
  for (const list of [out.createdIds, out.updatedIds, out.manipulatedIds, out.deletedIds, out.operationResults, out.errors]) {
    list.length = 0
  }
  for (let i = 0; i < operations.length; i += 1) {
    runOneBatchOperation(editor, operations[i], out, i, createdIdsByOpIndex)
  }
  applyCachedRenderedPatches(editor, renderedPatches)
}

/** Draw one diagram a batch made or changed; returns what did not draw, or null. */
async function renderBatchDiagram(editor, id, fit, renderedPatches) {
  const shape = editor.getShape?.(id)
  if (!shape || shape.type !== 'computed') return id
  try {
    const rendered = await buildComputedRenderPatch(shape, { actor: 'muse', fit })
    updateShape(editor, id, rendered.patch)
    renderedPatches.set(id, cloneShape(rendered.patch))
    return rendered.ok ? null : `${id} (${rendered.receipt?.error || 'render failed'})`
  } catch (error) {
    return `${id} (${error?.message || 'render failed'})`
  }
}

/**
 * Diagrams made or changed in the batch are drawn now, after the sync
 * history command. Cache each rendered patch so redo restores the drawn
 * output along with the source edit.
 */
async function renderBatchDiagrams(editor, out, renderedPatches) {
  for (const result of out.operationResults) {
    const { ids, fit } = pendingBatchRender(result)
    delete result.renderLater
    if (!result.success || !ids?.length) continue
    const failed = []
    for (const id of ids) {
      const problem = await renderBatchDiagram(editor, id, fit, renderedPatches)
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
  const applied = out.operationResults.filter(result => result.success).length
  const confirmedCount = out.operationResults.filter(result => result.success && result.confirmed !== false).length
  const layoutIntegrity = verifyLayout && typeof editor.getCurrentPageShapes === 'function'
    ? verifyLayoutArtifactIntegrity({ shapes: editor.getCurrentPageShapes() })
    : null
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
    durationMs: Date.now() - startedAt,
    undo: { available: applied > 0, transactionId },
  }
}

/** batch: a list of changes applied as one undo step, the way the window did it before the engine. */
export async function windowBatchBeforeEngine(editor, params) {
  const batch = params.batch || params
  const operations = Array.isArray(batch.operations) ? batch.operations : []
  const startedAt = Date.now()
  const out = { errors: [], warnings: [], createdIds: [], updatedIds: [], manipulatedIds: [], deletedIds: [], operationResults: [] }
  const beforeIds = uniqueIds(operations.flatMap(op => targetIdsForBatchOperation(op, editor)))
  const before = snapshotShapes(editor, beforeIds)
  const verifyLayout = operations.some(isLayoutBatchOperation)
  const renderedPatches = new Map()
  const createdIdsByOpIndex = new Map()
  try {
    if (operations.length > 0) {
      history.execute({
        label: batch.goal || 'Em canvas program',
        apply: () => runBatchOperations(editor, operations, out, renderedPatches, createdIdsByOpIndex),
        revert: () => {
          deleteShapes(editor, [...out.createdIds])
          for (const shape of before) restoreShape(editor, shape)
        },
      })
    }
  } catch (error) {
    out.errors.push(error?.message || 'Batch execution failed')
  }
  await renderBatchDiagrams(editor, out, renderedPatches)
  return batchReceipt(editor, batch, operations, out, { startedAt, verifyLayout })
}
