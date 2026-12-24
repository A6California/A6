import { readJsonBody } from './request.js'
import { readBoardAsk, saveBoardAsk } from './board-ask-setting.js'

/** Settings → Em reads and sets when Em asks before changing one board. */
export const BOARD_ASK_PATH = '/api/muse/board-ask'

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function answer(req, url, vaultRoot, ctx) {
  if (req.method === 'GET') {
    const canvasId = url.searchParams.get('canvasId')
    return { canvasId, choice: await readBoardAsk(vaultRoot, canvasId, ctx) }
  }
  const body = await readJsonBody(req)
  return { canvasId: body.canvasId, choice: await saveBoardAsk(vaultRoot, body.canvasId, body.choice, ctx) }
}

export async function handleBoardAskApi(req, res, vaultRoot, ctx) {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (url.pathname !== BOARD_ASK_PATH || !['GET', 'POST'].includes(req.method)) return false
  try {
    sendJson(res, 200, await answer(req, url, vaultRoot, ctx))
  } catch (error) {
    sendJson(res, 400, { error: error.message })
  }
  return true
}
