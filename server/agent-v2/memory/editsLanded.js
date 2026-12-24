/**
 * "Did my last edits land?" — facts about Em's own board edits.
 *
 * During a turn, each canvas edit Em attempts goes into a small ledger: what
 * kind, which shapes, a short label, and whether the board confirmed it (and
 * if not, why: timed out, an error, the user said no, the user stopped).
 * At the start of the next turn the ledger is checked against the board as it
 * was when that reply ended (the #61 mark) and as it is now. Only edits that
 * are not on the board are reported, as facts, never as directions. Silent
 * when everything landed.
 */

import { BOARD_NOTE_HEADER } from './boardSinceLastReply.js'
import { specificBoardRefusal } from './boardRefusal.js'

export const EDIT_LEDGER_MAX_ENTRIES = 40
const MAX_IDS = 20
const LABEL_CHARS = 48
const NAMES_PER_LINE = 3
const TEXT_KEYS = ['content', 'text', 'htmlContent', 'title', 'label', 'name']
const MOVE_OPERATIONS = new Set(['move', 'align', 'distribute', 'layout'])
// Everything the loop treats as a canvas mutation. The five core tools and
// canvas programs get precise checks; the rest are checked by the ids they return.
const OTHER_EDIT_TOOLS = new Set([
  'create_canvas_image', 'mind_map', 'search_and_create_document',
])
const USER_CHOICES = new Set(['declined', 'unanswered', 'stopped'])

function plain(value) {
  return typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : ''
}

function clip(text, max = LABEL_CHARS) {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

function objectArg(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value
  if (typeof value !== 'string') return null
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function textOf(props) {
  const source = objectArg(props) || {}
  for (const key of TEXT_KEYS) {
    const text = plain(source[key])
    if (text) return text
  }
  return ''
}

function idList(value) {
  return (Array.isArray(value) ? value : value ? [value] : [])
    .filter((id) => typeof id === 'string' || typeof id === 'number')
    .map(String)
    .slice(0, MAX_IDS)
}

function shapeName(index, id) {
  return plain(index?.shapes?.[id]?.label) || ''
}

function beforeOf(index, ids) {
  const before = {}
  for (const id of ids) {
    const shape = index?.shapes?.[id]
    if (shape) before[id] = { x: shape.x, y: shape.y, hash: shape.contentHash, label: plain(shape.label) }
  }
  return before
}

function createShapeEdit(name, args) {
  return { tool: name, kind: 'create', n: 1, ids: [], label: textOf(args.props) || textOf(args) }
}

function placeEdit(name, args) {
  const items = (Array.isArray(args.content) ? args.content : [args.content]).map(plain).filter(Boolean)
  const n = Math.max(items.length, Math.round(Number(args.count)) || 0, 1)
  return { tool: name, kind: 'create', n, ids: [], label: items[0] || textOf(args.props), ...(items.length > 1 ? { names: items.slice(0, MAX_IDS) } : {}) }
}

function connectEdit(name, args, index) {
  const from = shapeName(index, String(args.from || ''))
  const to = shapeName(index, String(args.to || ''))
  return { tool: name, kind: 'connect', n: 1, ids: [], label: from && to ? `${clip(from, 20)} → ${clip(to, 20)}` : '' }
}

function deleteEdit(name, args, index) {
  const ids = idList(args.ids ?? args.id ?? args.shapeId)
  if (!ids.length) return null
  return { tool: name, kind: 'delete', n: ids.length, ids, names: ids.map((id) => shapeName(index, id)), before: beforeOf(index, ids) }
}

function bashApplyEdit(name, args, index) {
  const ids = idList(args.shapeIds)
  if (!ids.length) return null
  return { tool: name, kind: 'update', content: true, n: ids.length, ids, names: ids.map((id) => shapeName(index, id)), before: beforeOf(index, ids) }
}

function contentEdit(name, args, index) {
  const ids = idList(args.shapeId)
  if (!ids.length) return null
  return { tool: name, kind: 'update', content: true, n: 1, ids, names: [shapeName(index, ids[0])], before: beforeOf(index, ids) }
}

/** update_shape with targets and an operation: one entry for all the targets. */
function targetsEdit(name, args, index, targets) {
  const kind = args.operation === 'delete' ? 'delete' : MOVE_OPERATIONS.has(args.operation) ? 'move' : 'update'
  return { tool: name, kind, n: targets.length, ids: targets, names: targets.map((id) => shapeName(index, id)), before: beforeOf(index, targets) }
}

/** update_shape on one shape: a move when it only sets x and y, else an update. */
function singleShapeEdit(name, args, index) {
  const ids = idList(args.id)
  if (!ids.length) return null
  const props = objectArg(args.props) || {}
  const keys = Object.keys(props)
  const move = !args.operation && keys.length > 0 && keys.every((key) => key === 'x' || key === 'y')
  const before = beforeOf(index, ids)
  const intended = textOf(props)
  // Rewriting a shape to the text it already has would look "not updated".
  const content = !args.operation && Boolean(intended) && intended.slice(0, 300) !== (before[ids[0]]?.label || '').slice(0, 300)
  return {
    tool: name,
    kind: move ? 'move' : 'update',
    ...(content ? { content: true } : {}),
    n: 1,
    ids,
    names: [shapeName(index, ids[0])],
    before,
  }
}

function updateShapeEdit(name, args, index) {
  if (args.operation === 'undo') return null
  const targets = idList(args.targets)
  if (targets.length && args.operation) return targetsEdit(name, args, index, targets)
  return singleShapeEdit(name, args, index)
}

function canvasProgramEdit(name, args) {
  if ((args.mode || 'commit') !== 'commit') return null
  return { tool: name, kind: 'batch', n: 0, ids: [], label: plain(args.goal) }
}

function otherToolEdit(name, args) {
  return { tool: name, kind: 'edit', n: 1, ids: [], label: textOf(args.props) || plain(args.title) || plain(args.query) || plain(args.topic) }
}

/** Each board-editing tool's describer. A Map, so a name such as "constructor" finds nothing. */
const EDIT_DESCRIBERS = new Map([
  ['create_shape', createShapeEdit],
  ['place', placeEdit],
  ['connect_shapes', connectEdit],
  ['delete_shapes', deleteEdit],
  ['canvas_bash_apply', bashApplyEdit],
  ['edit_shape_content', contentEdit],
  ['transform_content', contentEdit],
  ['update_shape', updateShapeEdit],
  ['change_board', (_name, args) => describeChangeBoard(args)],
  ['execute_canvas_program', canvasProgramEdit],
  ...[...OTHER_EDIT_TOOLS].map((tool) => [tool, otherToolEdit]),
])

/**
 * What one tool call is about to change, or null when it is not a board edit.
 * Call before the tool runs; `index` is the board index at the start of the turn.
 */
export function describeEditCall(toolCall, index) {
  const name = toolCall?.name
  const args = objectArg(toolCall?.arguments) || {}
  const describe = EDIT_DESCRIBERS.get(name)
  return describe ? describe(name, args, index) : null
}

function reasonFromError(error) {
  return /timed out|timeout/i.test(String(error || '')) ? 'timeout' : 'error'
}

/** Why the user's answer kept the edit off the board: unanswered, stopped or declined. */
function declinedReason(result) {
  const outcome = result.outcome || 'declined'
  return outcome === 'timeout' ? 'unanswered' : outcome === 'stopped' ? 'stopped' : 'declined'
}

/** The words that say why a batch did not fully apply, or '' when there are none. */
function batchRefusalText(result, error) {
  const errors = Array.isArray(result?.errors) ? result.errors.join(' ') : ''
  return specificBoardRefusal(result) || error || errors
}

/** Name a change_board batch by the words Em wrote, so a miss reads "Budget" and not "a canvas program". */
function describeChangeBoard(args) {
  const made = (Array.isArray(args.changes) ? args.changes : [])
    .filter((change) => change?.op === 'create')
    .map((change) => plain(change.text ?? change.content ?? change.title ?? change.label))
    .filter(Boolean)
    .slice(0, MAX_IDS)
  return { tool: 'change_board', kind: 'batch', n: 0, ids: [], label: plain(args.goal) || made[0] || '', ...(made.length ? { names: made } : {}) }
}

function refusedCreates(result) {
  const errors = Array.isArray(result?.errors) ? result.errors : []
  return errors
    .map((line) => /\(create \w+ "([^"]+)"\)/.exec(String(line))?.[1])
    .filter(Boolean)
    .slice(0, MAX_IDS)
}

const lockedNote = (locked) => `left alone because locked: ${locked.slice(0, NAMES_PER_LINE).join(', ')}${locked.length > NAMES_PER_LINE ? ` +${locked.length - NAMES_PER_LINE} more` : ''}`

/** Why a list did not fully land, from its errors, and which items a lock kept out of it as well. */
function batchErrorDetail(result, specific) {
  if (!specific) return {}
  const locked = Array.isArray(result?.locked) && result.locked.length ? `; ${lockedNote(result.locked)}` : ''
  return { detail: `${clip(plain(specific), 220)}${locked}` }
}

const lockedReason = (locked) => ({ locked, reason: 'locked', detail: lockedNote(locked) })

/**
 * change_board steps that a lock left with nothing to do: not done, and not a
 * failure to try again. Only when nothing else in the list went wrong; a list
 * with real errors is reported by those.
 */
function lockedBatch(result) {
  const locked = Array.isArray(result?.locked) ? result.locked.slice(0, MAX_IDS) : []
  if (!locked.length || result.errors?.length || !(Number(result.applied) < Number(result.requested))) return null
  return lockedReason(locked)
}

/** Settle a batch edit: how many steps were asked, how many applied, and why not all. */
function settleBatchEdit(settled, result, error) {
  const requested = Math.max(0, Number(result?.requested) || 0)
  const applied = Math.max(0, Number(result?.applied) || 0)
  const specific = batchRefusalText(result, error)
  const complete = !error && !specific && requested > 0 && applied >= requested
  // change_board names a refused new item in its error ("change 2 (create note "Blue tent"): …"):
  // name only those, not every item the batch made.
  const refusedNames = complete ? [] : refusedCreates(result)
  return {
    ...settled,
    ...(refusedNames.length ? { names: refusedNames } : {}),
    n: requested || 1,
    applied,
    createdIds: idList(result?.createdIds),
    deletedIds: idList(result?.deletedIds),
    confirmed: complete,
    ...(complete ? {} : lockedBatch(result) || {
      reason: reasonFromError(specific),
      ...batchErrorDetail(result, specific),
    }),
  }
}

/** The shape ids of the edit: the ones it named, else the ones the tool returned. */
function settledIds(entry, result) {
  return entry.ids?.length ? entry.ids : idList(result?.id ?? result?.documentId ?? result?.createdIds)
}

/** place(): name only the shapes the board did not confirm. Changes `settled`. */
function noteNotPlaced(settled, result) {
  if (Array.isArray(result?.notPlaced) && result.notPlaced.length) {
    settled.names = result.notPlaced.map((item) => plain(item?.content)).filter(Boolean).slice(0, MAX_IDS)
    if (!settled.names.length) settled.label = ''
    settled.applied = Math.max(0, Number(result.count) || 0)
  }
}

/** True when an unconfirmed edit means the board never answered, not that it said no. */
function boardNeverAnswered(entry, result) {
  // create_shape/connect_shapes only go unconfirmed when the board never answered.
  return result?.success !== false && (entry.kind === 'create' || entry.kind === 'connect' || /timed out|provisional/i.test(String(result?.note || '')))
}

/** Settle an edit that is not a batch: failed, unconfirmed, confirmed or just sent. */
function settleSingleEdit(entry, settled, result, error) {
  const ids = settledIds(entry, result)
  noteNotPlaced(settled, result)
  if (result?.confirmed === false && result.locked?.length) {
    return { ...settled, ids, confirmed: false, ...lockedReason(result.locked.slice(0, MAX_IDS)) }
  }
  const specific = specificBoardRefusal(result)
  if (error || specific) {
    const text = specific || error
    return { ...settled, ids, confirmed: false, reason: reasonFromError(text), detail: clip(plain(text), 220) }
  }
  if (result?.confirmed === false || result?.success === false) {
    const timedOut = boardNeverAnswered(entry, result)
    return { ...settled, ids, confirmed: false, reason: timedOut ? 'timeout' : 'unconfirmed' }
  }
  // Tools that don't report a confirmation (e.g. edit_shape_content) stay null: sent, not confirmed.
  return { ...settled, ids, confirmed: result?.confirmed === true ? true : null }
}

/** Fold the tool's result into the entry. */
export function settleEdit(entry, result) {
  const settled = { ...entry }
  delete settled.pending
  const error = typeof result?.error === 'string' ? result.error : null

  if (result?.declined) {
    return { ...settled, confirmed: false, reason: declinedReason(result) }
  }
  if (result?.stopped) return { ...settled, confirmed: false, reason: 'stopped' }

  if (entry.kind === 'batch') return settleBatchEdit(settled, result, error)
  return settleSingleEdit(entry, settled, result, error)
}

/**
 * Track the edits of one turn. `track(toolCall, run)` wraps a tool execution;
 * `finish({ stopped })` returns the bounded ledger to store.
 */
export function createEditLedger({ index }) {
  const entries = []
  return {
    async track(toolCall, run) {
      let entry = null
      try {
        entry = describeEditCall(toolCall, index)
      } catch {
        entry = null
      }
      if (!entry || entries.length >= EDIT_LEDGER_MAX_ENTRIES) return run()
      const slot = entries.push({ ...entry, pending: true }) - 1
      try {
        const result = await run()
        entries[slot] = settleEdit(entry, result)
        return result
      } catch (error) {
        entries[slot] = settleEdit(entry, { error: error?.message || 'failed' })
        throw error
      }
    },
    finish({ stopped = false } = {}) {
      return {
        v: 1,
        at: new Date().toISOString(),
        entries: entries.map((entry) => (entry.pending
          ? { ...settleEdit(entry, stopped ? { stopped: true } : { confirmed: false }) }
          : entry)),
      }
    },
  }
}

function labelMatches(index, label) {
  const want = label.slice(0, 60).toLowerCase()
  if (!want) return false
  return Object.values(index?.shapes || {}).some((shape) => plain(shape.label).slice(0, 60).toLowerCase() === want)
}

/** create, connect, edit: one of its ids is on the board, else a shape with its label (not for arrows). */
function addedOnBoard(entry, index, ids, has) {
  if (ids.some(has)) return true
  if (entry.label && entry.kind !== 'connect') return labelMatches(index, entry.label)
  return ids.length ? false : null
}

function deletedOnBoard(_entry, _index, ids, has) {
  return ids.every((id) => !has(id))
}

function movedOnBoard(entry, index, ids, has) {
  const known = ids.filter((id) => entry.before?.[id] && has(id))
  if (!known.length) return null
  return known.some((id) => index.shapes[id].x !== entry.before[id].x || index.shapes[id].y !== entry.before[id].y)
}

function updatedOnBoard(entry, index, ids, has) {
  if (!entry.content) return null
  const id = ids[0]
  if (!entry.before?.[id]) return null
  if (!has(id)) return false
  return index.shapes[id].contentHash !== entry.before[id].hash
}

function batchOnBoard(entry, _index, _ids, has) {
  // Steps the board refused at the time never landed, whatever else did.
  if (entry.confirmed === false && entry.reason !== 'timeout' && (entry.applied || 0) < (entry.n || 1)) return false
  const created = entry.createdIds || []
  const deleted = entry.deletedIds || []
  if (!created.length && !deleted.length) return null
  return created.every(has) && deleted.every((id) => !has(id))
}

const ON_BOARD = new Map([
  ['create', addedOnBoard],
  ['connect', addedOnBoard],
  ['edit', addedOnBoard],
  ['delete', deletedOnBoard],
  ['move', movedOnBoard],
  ['update', updatedOnBoard],
  ['batch', batchOnBoard],
])

/**
 * Is this edit reflected on this board index? true / false / null (can't tell).
 */
export function editOnBoard(entry, index) {
  if (!index?.shapes) return null
  const has = (id) => Boolean(index.shapes[id])
  const check = ON_BOARD.get(entry.kind)
  return check ? check(entry, index, entry.ids || [], has) : null
}

export function sameTarget(a, b) {
  if (a.kind !== b.kind) return false
  if (a.ids?.length && b.ids?.length) return a.ids.some((id) => b.ids.includes(id))
  return Boolean(a.label) && a.label === b.label
}

/**
 * A batch rejected before touching the board (e.g. malformed op with applied === 0)
 * is superseded once a later board edit in the same turn confirms. Real partial
 * failures (applied > 0), declines, timeouts, and unrecovered errors stay visible.
 */
export function isSupersededBatchError(entry, laterEntries) {
  return entry.confirmed === false
    && entry.kind === 'batch'
    && (entry.applied || 0) === 0
    && entry.reason === 'error'
    && laterEntries.some((later) => later.confirmed === true)
}

function isRetriedLater(entry, laterEntries) {
  return isSupersededBatchError(entry, laterEntries)
    || laterEntries.some((later) => later.confirmed !== false && sameTarget(entry, later))
}

function names(entry) {
  const list = (entry.names || []).filter(Boolean)
  if (list.length) return list
  return entry.label ? [entry.label] : []
}

export function quoted(entry) {
  const list = names(entry)
  if (entry.kind === 'batch') {
    const what = list.length ? list.slice(0, 2).map((name) => `"${clip(name)}"`).join(', ') + (list.length > 2 ? ` +${list.length - 2}` : '') : 'a canvas program'
    const off = unapplied(entry)
    return `${what} (${off < entry.n ? `${off} of ${entry.n}` : entry.n} change${entry.n === 1 ? '' : 's'})`
  }
  if (!list.length) {
    const noun = { create: 'a new item', connect: 'an arrow', delete: 'items', move: 'items', update: 'an item', edit: 'an item' }[entry.kind]
    return entry.n > 1 ? `${entry.n} ${noun === 'an item' ? 'items' : noun}` : noun
  }
  const shown = list.slice(0, 2).map((name) => `"${clip(name)}"`).join(', ')
  const more = Math.max(0, unapplied(entry) - Math.min(list.length, 2))
  return `${entry.kind === 'connect' ? 'arrow ' : ''}${shown}${more ? ` +${more}` : ''}`
}

export const OUTCOME = {
  create: 'not added',
  connect: 'not added',
  edit: 'not applied',
  update: 'not updated',
  move: 'not moved',
  delete: 'still on the board',
  batch: 'not applied',
}

function why(entry, marked) {
  const when = marked ? 'when your reply ended' : 'now'
  if (entry.confirmed === true) return `confirmed at the time, but not on the board ${when}`
  if (entry.confirmed === null) return `not on the board ${when}`
  if (entry.reason === 'timeout') return 'timed out'
  if (entry.reason === 'error') return entry.detail ? `error: ${entry.detail}` : 'error'
  return 'not confirmed'
}

function capped(items) {
  const shown = items.slice(0, NAMES_PER_LINE)
  const more = items.length - shown.length
  return `${shown.join('; ')}${more ? `; +${more} more` : ''}`
}

export function unapplied(entry) {
  const n = entry.n || 1
  return entry.applied > 0 ? Math.max(1, n - entry.applied) : n
}

function sum(entries, size = (entry) => entry.n || 1) {
  return entries.reduce((total, entry) => total + size(entry), 0)
}

/** Sort the edits that are not on the board: the user's choices, and the rest that went missing. */
function unlandedEdits(entries, mark, current) {
  const missing = []
  const locked = []
  const userChoice = { declined: [], unanswered: [], stopped: [] }
  entries.forEach((entry, i) => {
    const now = editOnBoard(entry, current)
    if (now === true) return
    if (USER_CHOICES.has(entry.reason)) {
      userChoice[entry.reason].push(entry)
      return
    }
    // It was on the board when the reply ended and is gone now: the user
    // changed it since, and the board note above already says so.
    if (mark && editOnBoard(entry, mark) === true) return
    if (entry.reason === 'locked') {
      if (!isRetriedLater(entry, entries.slice(i + 1))) locked.push(entry)
      return
    }
    if (entry.confirmed !== false) {
      if (now !== false) return
    } else if (isRetriedLater(entry, entries.slice(i + 1))) {
      return // retried in the same reply, and the retry was confirmed
    }
    missing.push(entry)
  })
  return { missing, locked, userChoice }
}

/** The line for edits that went missing: how many of how many, then each one and why. */
function missingLine(entries, missing, marked) {
  const total = sum(entries)
  const off = sum(missing, unapplied)
  const lead = total === 1
    ? 'From your last reply, your edit is not on the board'
    : off >= total
      ? `From your last reply, none of your ${total} edits are on the board`
      : `From your last reply, ${off} of your ${total} edits ${off === 1 ? 'is' : 'are'} not on the board`
  return `- ${lead}: ${capped(missing.map((entry) => `${quoted(entry)} ${OUTCOME[entry.kind]} (${why(entry, marked)})`))}`
}

const LOCKED_LEAD = '- Left alone in your last reply because they are locked (the person can unlock them): '

const USER_CHOICE_LEADS = [
  ['declined', '- The user chose not to apply: '],
  ['unanswered', '- Not applied, the approval went unanswered: '],
  ['stopped', '- The user stopped your last reply before these finished: '],
]

/**
 * @param {{ at?: string, entries?: Array }|null} ledger Em's edits from the last reply
 * @param {{ mark?: object|null, current?: object|null }} boards
 *   mark: board index when that reply ended (null if unknown or older than the ledger)
 * @returns {{ lines: string[], counts: object|null }}
 */
export function describeEditsNotLanded(ledger, { mark = null, current = null } = {}) {
  const entries = Array.isArray(ledger?.entries) ? ledger.entries : []
  if (!entries.length || !current?.shapes) return { lines: [], counts: null }

  const { missing, locked, userChoice } = unlandedEdits(entries, mark, current)
  const lines = []
  if (missing.length) lines.push(missingLine(entries, missing, Boolean(mark)))
  if (locked.length) lines.push(`${LOCKED_LEAD}${capped([...new Set(locked.flatMap((entry) => entry.locked))])}`)
  for (const [reason, lead] of USER_CHOICE_LEADS) {
    if (userChoice[reason].length) lines.push(`${lead}${capped(userChoice[reason].map(quoted))}`)
  }

  const reported = [...missing, ...locked, ...userChoice.declined, ...userChoice.unanswered, ...userChoice.stopped]
  return {
    lines,
    counts: {
      attempted: sum(entries),
      // A batch the board took in part counts the steps it applied.
      confirmed: sum(entries, (entry) => (entry.confirmed === true ? entry.n || 1 : entry.kind === 'batch' ? entry.applied || 0 : 0)),
      missing: sum(reported, unapplied),
    },
  }
}

/** One observation block: the board note, then the edit lines. */
export function joinBoardNote(boardText, editLines = []) {
  if (!editLines.length) return boardText || null
  return [boardText || BOARD_NOTE_HEADER, ...editLines].join('\n')
}
