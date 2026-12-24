import { isCommentBoardId, readBoardPins, savePin } from '../vault/comments.js'
import { readJsonBody } from './request.js'

/**
 * Comment pins for a board (src/vault/comments.js).
 *
 *   GET  /api/comments?board=<boardId>   → { board, pins }
 *   POST /api/comments/pin  { board, pin } → { board, pins }
 *
 * Never touches the canvas file.
 */

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

export async function handleCommentsApi(req, res, vaultRoot) {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (url.pathname === '/api/comments' && req.method === 'GET') {
    const board = String(url.searchParams.get('board') || '')
    if (!isCommentBoardId(board)) {
      send(res, 400, { error: 'unknown board' })
      return true
    }
    send(res, 200, { board, pins: await readBoardPins(vaultRoot, board) })
    return true
  }
  if (url.pathname === '/api/comments/pin' && req.method === 'POST') {
    const body = await readJsonBody(req)
    const board = String(body.board || '')
    if (!isCommentBoardId(board)) {
      send(res, 400, { error: 'unknown board' })
      return true
    }
    try {
      send(res, 200, { board, pins: await savePin(vaultRoot, board, body.pin) })
    } catch (error) {
      send(res, 400, { error: error.message })
    }
    return true
  }
  return false
}
