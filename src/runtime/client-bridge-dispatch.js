/**
 * SSE action request/response transport, timeout resolution and board-away hold
 * plumbing for Em's client bridge.
 */

import { randomUUID } from 'node:crypto'
import { registerPendingAction, startPendingActionDeadline } from './action-registry.js'
import { resolveBridgeTimeoutMs } from '../../shared/boardBridgeManifest.js'

export function buildFailedBatchResult(errorMessage) {
  return {
    confirmed: false,
    applied: 0,
    confirmedCount: 0,
    createdIds: [],
    updatedIds: [],
    manipulatedIds: [],
    deletedIds: [],
    errors: [errorMessage],
    warnings: [],
    durationMs: 0,
  }
}

export function createBridgeDispatcher(
  sseWriter,
  { actionTimeoutMs = 8000, batchTimeoutMs = null, surfaceId = null } = {},
) {
  function resolveTimeoutMs(actionType, opts = {}) {
    return resolveBridgeTimeoutMs(actionType, {
      actionTimeoutMs,
      batchTimeoutMs,
      ...opts,
    })
  }

  function sendAction(actionType, params) {
    const actionId = `v2_${randomUUID()}`
    sseWriter.write({ type: 'action_request', actionId, actionType, params })
    return actionId
  }

  /**
   * Send an action and await the client's real result (with timeout fallback).
   * Used for mutations and reads where the runtime waits on browser confirmation.
   * Acknowledgement deadline starts after the SSE action_request is written.
   */
  async function sendActionAndAwait(actionType, params, fallbackId, timeoutMs = null) {
    const actionId = `v2_${randomUUID()}`
    const resolvedTimeoutMs = resolveTimeoutMs(actionType, { overrideMs: timeoutMs })
    // The board's id lets a board-away hold find this action (action-registry.js).
    const pending = registerPendingAction(actionId, resolvedTimeoutMs, { surfaceId })
    sseWriter.write({ type: 'action_request', actionId, actionType, params })
    startPendingActionDeadline(actionId)

    const { result, error, timedOut } = await pending
    if (error) {
      return { id: fallbackId, error, _synthetic: false }
    }
    if (timedOut || !result) {
      if (timedOut) console.warn(`[Bridge] Action ${actionId} timed out — using synthetic ID`)
      return { id: fallbackId, _synthetic: true }
    }
    return result
  }

  function send(event) {
    sseWriter.write(event)
  }

  return {
    sendAction,
    sendActionAndAwait,
    send,
    resolveTimeoutMs,
  }
}
