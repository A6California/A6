import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteJson } from '../lib/atomic-write.js'
import { vaultPaths } from '../lib/paths.js'
import { normalizePin, upsertPin } from '../../shared/commentPins.js'

/**
 * Comment pins live in the vault, one file per board:
 *
 *   comments/<boardId>.json   { version: 1, board, pins: [...] }
 *
 * A sibling of the board, never inside the canvas file, so a pin write never
 * moves the board's `rev` / `contentRev` and never trips the "changed in
 * another window" check. Writes merge one pin at a time (newer `updatedAt`
 * wins), so two windows adding pins do not drop each other's. The SQLite
 * index does not hold pins, so `a6 doctor --rebuild` has nothing to lose.
 */

export const COMMENTS_VERSION = 1
const BOARD_ID_RE = /^(home|daily-\d{4}-\d{2}-\d{2}|project-[A-Za-z0-9._-]{1,120}|canvas-bench[A-Za-z0-9._-]{0,60})$/

export function isCommentBoardId(boardId) {
  return typeof boardId === 'string' && BOARD_ID_RE.test(boardId) && !boardId.includes('..')
}

export function commentsFile(vaultRoot, boardId) {
  if (!isCommentBoardId(boardId)) throw new Error(`Unknown board id ${boardId}`)
  return join(vaultPaths(vaultRoot).comments, `${boardId}.json`)
}

async function readRaw(file) {
  for (const candidate of [file, `${file}.bak`]) {
    if (!existsSync(candidate)) continue
    try {
      return JSON.parse(await readFile(candidate, 'utf8'))
    } catch { /* try the backup */ }
  }
  return null
}

/** The board's pins, oldest first. A missing or unreadable file is no pins. */
export async function readBoardPins(vaultRoot, boardId) {
  const raw = await readRaw(commentsFile(vaultRoot, boardId))
  const list = Array.isArray(raw?.pins) ? raw.pins : []
  return list.map(normalizePin).filter(Boolean)
}

const locks = new Map()

function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve()
  const next = prev.then(fn, fn)
  locks.set(key, next.catch(() => {}))
  return next
}

/** Add or update one pin; returns the board's pins after the write. */
export async function savePin(vaultRoot, boardId, pin) {
  const file = commentsFile(vaultRoot, boardId)
  if (!normalizePin(pin)) throw new Error('Not a pin')
  return withLock(file, async () => {
    const pins = upsertPin(await readBoardPins(vaultRoot, boardId), pin)
    await atomicWriteJson(file, { version: COMMENTS_VERSION, board: boardId, pins })
    return pins
  })
}
