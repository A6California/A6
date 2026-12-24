import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { applyBoardBatch, withItemsInside } from '../canvas-engine/core/boardEngine.js'
import { heldByLock, lockStops, lockedIdRefusal, lockedSetFree, splitLocked } from '../canvas-engine/core/boardLocks.js'
import { withTrialGroupMemory } from '../canvas-engine/core/boardRules.js'
import { MANIPULATIONS } from '../canvas-engine/core/boardSteps.js'
import { buildChildIndex, getContainerDescendants, isGroup } from '../canvas-engine/core/groups.js'
import { idsToDelete } from '../canvas-engine/mindmap/lockedNodesCore.js'

/**
 * Approve before bulk edits.
 *
 * The rule, per STEP (the active task's current step; the whole turn when no
 * task is active):
 * - Only changes to items already on the board count: update, move, restyle,
 *   delete. New items apply without asking (undo exists), and so do later
 *   changes to items Em made earlier in the same turn — the person never saw
 *   them, so there is nothing to consent to and no one watching the card.
 * - A locked item that the board will leave alone does not count either.
 * - Deleting a frame or group counts what goes with it, by the board's own rule
 *   (withItemsInside), so the card's number is the number in the receipt.
 * - Redoing a page in place is a change to the page and to each part A6 drew,
 *   not a delete. An item of the person's that was in it, and is not on the
 *   board when the list is done, counts as deleted.
 * - One call counts an item once, however many of its steps change it, and as a
 *   delete if any step deletes it. A new item that takes over the id of one on
 *   the board changes that item.
 * - Taking a mind map branch away (confirm_delete) counts every node that goes,
 *   hidden ones too, but not the lines between them. That Em sent it is no proof
 *   that the person said yes, so it asks like any other delete.
 * - Changes add up across tool calls in the step, so ten single-shape
 *   update_shape calls count the same as one program that moves ten notes.
 * - The call that would take the step to 8+ changes, or to 3+ deletes, pauses
 *   on the "Apply?" card. Apply covers the rest of that step; Cancel skips
 *   only that call. A new step starts a fresh count.
 *
 * Where the rule is checked: on the batch. Every tool that writes through
 * clientBridge.applyCanvasBatch (change_board, canvas_bash_apply, a canvas
 * program, update_shape's changes list, and any tool a skill brings) is
 * counted from the operations it actually sends, so a new write tool needs
 * no entry here. Only the classic tools that write one shape at a time
 * through other bridge calls are still read by name (summarizeToolCall).
 */

export const BULK_TOTAL_THRESHOLD = 8
export const BULK_DELETE_THRESHOLD = 3
export const APPROVAL_TIMEOUT_MS = 10 * 60 * 1000
const LABEL_LIMIT = 4

function plainLabel(value) {
  return String(value || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48)
}

function shapeLabel(shape) {
  if (!shape) return ''
  const props = shape.props || {}
  return plainLabel(props.title || props.label || props.content || props.text || props.htmlContent
    || shape.title || shape.label || shape.content || shape.text || '')
}

function createLabel(params = {}) {
  const config = params.config || {}
  return plainLabel(config.text || config.content || config.title || config.label || config.name || '')
}

function emptyCounts() {
  return { create: 0, update: 0, move: 0, delete: 0 }
}

function updateTargetId(params) {
  return params.id || params.config?.id
}

function toolCallLanded(result) {
  return !result?.error && !result?.declined && result?.success !== false && result?.confirmed !== false
}

function batchLanded(result) {
  return result?.confirmed !== false && result?.success !== false && !result?.error && !(result?.errors?.length)
}

/** The targets of a step that the board will change: it leaves the locked ones alone, but a group takes its own along. */
function changedTargets(shapes, { operation, targets }) {
  const named = Array.isArray(targets) ? targets : []
  if (!lockStops(operation)) return named
  const { locked } = splitLocked(shapes, named, { moves: MANIPULATIONS[operation]?.moves })
  return named.filter((id) => !locked.includes(id))
}

/** The id a create step names, where the board engine reads it. */
const createdId = (op) => (op.params?.config || op.params)?.id

/** What a create does: a new item, or a change to the one whose id it takes. The board refuses it when a lock holds that one. */
function createEffect({ shapes }, params) {
  const { id } = params.config || params
  if (!shapes[id]) return { kind: 'create', ids: [] }
  return { kind: 'update', ids: lockedIdRefusal(shapes, id) ? [] : [id] }
}

function updateEffect({ shapes }, params) {
  const id = updateTargetId(params)
  return { kind: 'update', ids: heldByLock(shapes, id) && lockStops('update') ? [] : [id] }
}

/**
 * What goes when these targets are deleted. A deleted group takes all it holds,
 * also an item with another page or none, which withItemsInside leaves out.
 */
function takenByDelete(board, targets) {
  const ids = withItemsInside(board, targets)
  const groups = ids.filter((id) => isGroup(board.shapes[id]))
  if (!groups.length) return ids
  const shapes = lockedSetFree(board.shapes, ids)
  const index = buildChildIndex(shapes)
  return [...new Set([...ids, ...groups.flatMap((id) => getContainerDescendants(shapes, id, index).map((shape) => shape.id))])]
}

/** The compiler clears a page this way before it draws it again (compile.js). */
const clearsForRedraw = (params) => String(params.params?.reason || '').startsWith('replace-')

function manipulateEffect(board, params) {
  const targets = changedTargets(board.shapes, params)
  if (params.operation !== 'delete') return { kind: params.operation === 'move' ? 'move' : 'update', ids: targets }
  return { kind: clearsForRedraw(params) ? 'redraw' : 'delete', ids: takenByDelete(board, targets) }
}

/** A branch taken away, by the board's own rule: its nodes, without a locked one and what hangs under it. */
function mindmapEffect({ shapes }, { action, nodeId }) {
  return { kind: 'delete', ids: action === 'confirm_delete' ? idsToDelete(shapes, nodeId).ids : [] }
}

/** What a step does to items on the board: the kind of change, and the ids. */
const EFFECTS = { create: createEffect, update: updateEffect, manipulate: manipulateEffect, mindmap: mindmapEffect }

/** The state the board engine reads, from the turn's copy of the board. */
function boardOf(storeState) {
  return { shapes: storeState?.shapes || {}, currentPageId: storeState?.currentPageId, selectedIds: new Set(), activeGroupId: null }
}

/** A part A6 drew for a page or tray. An item a tray took in (`adopted`) was there before it. */
const isLayoutPart = (shape) => String(shape?.meta?.source || '').startsWith('layout:') && !shape.meta.adopted

/** One item's kind in a step: clearing a page for its redraw only changes the parts A6 drew, and ids that are not on the board. */
function kindInStep(kind, shape) {
  return kind === 'redraw' && (!shape || isLayoutPart(shape)) ? 'update' : kind
}

/** The kinds that settle what happened to an item, whatever another step does to it. */
const WEIGHT = { redraw: 1, delete: 2 }
const outweighs = (kind, other) => (WEIGHT[kind] || 0) > (WEIGHT[other] || 0)

/**
 * The steps to try out: every step but the last, so each step is read on the
 * board the steps before it really leave. The board after the last step is read
 * only to see what a redraw left, so the last step is tried when the list clears a page.
 */
function stepsToTry(steps) {
  const redraws = steps.some((op) => op.actionType === 'manipulate' && op.params?.operation === 'delete' && clearsForRedraw(op.params))
  return new Set(redraws ? steps : steps.slice(0, -1))
}

/** Read each step on the board the steps before it leave. Returns the kind and name per item changed, the new items, and the board after. */
function readSteps(operations, storeState, isOwn) {
  const changed = new Map()
  const created = []
  const steps = operations.filter(Boolean)
  let board = boardOf(storeState)
  const atStart = board.shapes
  // Made by an earlier step of this list, also with an id the board gave it: nobody's loss.
  const madeInList = (id) => !atStart[id] && Boolean(board.shapes[id])
  const toTry = stepsToTry(steps)
  for (const op of steps) {
    const params = op.params || {}
    const { kind, ids } = EFFECTS[op.actionType]?.(board, params) || { ids: [] }
    if (kind === 'create') created.push(createLabel(params))
    for (const id of ids.filter((each) => !isOwn(each) && !madeInList(each))) {
      const shape = board.shapes[id]
      // What the person saw decides whose it is, not a mark an earlier step of this list put on it.
      const now = kindInStep(kind, atStart[id] || shape)
      const before = changed.get(id)
      if (!before) changed.set(id, { kind: now, label: shapeLabel(shape) || (op.actionType === 'update' ? createLabel(params) : '') })
      else if (outweighs(now, before.kind)) before.kind = now
    }
    if (toTry.has(op)) board = applyBoardBatch(board, { operations: [op] }).board
  }
  return { changed, created, board }
}

/**
 * Counts by kind and a few labels for one compiled canvas program.
 * `isOwn(id)` marks shapes Em made this turn; changes to them are not counted.
 * Each step is read on the board as the steps before it leave it: a note moved
 * into a frame goes when a later step deletes the frame, and one moved out stays.
 * The steps are tried out on a copy, and nothing of that is kept.
 */
export function summarizeOperations(operations = [], storeState = {}, { isOwn = () => false } = {}) {
  const { changed, created, board } = withTrialGroupMemory(() => readSteps(operations, storeState, isOwn))
  const counts = { ...emptyCounts(), create: created.length }
  // What a redraw takes from the person is named first: it is what they would not expect.
  const lost = []
  const rest = []
  for (const [id, { kind, label }] of changed) {
    const gone = kind === 'redraw' && !board.shapes[id]
    const settled = kind === 'redraw' ? 'update' : kind
    counts[gone ? 'delete' : settled] += 1
    ;(gone ? lost : rest).push(label)
  }
  // The card asks about the person's items, so they are named first; Em's new ones come after.
  const named = (labels) => [...new Set(labels.filter(Boolean))]
  return withLabels({ counts, total: changeCount(counts) }, named([...lost, ...rest]), named(created))
}

/** The card's names: the person's items first, then Em's new ones, a few in all. */
function withLabels(summary, existing, fresh) {
  const labels = [...new Set([...existing, ...fresh])].slice(0, LABEL_LIMIT)
  return { ...summary, labels, existingLabels: existing, newLabels: fresh }
}

/** Changes to existing items. Creations are not counted. */
export function changeCount(counts = {}) {
  return (counts.update || 0) + (counts.move || 0) + (counts.delete || 0)
}

/**
 * `rule` is the Em profile's (src/runtime/em-profiles.js). 'bulk': the rule at
 * the top of this file. 'deletes': undo covers creates, edits and moves at any
 * size, so ask only before removing several of the person's items.
 * 'none': the person told Em not to ask on this board (board-ask-setting.js).
 */
export function needsApproval(summary, rule = 'bulk') {
  if (!summary || rule === 'none') return false
  if (rule === 'deletes') return (summary.counts.delete || 0) >= BULK_DELETE_THRESHOLD
  return changeCount(summary.counts) >= BULK_TOTAL_THRESHOLD || (summary.counts.delete || 0) >= BULK_DELETE_THRESHOLD
}

function addSummaries(a, b) {
  const counts = emptyCounts()
  for (const kind of Object.keys(counts)) counts[kind] = (a?.counts?.[kind] || 0) + (b?.counts?.[kind] || 0)
  // Items Em added in earlier calls of the step have landed already: the card counts and names
  // only this call's new ones, so it never says it "adds" something that is already there.
  counts.create = b?.counts?.create || 0
  const existing = [...new Set([...(a?.existingLabels || []), ...(b?.existingLabels || [])])]
  return { ...withLabels({ counts, total: changeCount(counts) }, existing, b?.newLabels || []), goal: b?.goal || a?.goal || null }
}

/**
 * What one tool call would change, for the classic tools that do not write
 * through a batch; null for every other call (a batch is counted on its own).
 */
export function summarizeToolCall(toolCall, { getStoreState, isOwn } = {}) {
  const storeState = getStoreState?.() || { shapes: {} }
  const own = { isOwn }
  const args = toolCall?.arguments || {}
  if (toolCall?.name === 'update_shape') {
    // A "changes" list goes to the board as one batch, and is counted there.
    if (args.changes !== undefined) return null
    if (args.operation === 'undo') return null
    const targets = Array.isArray(args.targets) ? args.targets.map(String) : []
    if (targets.length) {
      const operation = args.operation === 'delete' ? 'delete' : 'move'
      return summarizeOperations([{ actionType: 'manipulate', params: { operation, targets } }], storeState, own)
    }
    if (!args.id) return null
    return summarizeOperations([{ actionType: 'update', params: { id: String(args.id) } }], storeState, own)
  }
  if (toolCall?.name === 'edit_shape_content') {
    if (!args.shapeId) return null
    return summarizeOperations([{ actionType: 'update', params: { id: String(args.shapeId) } }], storeState, own)
  }
  if (toolCall?.name === 'delete_shapes') {
    const raw = toolCall.arguments?.ids ?? toolCall.arguments?.id ?? toolCall.arguments?.shapeId
    const ids = (Array.isArray(raw) ? raw : raw ? [raw] : []).map(String)
    if (!ids.length) return null
    return summarizeOperations([{ actionType: 'manipulate', params: { operation: 'delete', targets: ids } }], storeState, own)
  }
  return null
}

/** In-process approvals; one Node process owns the stream and the answer. */
const pending = new Map()

export function resolveApproval(approvalId, approved) {
  const entry = pending.get(approvalId)
  if (!entry) return false
  entry(approved ? 'approved' : 'declined')
  return true
}

/**
 * Ask the person. Resolves 'approved' | 'declined' | 'stopped' | 'timeout'.
 */
export function requestApproval({ sseWriter, summary, signal, timeoutMs = APPROVAL_TIMEOUT_MS }) {
  const approvalId = `approve_${randomUUID()}`
  return new Promise((resolve) => {
    let timer = null
    const finish = (outcome) => {
      if (!pending.has(approvalId)) return
      pending.delete(approvalId)
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      sseWriter?.write({ type: 'approval_settled', approvalId, outcome })
      resolve(outcome)
    }
    const onAbort = () => finish('stopped')
    pending.set(approvalId, finish)
    if (signal?.aborted) {
      finish('stopped')
      return
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
    timer = setTimeout(() => finish('timeout'), timeoutMs)
    timer.unref?.()
    sseWriter?.write({
      type: 'approval_request',
      approvalId,
      total: summary.total,
      counts: summary.counts,
      labels: summary.labels,
      goal: summary.goal || null,
      alreadyApplied: summary.alreadyApplied || 0,
    })
  })
}

export function declinedResult(summary, outcome) {
  const reason = outcome === 'timeout'
    ? 'The user did not answer the approval card.'
    : outcome === 'stopped'
      ? 'The user stopped the turn before this call ran.'
      : 'The user chose not to apply these changes.'
  const n = summary.total + (summary.counts?.create || 0)
  return {
    confirmed: false,
    declined: true,
    outcome,
    applied: 0,
    requested: n,
    summary: `${reason} This call's ${n} planned change${n === 1 ? '' : 's'} were not applied.`,
  }
}

/**
 * What one batch would change. Ids the batch itself creates are Em's own,
 * so laying out or styling new items in the same batch does not count. A
 * create that reuses an id already on the board replaces that item, so it
 * does not make the id Em's own.
 */
export function summarizeBatch(batch, storeState = {}, { isOwn = () => false } = {}) {
  const operations = Array.isArray(batch?.operations) ? batch.operations : []
  const onBoard = storeState?.shapes || {}
  const madeHere = new Set(operations
    .filter((op) => op?.actionType === 'create' && createdId(op) != null)
    .map((op) => String(createdId(op)))
    .filter((id) => !onBoard[id]))
  const summary = summarizeOperations(operations, storeState, { isOwn: (id) => madeHere.has(String(id)) || isOwn(id) })
  return { ...summary, goal: plainLabel(batch?.goal) || null }
}

/** A batch answer for a batch the person did not let through: nothing was sent to the board. */
export function declinedBatch(summary, outcome) {
  const declined = declinedResult(summary, outcome)
  return {
    ...declined,
    success: false,
    error: declined.summary,
    errors: [declined.summary],
    operationResults: [],
    createdIds: [],
    updatedIds: [],
    manipulatedIds: [],
    deletedIds: [],
  }
}

/**
 * Wrap a tool executor with the per-step rule above. `getStepKey` names the
 * current step (e.g. "taskId:2", or "turn" with no task); a new key resets
 * the count and any earlier Apply.
 *
 * The wrapper's `guardBridge(clientBridge)` gives the bridge tools write
 * through: its applyCanvasBatch checks the same step count first. A call
 * whose batch the person declined answers as declined, whatever tool it was.
 */
export function withBulkApproval(execute, { toolCtx, sseWriter, signal, getStepKey = () => 'turn', rule = 'bulk', onAsk = () => {} }) {
  const step = { key: null, done: null, approved: false }
  // Wrap once per turn, before any tool runs: this is the board the person saw.
  const onBoardAtStart = new Set(Object.keys(toolCtx?.getStoreState?.()?.shapes || {}))
  // Em's own: added to the turn's store by a confirmed create since the start.
  // An id in neither place still counts, so a stale or missing scene asks.
  const isOwn = (id) => !onBoardAtStart.has(String(id))
    && Boolean(toolCtx?.getStoreState?.()?.shapes?.[String(id)])
  // Per-call decline tracking so concurrent calls never overwrite each other.
  const callContext = new AsyncLocalStorage()

  /** Ask if this change takes the step past the rule. Returns null to go ahead, or the outcome. */
  async function gate(summary) {
    const key = String(await Promise.resolve(getStepKey()).catch(() => 'turn'))
    if (step.key !== key) Object.assign(step, { key, done: null, approved: false })
    const projected = addSummaries(step.done, summary)
    if (!step.approved && needsApproval(projected, rule)) {
      onAsk()
      const outcome = await requestApproval({
        sseWriter,
        summary: { ...projected, alreadyApplied: changeCount(step.done?.counts) },
        signal,
      })
      if (outcome !== 'approved') return { outcome, projected }
      step.approved = true
    }
    return { outcome: null, projected }
  }

  // `run` lets a caller gate work that is not one of the core tools.
  const wrapped = async (toolCall, run = execute) => {
    let summary = null
    try {
      summary = summarizeToolCall(toolCall, { ...toolCtx, isOwn })
    } catch {
      summary = null
    }
    if (summary) {
      const { outcome, projected } = await gate(summary)
      if (outcome) return declinedResult(summary, outcome)
      const result = await run(toolCall)
      if (toolCallLanded(result)) step.done = projected
      return result
    }
    return callContext.run({ declined: null }, async () => {
      const result = await run(toolCall)
      const ctx = callContext.getStore()
      if (ctx?.declined) return declinedResult(ctx.declined.summary, ctx.declined.outcome)
      return result
    })
  }

  wrapped.guardBridge = (clientBridge) => {
    if (!clientBridge?.applyCanvasBatch) return clientBridge
    const guarded = Object.create(clientBridge)
    guarded.applyCanvasBatch = async (batch) => {
      let summary = null
      try {
        summary = summarizeBatch(batch, toolCtx?.getStoreState?.() || { shapes: {} }, { isOwn })
      } catch {
        summary = null
      }
      if (!summary) return clientBridge.applyCanvasBatch(batch)
      const { outcome, projected } = await gate(summary)
      if (outcome) {
        const ctx = callContext.getStore()
        if (ctx) ctx.declined = { summary, outcome }
        return declinedBatch(summary, outcome)
      }
      const result = await clientBridge.applyCanvasBatch(batch)
      if (batchLanded(result)) step.done = projected
      return result
    }
    return guarded
  }

  return wrapped
}
