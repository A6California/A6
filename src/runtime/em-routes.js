import { createSurfaceStore } from '../../server/agent-v2/index.js'
import { handleMemoryApi } from './memory-http.js'
import { handleTaskApi } from './muse-task.js'
import { handleBoardLiveApi } from './board-live.js'
import { handleGlanceApi } from './glance.js'
import { handleReactionApi } from './muse-reactions.js'
import { resolveApproval } from './bulk-approval.js'
import { mergeBoardMark, writeBoardMark } from './board-mark.js'
import { createVaultKv } from './vault-kv.js'
import { MAX_LARGE_JSON_BYTES, readJsonBody } from './request.js'

export function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function handleApproveRoute(req, res) {
  const body = await readJsonBody(req)
  const ok = resolveApproval(String(body.approvalId || ''), body.approved === true)
  sendJson(res, ok ? 200 : 404, { ok })
  return true
}

async function handleBoardMarkRoute(req, res, vaultRoot, ctx) {
  const body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
  const surfaceId = String(body.surfaceId || '').trim()
  if (!surfaceId) {
    sendJson(res, 400, { error: 'surfaceId required' })
    return true
  }
  // `merge`: only the shapes a background result just placed (see mergeBoardMark).
  const ok = body.merge === true
    ? await mergeBoardMark(vaultRoot, surfaceId, body.index, ctx).then(() => true).catch(() => false)
    : await writeBoardMark(vaultRoot, surfaceId, body.index, ctx).catch(() => false)
  sendJson(res, ok ? 200 : 400, { ok })
  return true
}

async function handleSurfaceConversationRoute(res, url, vaultRoot, ctx) {
  const surfaceId = String(url.searchParams.get('surfaceId') || '').trim()
  if (!surfaceId) {
    sendJson(res, 400, { error: 'surfaceId required' })
    return true
  }
  const userId = String(url.searchParams.get('userId') || 'local').trim() || 'local'
  const kv = createVaultKv(vaultRoot, ctx)
  const store = createSurfaceStore(kv)
  const messages = await store.getConversation(userId, surfaceId)
  sendJson(res, 200, {
    surfaceId,
    messages: Array.isArray(messages) ? messages : [],
    count: Array.isArray(messages) ? messages.length : 0,
  })
  return true
}

/** Auxiliary Em HTTP routes handled before `/api/muse/v2`. */
export async function handleEmAuxRoutes(req, res, url, vaultRoot, ctx) {
  if (await handleMemoryApi(req, res, vaultRoot, ctx)) return true
  if (await handleTaskApi(req, res, vaultRoot, ctx)) return true
  if (await handleBoardLiveApi(req, res)) return true
  if (await handleGlanceApi(req, res, vaultRoot, ctx)) return true
  if (await handleReactionApi(req, res, vaultRoot, ctx)) return true

  const path = url.pathname
  if (req.method === 'POST' && path === '/api/muse/approve') {
    return handleApproveRoute(req, res)
  }
  if (req.method === 'POST' && path === '/api/muse/board-mark') {
    return handleBoardMarkRoute(req, res, vaultRoot, ctx)
  }
  if (req.method === 'GET' && path === '/api/muse/surface-conversation') {
    return handleSurfaceConversationRoute(res, url, vaultRoot, ctx)
  }
  return false
}
