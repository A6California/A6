/**
 * One change to the board, sent as a one-step batch.
 *
 * Em's tools commit to the board through `applyCanvasBatch`. A tool that has
 * a single change of its own (a map's colours, a made picture, a research
 * page, an edit to part of a text, a mind map action) sends it here and reads the answer as it read the single call's
 * answer: the same words for a miss, and nothing else to learn.
 */

import { BOARD_TIMEOUT_REASON } from '../memory/editCheck.js'
import { specificBoardRefusal } from '../memory/boardRefusal.js'
import { lockedRefusal } from './change-board/lockedItems.js'

const TIMED_OUT = /timed out|timeout/i

/** The board took none of the list: why, or '' when it gave no reason. */
function wholeListReason(result) {
  return result.error || (Array.isArray(result.errors) ? result.errors.find(Boolean) : null) || ''
}

async function sendOneStep(ctx, step, goal, wait = {}) {
  const result = await ctx.clientBridge.applyCanvasBatch({ goal, operations: [step], ...wait })
  const line = Array.isArray(result?.operationResults) ? result.operationResults[0] || null : null
  return { result, line }
}

/** Why a step on existing items is not confirmed, in the words the single call used, or null. */
function stepProblem(result, line, label) {
  if (!result) return `${label} did not return a client result.`
  if (!line) {
    const reason = wholeListReason(result)
    if (reason) return TIMED_OUT.test(String(reason)) ? `${label}: ${BOARD_TIMEOUT_REASON}.` : String(reason)
    if (result.success === false) return `${label} failed on the client.`
    return result.confirmed === false ? `${label} was not confirmed by the client.` : null
  }
  if (line.error) return line.error
  if (line.success === false) return `${label} failed on the client.`
  if (line.confirmed === false) return `${label} was not confirmed by the client.`
  return null
}

/**
 * Send one step on existing items and wait for the board's answer.
 * @param {object} ctx     the tool's context (its `clientBridge` commits the batch)
 * @param {object} step    one batch step: `{ actionType, params }`
 * @param {object} options `goal` names the undo step; `label` starts the words for a miss
 * @returns {Promise<{ line: object|null, error: string|null, result: object }>}
 */
export async function commitBoardStep(ctx, step, { goal, label = 'Canvas update' } = {}) {
  const { result, line } = await sendOneStep(ctx, step, goal)
  return { line, error: stepProblem(result, line, label), result }
}

/**
 * Write props an edit has already worked out (new text, new marks) onto one
 * item. Answers as the single update did: `error` with the board's words for
 * a miss, and `confirmed`. A locked item is left alone, and `locked` names it.
 * @param {object} ctx   the tool's context
 * @param {string} id    the item
 * @param {object} props the props to set, as the board's style step reads them
 * @returns {Promise<{ confirmed: boolean, error?: string, locked?: string[] }>}
 */
export async function writeItemProps(ctx, id, props) {
  const step = { id: 'item-props', actionType: 'manipulate', params: { operation: 'style', targets: [id], params: props } }
  const { error, line, result } = await commitBoardStep(ctx, step, { goal: 'Em style shapes', label: 'Canvas update' })
  if (line?.locked?.length) return { confirmed: false, ...lockedRefusal(line.locked, ctx.getStoreState?.()?.shapes) }
  return error ? { confirmed: false, error } : { confirmed: result?.confirmed !== false }
}

/** Why a create did not land, in the words the single create used, or ''. */
function createProblem(result, line) {
  if (!result) return BOARD_TIMEOUT_REASON
  if (!line) {
    const reason = wholeListReason(result)
    if (!reason || TIMED_OUT.test(String(reason))) return BOARD_TIMEOUT_REASON
    return specificBoardRefusal({ error: String(reason) })
  }
  const refusal = specificBoardRefusal(line)
  if (refusal) return refusal
  if (line.success === false || line.confirmed === false || !line.createdIds?.[0]) return 'the board did not apply it'
  return ''
}

/**
 * Make one new item and wait for the board's answer.
 * @param {object} ctx  the tool's context
 * @param {string} type the item's type
 * @param {object} config where it goes, how big it is and what it holds, as the board's create reads it
 * @returns {Promise<{ id?: string, type: string, error?: string }>} `id` when it landed, `error` when it did not
 */
export async function createBoardItem(ctx, type, config) {
  const { result, line } = await sendOneStep(ctx, { id: 'create-item', actionType: 'create', params: { type, config } }, 'Em create shape')
  const error = createProblem(result, line)
  return error ? { type, error } : { id: line.createdIds[0], type }
}

/** How long Em waits for a mind map action, shorter than for a list: a map action is quick, and build_map sends many. */
const MINDMAP_TIMEOUT_MS = 2500

/** What a mind map action answers when the board gave no line for its step. */
function noMindmapLine(action, result) {
  const reason = result ? wholeListReason(result) : ''
  if (reason && !TIMED_OUT.test(String(reason))) return { action, success: false, error: String(reason) }
  return { action, success: false, _synthetic: true }
}

/**
 * Send one mind map action to the board and wait for the answer.
 * @param {object} ctx    the tool's context
 * @param {string} action one of MINDMAP_STEP_ACTIONS (boardSteps.js)
 * @param {object} params what the action needs
 * @returns {Promise<object>} `{ action, success, ...the action's own answer }`, with `error` when it was refused
 *   and `_synthetic: true` when the board did not confirm it in time
 */
export async function commitMindmapStep(ctx, action, params) {
  const step = { id: 'mindmap', actionType: 'mindmap', params: { ...params, action } }
  const { result, line } = await sendOneStep(ctx, step, `Em: ${action}`, { timeoutMs: MINDMAP_TIMEOUT_MS })
  if (!line) return noMindmapLine(action, result)
  return { action, success: line.success !== false, ...(line.mindmap ?? (line.error ? { error: line.error } : {})) }
}
