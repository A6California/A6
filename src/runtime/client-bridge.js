/**
 * Em v2 client bridge — same SSE action_request protocol as hosted A6.
 * Canvas tools execute in the browser; this process waits for /api/muse/action-result.
 */

import { VISUAL_CAPTURE_TIMEOUT_MS } from '../../shared/visualCaptureBudget.js'
import { BOARD_STATE_ACTION, BRIDGE_ACTION_NAMES } from '../../shared/boardBridgeManifest.js'
import { buildStoreState } from './store-state.js'
import { applyBoardChangesToState, noteNamedByEm } from './client-bridge-items.js'
import { buildFailedBatchResult, createBridgeDispatcher } from './client-bridge-dispatch.js'

function extractBatchIds(result) {
  return {
    createdIds: Array.isArray(result?.createdIds) ? result.createdIds : [],
    updatedIds: Array.isArray(result?.updatedIds) ? result.updatedIds : [],
    manipulatedIds: Array.isArray(result?.manipulatedIds) ? result.manipulatedIds : [],
    deletedIds: Array.isArray(result?.deletedIds) ? result.deletedIds : [],
  }
}

export function finalizeBatchResult(result, ids, operationCount) {
  if (result?._synthetic) return buildFailedBatchResult('Canvas batch timed out before client confirmation.')
  if (result?.error) return buildFailedBatchResult(result.error)
  const opResults = Array.isArray(result?.operationResults) ? result.operationResults : []
  const allOpsConfirmed = opResults.every((r) => r?.success !== false && r?.confirmed !== false)
  return {
    ...result,
    ...ids,
    confirmed: result?.success !== false && result?.confirmed !== false && (result?.applied ?? 0) === operationCount && allOpsConfirmed,
  }
}

export function createClientBridge(sseWriter, getStoreState, { actionTimeoutMs = 8000, batchTimeoutMs = null, surfaceId = null } = {}) {
  const dispatcher = createBridgeDispatcher(sseWriter, { actionTimeoutMs, batchTimeoutMs, surfaceId })
  const { sendAction, sendActionAndAwait, send, resolveTimeoutMs } = dispatcher

  /** The board the window holds ({ shapes, viewport }), or null when it did not answer with one. */
  async function readBoardSnapshot({ settle = false } = {}) {
    const result = await sendActionAndAwait(BOARD_STATE_ACTION, settle ? { settle: true } : {}, null)
    if (!result || result._synthetic || result.error || !Array.isArray(result.shapes)) return null
    const shapes = buildStoreState(result).shapes || null
    return shapes ? { shapes, viewport: result.viewport || null } : null
  }

  /** Ask the browser to measure exact rendered DOM boxes for phrases inside a text/note/document shape. */
  async function measureTextAnchors(shapeId, queries = []) {
    const result = await sendActionAndAwait(BRIDGE_ACTION_NAMES.MEASURE_TEXT_ANCHORS, { shapeId, queries }, null)
    if (!result || result._synthetic || result.error || !Array.isArray(result.anchors)) return null
    return result
  }

  return {
    measureTextAnchors,

    /**
     * Send a list of changes. `timeoutMs` beside `operations` is how long to
     * wait for this one, when it is not the usual time for a list. It travels on
     * the list, so it comes through whatever wraps the bridge (bulk-approval.js
     * passes the list alone), and it is not sent to the window.
     */
    async applyCanvasBatch({ timeoutMs: ownTimeoutMs = null, ...batch } = {}) {
      const operations = Array.isArray(batch.operations) ? batch.operations : []
      const fallbackId = batch.id || `em-tx-${Date.now()}`
      console.log('[Bridge:applyCanvasBatch]', operations.length, 'operations')
      // A list gets longer than one action: 10 s, plus half a second a step, up to 45 s. Tests may set their own.
      const timeoutMs = resolveTimeoutMs(BRIDGE_ACTION_NAMES.BATCH, { operationCount: operations.length, overrideMs: ownTimeoutMs })
      const answer = await sendActionAndAwait(BRIDGE_ACTION_NAMES.BATCH, { batch, withItems: true }, fallbackId, timeoutMs)
      // The items are for Em's copy of the board only: no caller sees them. An
      // answer without them (a timeout, an error) leaves her copy as it was.
      const { boardChanges, ...result } = answer
      const ids = extractBatchIds(result)
      const state = getStoreState?.()
      if (boardChanges && state?.shapes) {
        applyBoardChangesToState(state, boardChanges)
        noteNamedByEm(state, [...ids.createdIds, ...ids.updatedIds, ...ids.manipulatedIds])
      }
      return finalizeBatchResult(result, ids, operations.length)
    },

    async selectShapes(ids) {
      sendAction(BRIDGE_ACTION_NAMES.MANIPULATE, { operation: 'select', targets: ids })
    },

    async clearSelection() {
      sendAction(BRIDGE_ACTION_NAMES.MANIPULATE, { operation: 'clear_selection', targets: [] })
    },

    async navigate(operation, opts = {}) {
      sendAction(BRIDGE_ACTION_NAMES.NAVIGATE, { operation, ...opts })
    },

    /**
     * Move the view and wait for the board's answer, so a camera move that
     * failed says why. A board that does not answer in time is not a failure:
     * the move was sent (`_synthetic: true`).
     */
    async navigateAndConfirm(operation, opts = {}, timeoutMs = 1500) {
      return sendActionAndAwait(BRIDGE_ACTION_NAMES.NAVIGATE, { operation, ...opts }, null, timeoutMs)
    },

    /** User-authored skill — the app POSTs it to /api/skills (vault skills/). */
    async saveCustomSkill(params) {
      const fallback = `skill:${Date.now()}`
      const result = await sendActionAndAwait(BRIDGE_ACTION_NAMES.SAVE_CUSTOM_SKILL, params, fallback)
      if (result?._synthetic) {
        return {
          error:
            'Timed out waiting for the app to save the skill. Open Skills in settings to confirm, or try again.',
        }
      }
      if (result?.success === false) {
        return { error: result.error || 'Skill save failed' }
      }
      if (result?.success === true && result?.name) {
        return { name: result.name, ...(result.relpath ? { relpath: result.relpath } : {}) }
      }
      return { error: 'Unexpected response when saving the skill' }
    },

    async sampleColors(params) {
      const result = await sendActionAndAwait(BRIDGE_ACTION_NAMES.SAMPLE_COLORS, params, null)
      if (!result || result._synthetic || result.error) return null
      return result
    },

    /**
     * The board as the window holds it (shape map), or null when it did not
     * answer with one. `settle`: the window lets its layout controller run
     * first (museLocalClient.js). Em's edit answers use it (A6-586).
     */
    async readBoard({ settle = false } = {}) {
      return (await readBoardSnapshot({ settle }))?.shapes || null
    },

    /** Like readBoard, plus the viewport the window shows now (an edit may have moved the camera). */
    readBoardSnapshot,

    send,

    async captureShapes(shapeIds, opts = {}) {
      const timeoutMs = Number.isFinite(opts.timeoutMs)
        ? Math.max(500, Math.min(VISUAL_CAPTURE_TIMEOUT_MS, Math.round(opts.timeoutMs)))
        : 8000
      const result = await sendActionAndAwait(BRIDGE_ACTION_NAMES.CAPTURE_SHAPES, {
        shapeIds,
        scale: opts.scale,
        minScale: opts.minScale,
        maxChars: opts.maxChars,
        reason: opts.reason,
        ...(opts.settle ? { settle: true } : {}),
      }, null, timeoutMs)
      if (result?._synthetic) {
        return {
          error: `Canvas capture timed out after ${timeoutMs} ms before client confirmation.`,
          code: 'canvas_capture_timeout',
          stage: 'transport',
          retryable: true,
        }
      }
      if (result?.error || result?.success === false) {
        return { ...result, error: result.error || 'Canvas capture failed.' }
      }
      return result
    },
  }
}
