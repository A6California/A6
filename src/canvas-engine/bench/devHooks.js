/**
 * Playwright hooks for /canvas-bench. Slimmer than hosted canvasBenchDevHooks:
 * no stream service, no live Em roundtrip.
 */
import { MINDMAP_STEP_ACTIONS } from '../core/boardSteps.js'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter.js'
import { executeEmCanvasAction } from '../../services/museCanvasActionExecutor.js'

const idempotentCache = new Map()

/** Run one action as Em. A mind map action goes as she sends it, a one-step list, and gives that step's own answer. */
async function executeAsEm(adapter, actionType, params) {
  if (!MINDMAP_STEP_ACTIONS.includes(actionType)) return executeEmCanvasAction(adapter, actionType, params)
  const operations = [{ id: 'mindmap', actionType: 'mindmap', params: { ...params, action: actionType } }]
  const { operationResults: [line] } = await executeEmCanvasAction(adapter, 'batch', { goal: `Em: ${actionType}`, operations })
  return { action: actionType, success: line.success, ...(line.mindmap ?? { error: line.error }) }
}

function isSuccess(result) {
  if (!result || typeof result !== 'object') return false
  if (result.success === false) return false
  if (result.error) return false
  return true
}

export function isCanvasBenchTestMode(search = typeof window !== 'undefined' ? window.location.search : '') {
  const q = new URLSearchParams(search)
  return q.get('test') === '1' || q.get('test') === 'true' || q.get('playwright') === '1'
}

export function installCanvasBenchDevHooks() {
  const adapter = createCanvasAdapter(null)

  window.__executeEmAction = (actionType, params) => executeAsEm(adapter, actionType, params)

  window.__executeEmActionIdempotent = async (actionId, actionType, params) => {
    const prior = idempotentCache.get(actionId)
    if (prior) {
      return {
        ...(prior.result || {}),
        success: prior.success,
        idempotentReplay: true,
      }
    }
    const result = await executeAsEm(adapter, actionType, params)
    const success = isSuccess(result)
    idempotentCache.set(actionId, { result, success })
    return { ...result, success, idempotentReplay: false }
  }

  // Local bench has no Em stream service — same executor, same undo history.
  window.__executeEmStreamAction = window.__executeEmAction

  return () => {
    delete window.__executeEmAction
    delete window.__executeEmActionIdempotent
    delete window.__executeEmStreamAction
    idempotentCache.clear()
  }
}
