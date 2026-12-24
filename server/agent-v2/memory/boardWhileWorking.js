/**
 * "While you were working" — what the user changed on the board during Em's
 * own turn, for the next round of the loop.
 *
 * Starts from the board index the turn began with. At each round after the
 * first, the latest board index the client sent is compared with the last one
 * seen, after taking out every shape Em's own tool calls touched (ids from the
 * call arguments and the action results, plus new shapes carrying text Em
 * wrote). What is left is the user's. Same factual lines as the turn-start
 * note, under its own header. Silent when the user did nothing.
 */

import { describeBoardSinceLastReply } from './boardSinceLastReply.js'

export const BOARD_WHILE_WORKING_HEADER = '[Observed on the board while you were working]'
const MAX_TOUCHED = 400
const MAX_TEXTS = 200
const TEXT_KEY = 60
const ID_ARGS = ['id', 'shapeId', 'from', 'to', 'targets', 'ids', 'shapeIds', 'parentId', 'frameId']
const ID_RESULTS = ['id', 'documentId', 'updated', 'createdIds', 'updatedIds', 'manipulatedIds', 'deletedIds', 'ids', 'shapeIds']

function textKey(text) {
  return typeof text === 'string' ? text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, TEXT_KEY).toLowerCase() : ''
}

function parsed(value) {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return value }
}

function idsIn(source, keys) {
  const out = []
  if (!source || typeof source !== 'object') return out
  for (const key of keys) {
    const value = source[key]
    for (const id of Array.isArray(value) ? value : [value]) {
      if (typeof id === 'string' || typeof id === 'number') out.push(String(id))
    }
  }
  return out
}

/** Strings Em wrote in a tool call's arguments (note text, titles, program ops). */
function textsIn(value, out, depth = 0) {
  if (out.length >= MAX_TEXTS || depth > 5) return out
  const v = parsed(value)
  if (typeof v === 'string') {
    const key = textKey(v)
    if (key.length >= 3) out.push(key)
  } else if (Array.isArray(v)) {
    for (const item of v.slice(0, 80)) textsIn(item, out, depth + 1)
  } else if (v && typeof v === 'object') {
    for (const item of Object.values(v).slice(0, 40)) textsIn(item, out, depth + 1)
  }
  return out
}

/** Every shape id one of Em's tool calls names or reports back. */
export function emTouchedIds(toolCall, result) {
  const args = parsed(toolCall?.arguments)
  return [
    ...idsIn(args, ID_ARGS),
    ...idsIn(result, ID_RESULTS),
    ...(Array.isArray(result?.results) ? result.results.flatMap((r) => idsIn(r, ID_RESULTS)) : []),
  ]
}

/**
 * The live index with Em's own work put back the way it was on `baseline`.
 * Frames that hold something Em touched are put back too (they grow to fit).
 */
function withoutEm(baseline, live, touched, texts) {
  const shapes = { ...live.shapes }
  const restore = new Set(touched)
  for (const id of touched) {
    const parent = live.shapes[id]?.parentId || baseline.shapes[id]?.parentId
    if (parent) restore.add(parent)
  }
  for (const [id, record] of Object.entries(live.shapes)) {
    if (!baseline.shapes[id] && texts.has(textKey(record.label))) restore.add(id)
  }
  for (const id of restore) {
    if (baseline.shapes[id]) shapes[id] = baseline.shapes[id]
    else delete shapes[id]
  }
  return { shapes, selectedIds: (live.selectedIds || []).filter((id) => shapes[id]) }
}

/**
 * @param {{ start: object|null }} options the board index the turn started with
 */
export function createBoardWhileWorking({ start }) {
  let baseline = start?.shapes ? start : null
  const touched = new Set()
  const texts = new Set()
  const totals = { notes: 0, added: 0, connected: 0, removed: 0, edited: 0, moved: 0, selection: 0 }

  return {
    /** Record one of Em's tool calls (after it ran). */
    saw(toolCall, result) {
      for (const id of emTouchedIds(toolCall, result)) {
        if (touched.size < MAX_TOUCHED) touched.add(id)
      }
      for (const text of textsIn(toolCall?.arguments, [])) {
        if (texts.size < MAX_TEXTS) texts.add(text)
      }
    },
    /**
     * @param {object|null} live the latest board index from the client
     * @returns {string|null} the note for this round, or null
     */
    observe(live) {
      if (!baseline || !live?.shapes) return null
      const { text, counts } = describeBoardSinceLastReply(baseline, withoutEm(baseline, live, touched, texts), {
        header: BOARD_WHILE_WORKING_HEADER,
      })
      baseline = live
      if (!text) return null
      totals.notes += 1
      for (const key of ['added', 'connected', 'removed', 'edited', 'moved']) totals[key] += counts[key]
      if (counts.selection) totals.selection += 1
      return text
    },
    /** For the turn journal: how often a note was given, and what it counted. */
    counts() {
      return { ...totals }
    },
  }
}

/** Several round notes (task skips, board changes) as one message. */
export function joinRoundNotes(...notes) {
  const present = notes.filter((note) => typeof note === 'string' && note.trim())
  return present.length ? present.join('\n\n') : null
}
