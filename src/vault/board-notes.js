import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { vaultPaths } from '../lib/paths.js'
import { isCommentBoardId } from './comments.js'

/**
 * Older board notes: one markdown file per board, notes/<boardId>.md.
 *
 * Notes now live on the board as its journal (src/canvas-engine/utils/writtenShapes.js).
 * The first time a board needs a journal, the app reads this file into it.
 * A6 no longer writes here; the file stays in the vault untouched.
 */

export function isNotesBoardId(boardId) {
  return isCommentBoardId(boardId)
}

export function notesFile(vaultRoot, boardId) {
  if (!isNotesBoardId(boardId)) throw new Error(`Unknown board id ${boardId}`)
  return join(vaultPaths(vaultRoot).notes, `${boardId}.md`)
}

/** The board's older notes. A missing file is empty notes. */
export async function readBoardNotes(vaultRoot, boardId) {
  const file = notesFile(vaultRoot, boardId)
  return { board: boardId, content: existsSync(file) ? await readFile(file, 'utf8') : '' }
}
