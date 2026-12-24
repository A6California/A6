import { randomUUID } from 'node:crypto'
import { modelAcceptsImages } from './model-capabilities.js'
import { createGlanceTurn } from '../../server/agent-v2/memory/boardGlance.js'
import { registerPendingAction, startPendingActionDeadline } from './action-registry.js'
import { readBoardMark } from './board-mark.js'
import { resolveConversationModel, resolveLocalLlmTarget } from './openaiCompatible.js'
import { GLANCE_ACTION, GLANCE_RENDER_TIMEOUT_MS } from '../../shared/boardBridgeManifest.js'

/**
 * Local glance wiring: the browser draws the picture (action `board_glance`
 * over the same SSE action_request / POST /api/muse/action-result bridge as
 * canvas tools); the turn logic is shared (server/agent-v2/memory/boardGlance.js).
 *
 * GET /api/muse/board-mark?surfaceId= gives the client the last mark, so it
 * can pre-render the "changes" glance after visual edits.
 */

export { GLANCE_ACTION, GLANCE_RENDER_TIMEOUT_MS }

/**
 * Glance is offered when Em talks through OpenRouter with a model that takes
 * images. `A6_GLANCE=0` turns it off (evals compare with and without).
 */
export async function glanceAvailable(keys = {}, env = process.env, options = {}) {
  if (String(env.A6_GLANCE || '').trim() === '0') return false
  const target = resolveLocalLlmTarget(keys, env)
  // GPT models on a ChatGPT plan take pictures; no catalogue lookup is needed.
  if (target.kind === 'chatgpt') return true
  return target.kind === 'openrouter' && await modelAcceptsImages(resolveConversationModel(keys, env), options)
}

/**
 * Ask the browser to draw a plan; resolves `{ dataUrl, mime, bytes, ms }` or `{ error }`.
 * With `timedOut: true` on the error when the browser did not answer before the deadline,
 * so the caller can tell a silent tab from one that answered with a problem.
 */
export function requestGlanceFromClient(sse, plan, { timeoutMs = GLANCE_RENDER_TIMEOUT_MS, surfaceId = null } = {}) {
  const actionId = `glance_${randomUUID()}`
  const pending = registerPendingAction(actionId, timeoutMs, { surfaceId })
  sse.write({ type: 'action_request', actionId, actionType: GLANCE_ACTION, params: { plan } })
  startPendingActionDeadline(actionId)
  return pending.then(({ result, error, timedOut }) => {
    if (error) return { error: String(error) }
    if (timedOut || !result) return { error: 'timed out', timedOut: true }
    const dataUrl = typeof result.dataUrl === 'string' && /^data:image\/(png|webp|jpeg);base64,/.test(result.dataUrl)
      ? result.dataUrl
      : null
    if (!dataUrl) return { error: result.error || 'no image' }
    return { dataUrl, mime: result.mime, bytes: result.bytes, ms: result.ms, cached: result.cached === true, ...(result.source ? { source: String(result.source) } : {}) }
  })
}

/**
 * One turn's glance: auto at turn start plus the tool. `ctx.glanceRender`
 * (tests) replaces the browser round trip.
 */
export function createLocalGlance({ sse, enabled, previous, current, viewport, focus = null, surfaceId = null, refresh = null, toolCap, ctx = {} }) {
  const render = typeof ctx.glanceRender === 'function'
    ? ctx.glanceRender
    : (plan) => requestGlanceFromClient(sse, plan, { timeoutMs: ctx.glanceTimeoutMs || GLANCE_RENDER_TIMEOUT_MS, surfaceId })
  // Unchanged ink is available through the glance tool. Reattaching it on every
  // message turns even conversational updates into another visual inspection.
  return createGlanceTurn({ enabled, render, previous, current, viewport, focus, refresh, ...(toolCap ? { toolCap } : {}) })
}

/**
 * The board index after Em's edits: the window's board, read back once its
 * layouts settle (a mind map places its nodes there), or Em's own copy when
 * the window does not answer.
 */
export function glanceBoardReader({ readBoard, readBoardSnapshot, getStoreState, buildIndex }) {
  return async () => {
    const state = getStoreState() || {}
    const seen = await Promise.resolve().then(() => readSnapshot({ readBoard, readBoardSnapshot })).catch(() => null)
    const shapes = seen?.shapes
    const index = buildIndex(shapes && typeof shapes === 'object' ? { ...state, shapes } : state)
    // The window's viewport rides along: an edit may have moved the camera, and a view glance must crop where it is now.
    return seen?.viewport ? { ...index, viewport: seen.viewport } : index
  }
}

async function readSnapshot({ readBoard, readBoardSnapshot }) {
  if (typeof readBoardSnapshot === 'function') return readBoardSnapshot({ settle: true })
  return { shapes: await readBoard({ settle: true }) }
}

export async function handleGlanceApi(req, res, vaultRoot, ctx) {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (req.method !== 'GET' || url.pathname !== '/api/muse/board-mark') return false
  const surfaceId = String(url.searchParams.get('surfaceId') || '').trim()
  const mark = surfaceId ? await readBoardMark(vaultRoot, surfaceId, ctx).catch(() => null) : null
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ index: mark?.shapes ? { shapes: mark.shapes, selectedIds: mark.selectedIds || [] } : null }))
  return true
}
