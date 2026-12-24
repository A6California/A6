import { isNotesBoardId, readBoardNotes } from '../vault/board-notes.js'

/**
 * Older board notes (src/vault/board-notes.js), read once into a board's journal.
 *
 *   GET /api/notes?board=<boardId> → { board, content }
 */

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

export async function handleNotesApi(req, res, vaultRoot) {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (url.pathname !== '/api/notes' || req.method !== 'GET') return false
  const board = String(url.searchParams.get('board') || '')
  if (!isNotesBoardId(board)) {
    send(res, 400, { error: 'unknown board' })
    return true
  }
  send(res, 200, await readBoardNotes(vaultRoot, board))
  return true
}
