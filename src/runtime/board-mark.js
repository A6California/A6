import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { appDataPaths } from '../lib/paths.js'
import { atomicWriteJson } from '../lib/atomic-write.js'
import { BOARD_INDEX_MAX_SHAPES, placeFields } from '../../shared/boardIndex.js'
import { EDIT_LEDGER_MAX_ENTRIES } from '../../server/agent-v2/memory/editsLanded.js'
import { LAST_MOVES_MAX } from './last-moves.js'

/**
 * The board as it stood when Em's last turn ended, per surface. The client
 * marks it once the reply stream closes, so Em's own edits are in the mark and
 * never come back next turn as "the user added…". App-data, not the vault: it
 * is a rebuildable comparison point, not user content.
 */

function markFile(vaultRoot, surfaceId, ctx = {}, suffix = '') {
  const safe = String(surfaceId || 'home').replace(/[^a-zA-Z0-9._:-]/g, '_').slice(0, 120)
  return join(appDataPaths(vaultRoot, ctx.env, ctx.platform).boardMarks, `${safe}${suffix}.json`)
}

function text(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

/** Keep only the index fields, bounded, whatever the client sent. */
export function sanitizeBoardIndex(index) {
  if (!index || typeof index !== 'object' || !index.shapes || typeof index.shapes !== 'object') return null
  const shapes = {}
  for (const [id, record] of Object.entries(index.shapes).slice(0, BOARD_INDEX_MAX_SHAPES)) {
    if (!id || !record || typeof record !== 'object') continue
    shapes[id.slice(0, 200)] = {
      type: text(record.type, 40) || 'shape',
      x: Math.round(Number(record.x) || 0),
      y: Math.round(Number(record.y) || 0),
      label: text(record.label, 400),
      words: Math.max(0, Math.round(Number(record.words) || 0)),
      contentHash: text(record.contentHash, 40),
      ...placeFields(record),
    }
  }
  const selectedIds = (Array.isArray(index.selectedIds) ? index.selectedIds : [])
    .filter((id) => typeof id === 'string' && shapes[id])
    .slice(0, 200)
  return { shapes, selectedIds }
}

export async function writeBoardMark(vaultRoot, surfaceId, index, ctx = {}) {
  const clean = sanitizeBoardIndex(index)
  if (!clean) return false
  await atomicWriteJson(markFile(vaultRoot, surfaceId, ctx), { v: 1, at: new Date().toISOString(), ...clean }, { keepBak: false })
  return true
}

export async function readBoardMark(vaultRoot, surfaceId, ctx = {}) {
  try {
    const raw = JSON.parse(await readFile(markFile(vaultRoot, surfaceId, ctx), 'utf8'))
    const clean = sanitizeBoardIndex(raw)
    return clean && typeof raw.at === 'string' ? { ...clean, at: raw.at } : clean
  } catch {
    return null
  }
}

/**
 * Em's own board edits from its last turn on this surface (see
 * server/agent-v2/memory/editsLanded.js). Written by the runtime when the turn
 * ends, next to the mark; replaced every turn.
 */
export async function writeEditLedger(vaultRoot, surfaceId, ledger, ctx = {}) {
  const entries = Array.isArray(ledger?.entries) ? ledger.entries.slice(0, EDIT_LEDGER_MAX_ENTRIES) : []
  const moves = Array.isArray(ledger?.moves) ? ledger.moves.slice(0, LAST_MOVES_MAX) : []
  await atomicWriteJson(markFile(vaultRoot, surfaceId, ctx, '.edits'), { v: 1, at: ledger?.at || new Date().toISOString(), entries, moves }, { keepBak: false })
}

export async function readEditLedger(vaultRoot, surfaceId, ctx = {}) {
  try {
    const raw = JSON.parse(await readFile(markFile(vaultRoot, surfaceId, ctx, '.edits'), 'utf8'))
    if (!Array.isArray(raw?.entries)) return null
    const moves = Array.isArray(raw.moves) ? raw.moves.slice(0, LAST_MOVES_MAX) : []
    return { at: String(raw.at || ''), entries: raw.entries.slice(0, EDIT_LEDGER_MAX_ENTRIES), moves }
  } catch {
    return null
  }
}

/**
 * Fold shapes Em's background work just placed into the existing mark, so the
 * next turn's "since your last reply" note does not credit them to the user.
 * Everything else in the mark stays as it was, so the user's own edits since
 * Em's last reply still show. With no mark yet there is nothing to compare
 * against, and nothing is written.
 */
export async function mergeBoardMark(vaultRoot, surfaceId, partial, ctx = {}) {
  const current = await readBoardMark(vaultRoot, surfaceId, ctx)
  const clean = sanitizeBoardIndex({ shapes: partial?.shapes || {}, selectedIds: [] })
  if (!current || !clean) return false
  const removed = new Set((Array.isArray(partial?.removedIds) ? partial.removedIds : []).map(String))
  const shapes = { ...current.shapes, ...clean.shapes }
  for (const id of removed) delete shapes[id]
  return writeBoardMark(vaultRoot, surfaceId, { shapes, selectedIds: current.selectedIds.filter((id) => shapes[id]) }, ctx)
}
