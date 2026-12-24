/**
 * POST /api/muse/action-result: a board window's answer to an action it was
 * asked to run (by Em's turn or by an outside agent over MCP).
 *
 * The answer only settles a promise in the action registry, so this route
 * lives apart from Em's request code (muse.js) and never waits for it to load.
 * Loading muse.js takes about 0.7 s the first time (A6-641); before this route
 * moved, the first window answer after A6 started paid that wait.
 */
import { resolvePendingAction } from './action-registry.js'
import { MAX_LARGE_JSON_BYTES, readJsonBody } from './request.js'

export const ACTION_RESULT_PATH = '/api/muse/action-result'

export async function handleActionResult(req, res) {
  const body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
  const actionId = body.actionId || body.requestId || body.toolCallId
  const ok = await resolvePendingAction(actionId, body.result ?? body, body.error || null)
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ ok }))
  return true
}
