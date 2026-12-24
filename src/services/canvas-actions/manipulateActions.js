/**
 * One operation on existing items, sent on its own. The board engine applies
 * move, delete, align, distribute, layout and style. Undo, render, select,
 * clear_selection and connector are the window's own.
 */
import { normalizeConnectorRouting } from '../../canvas-engine/utils/connectorRouting.js'
import { history } from '../../canvas-engine/core/history.js'
import { buildComputedRenderPatch } from '../../canvas-engine/computed/renderComputed.js'
import { pushSnapshotHistory, snapshotShapes, updateShape } from './shapeHistory.js'
import { commitOneStep } from './engineCommit.js'

// The operations the board engine applies, each as its own undo step, and the name of that step.
const ENGINE_OPERATIONS = Object.freeze({
  delete: 'Em delete shapes',
  move: 'Em move shapes',
  align: 'Em align shapes',
  distribute: 'Em distribute shapes',
  layout: 'Em layout shapes',
  style: 'Em style shapes',
})

/** One operation through the board engine: what the step answered, and whether it can be undone. */
function manipulateThroughEngine(editor, operation, targets, opParams) {
  const step = { actionType: 'manipulate', params: { operation, targets, params: opParams } }
  const { raw, undoable } = commitOneStep(editor, step, ENGINE_OPERATIONS[operation])
  return { ...raw, undo: { available: undoable } }
}

// The other operations whose before and after go on the undo stack.
const UNDOABLE_MANIPULATIONS = new Set(['connector', 'render'])

function manipulateUndo() {
  if (typeof history.canUndo === 'function' && !history.canUndo()) {
    return { action: 'undo', success: false, error: 'Nothing to undo' }
  }
  history.undo()
  return { action: 'undo', success: true }
}

/** The receipt for a render target that is not a diagram. */
function notComputedReceipt(id) {
  return {
    id,
    status: 'failed',
    accepted: false,
    applied: false,
    verified: false,
    code: 'invalid_render_target',
    stage: 'validation',
    retryable: false,
    recovery: { action: 'retarget', maxAttempts: 1 },
    error: 'Target is not a computed object.',
  }
}

/** What the first failed render says about why, for the render receipt. */
function renderFailureWords(failedReceipts) {
  const primaryFailure = failedReceipts[0] || null
  if (!primaryFailure) return {}
  return {
    ...(primaryFailure.code ? { code: primaryFailure.code } : {}),
    ...(primaryFailure.stage ? { stage: primaryFailure.stage } : {}),
    retryable: failedReceipts.every((receipt) => receipt.retryable === true),
    ...(primaryFailure.recovery ? { recovery: primaryFailure.recovery } : {}),
  }
}

async function manipulateRender(editor, targets, opParams, { pushUndo }) {
  const receipts = []
  const failedIds = []
  for (const id of targets) {
    const shape = editor.getShape?.(id)
    if (!shape || shape.type !== 'computed') {
      failedIds.push(id)
      receipts.push(notComputedReceipt(id))
      continue
    }
    const result = await buildComputedRenderPatch(shape, { actor: 'muse', fit: opParams.fit !== false })
    updateShape(editor, id, result.patch)
    receipts.push({ id, ...result.receipt, success: result.ok })
    if (!result.ok) failedIds.push(id)
  }
  const manipulatedIds = targets.filter((id) => !failedIds.includes(id))
  const failedReceipts = receipts.filter((receipt) => receipt.status === 'failed')
  const success = failedIds.length === 0 && targets.length > 0
  return {
    action: 'render',
    count: manipulatedIds.length,
    manipulatedIds,
    failedIds,
    receipts,
    success,
    status: success ? 'verified' : 'failed',
    accepted: targets.length > 0,
    applied: manipulatedIds.length > 0,
    verified: success,
    ...renderFailureWords(failedReceipts),
    ...(failedIds.length ? { error: `Render failed for: ${failedIds.join(', ')}` } : {}),
    undo: { available: pushUndo('Em render computed') },
  }
}

// The connector words a manipulate copies to an arrow or line as given.
const CONNECTOR_PLAIN_WORDS = ['elbowAxis', 'dash', 'color', 'strokeWidth', 'arrowheadStart', 'arrowheadEnd']

/** A connector's new routing and bend, from what the change gives and what the arrow has. */
function connectorRoute(shape, p) {
  const route = normalizeConnectorRouting({
    routing: p.routing ?? shape?.props?.routing,
    bend: p.bend ?? shape?.props?.bend,
  })
  return { routing: route.routing, bend: route.bend }
}

/** The props a connector change sets on one arrow or line. */
function connectorPropsPatch(shape, p) {
  const propsPatch = {}
  if (p.label !== undefined) propsPatch.label = p.label
  if (p.bend !== undefined || p.routing !== undefined) Object.assign(propsPatch, connectorRoute(shape, p))
  for (const key of CONNECTOR_PLAIN_WORDS) {
    if (p[key] !== undefined) propsPatch[key] = p[key]
  }
  if (p.startBound !== undefined) propsPatch.startBinding = p.startBound ? { shapeId: p.startBound } : null
  if (p.endBound !== undefined) propsPatch.endBinding = p.endBound ? { shapeId: p.endBound } : null
  return propsPatch
}

async function manipulateConnector(editor, targets, opParams, { pushUndo }) {
  const { appendLinePoint } = await import('../../canvas-engine/utils/connectorGeometry.js')
  const p = opParams || {}
  for (const id of targets) {
    const shape = editor.getShape(id)
    if (!shape) continue
    const propsPatch = connectorPropsPatch(shape, p)
    if (Object.keys(propsPatch).length) {
      updateShape(editor, id, { props: propsPatch })
    }
    if (p.appendPoint && shape.type === 'line') {
      const patch = appendLinePoint(shape, p.appendPoint)
      if (patch) updateShape(editor, id, patch)
    }
  }
  return { action: 'connector', count: targets.length, manipulatedIds: targets, success: true, undo: { available: pushUndo('Em update connector') } }
}

const MANIPULATIONS = Object.freeze({
  undo: manipulateUndo,
  render: manipulateRender,
  select: (editor, targets) => {
    editor.setSelectedShapes(targets)
    return { action: 'select', count: targets.length, success: true }
  },
  clear_selection: (editor) => {
    editor.setSelectedShapes([])
    return { action: 'clear_selection', success: true }
  },
  connector: manipulateConnector,
})

/** manipulate: one operation on existing items (the older tools), its own undo step. */
export async function manipulateAction(editor, params) {
  const { operation, targets = [], params: opParams = {} } = params
  if (Object.hasOwn(ENGINE_OPERATIONS, operation)) return manipulateThroughEngine(editor, operation, targets, opParams)
  const undoable = UNDOABLE_MANIPULATIONS.has(operation)
  const before = undoable ? snapshotShapes(editor, targets) : []
  const pushUndo = (label) => {
    const after = undoable ? snapshotShapes(editor, targets) : []
    return pushSnapshotHistory({ label, editor, before, after })
  }
  const run = Object.hasOwn(MANIPULATIONS, operation) ? MANIPULATIONS[operation] : null
  if (!run) {
    console.warn('[EmCanvas] Unknown manipulate operation:', operation)
    return { action: operation, success: false }
  }
  return run(editor, targets, opParams, { pushUndo })
}
