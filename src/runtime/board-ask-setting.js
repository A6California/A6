/**
 * When Em asks before changing a board, set per board (A6-611, EM_POLICY.md P6).
 *
 * Three choices, decided by Espen (15 and 25 Nov 2026):
 * - 'several' (the start for every board): ask before deleting several of
 *   your items. The profile's own rule, unchanged (bulk-approval.js).
 * - 'undo': only ask before what undo cannot fix. Every change Em makes on
 *   the open board is one undo step, so on the open board she goes ahead.
 * - 'never': never ask on this board.
 *
 * The board's choice also covers Em changing it while it is not open
 * (em-other-board.js; Espen, 22 Dec 2026): 'never' is never there too, and
 * the other two both ask every time, because no undo covers a change to a
 * file. The floor stays whatever the choice: Em still asks before anything
 * that leaves the machine. Nothing but these two Apply cards reads it.
 *
 * Lives in OS app-data next to the vault, like the camera and background
 * (store.js saveCanvasView). If the file is lost, every board goes back to
 * 'several', the safer start.
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { vaultAppData } from '../lib/paths.js'
import { atomicWriteJson } from '../lib/atomic-write.js'

export const BOARD_ASK_FILE = 'board-ask.json'
export const BOARD_ASK_CHOICES = Object.freeze(['several', 'undo', 'never'])
export const DEFAULT_BOARD_ASK = 'several'

export function boardAskPath(vaultRoot, env = process.env, platform = process.platform) {
  return join(vaultAppData(vaultRoot, env, platform), BOARD_ASK_FILE)
}

function boardKey(canvasId) {
  const key = String(canvasId || '').trim().slice(0, 200)
  if (!key) throw new Error('canvasId is required')
  return key
}

export function isBoardAskChoice(value) {
  return BOARD_ASK_CHOICES.includes(value)
}

async function readAll(file) {
  if (!existsSync(file)) return {}
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  } catch {
    return {}
  }
}

/** The board's choice; 'several' for a board nobody set, and on any read problem. */
export async function readBoardAsk(vaultRoot, canvasId, ctx = {}) {
  try {
    const all = await readAll(boardAskPath(vaultRoot, ctx.env, ctx.platform))
    const choice = all[boardKey(canvasId)]
    return isBoardAskChoice(choice) ? choice : DEFAULT_BOARD_ASK
  } catch {
    return DEFAULT_BOARD_ASK
  }
}

/** One save at a time, so two quick picks on two boards both land. */
let queue = Promise.resolve()

export function saveBoardAsk(vaultRoot, canvasId, choice, ctx = {}) {
  if (!isBoardAskChoice(choice)) return Promise.reject(new Error(`choice must be one of ${BOARD_ASK_CHOICES.join(', ')}`))
  const key = boardKey(canvasId)
  const file = boardAskPath(vaultRoot, ctx.env, ctx.platform)
  const run = queue.catch(() => {}).then(async () => {
    const { [key]: _old, ...rest } = await readAll(file)
    // Only a board that moved off the start is written down.
    const next = choice === DEFAULT_BOARD_ASK ? rest : { ...rest, [key]: choice }
    await atomicWriteJson(file, next, { keepBak: false })
    return choice
  })
  queue = run
  return run
}

/**
 * The rule bulk-approval.js runs for a turn: the profile's own rule on a
 * 'several' board, and 'none' (no Apply card) where the person said Em need
 * not ask about changes undo covers.
 */
export function approvalRuleFor(profileRule, choice) {
  return choice === 'undo' || choice === 'never' ? 'none' : profileRule
}
