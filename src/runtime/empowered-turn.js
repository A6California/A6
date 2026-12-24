/**
 * The empowered profile's turn helpers (A6_EM_PROFILE=empowered, em-profiles.js).
 *
 * - The visual receipt: after a visible change lands, the picture of what it changed
 *   rides on the edit's own answer, so Em sees the result without asking.
 * - The tool trace: a few short lines saved on Em's reply, so a later turn knows
 *   what she did, not only what she said.
 *
 * Kept apart from muse.js so each rule stays small and testable.
 */

import { GLANCE_IMAGE } from '../../server/agent-v2/memory/boardGlance.js'
import { opOf, readChangeArgs } from '../../server/agent-v2/tools/changeBoard.js'
import { receiptIds, refusedEdit } from '../../server/agent-v2/scene/editResult.js'

// Every change_board op draws, moves or takes something away, except a show
// (it only moves the view) and an update (judged by what it sets, below).
const CHANGE_BOARD_VISIBLE_OPS = new Set(['create', 'compose', 'duplicate', 'move', 'arrange', 'align', 'distribute', 'connect', 'group', 'ungroup', 'delete'])
// What an update sets that changes how the board looks (words alone do not). Type settings
// count: a bigger font is what makes a card clip its text.
const UPDATE_LOOK_KEYS = [
  'x', 'y', 'w', 'h', 'dx', 'dy', 'rotation', 'color', 'textColor', 'stroke', 'strokeWidth', 'opacity', 'shadow', 'borderRadius',
  'dash', 'geo', 'icon', 'src', 'fontSize', 'fontWeight', 'fontFamily', 'fontStyle', 'textAlign', 'verticalAlign',
  'routing', 'bend', 'elbowAxis', 'arrowheadStart', 'arrowheadEnd', 'fromAnchor', 'toAnchor', 'anchor',
  // Into a frame, out of one, or to another place in its layout: the item moves.
  'into', 'inside', 'frame', 'parentId', 'index', 'layoutItem',
  // A frame's own layout: everything in it moves.
  'layout', 'autoLayout', 'gap', 'columns', 'direction', 'align', 'alignment',
  // New Mermaid or SVG code redraws the item: it is a picture change, not words.
  'source', 'svg', 'renderer',
]
const MIND_MAP_SPATIAL_ACTIONS = new Set(['create_map', 'create_nodes', 'expand_node', 'build_map', 'restructure', 'set_direction', 'set_spacing', 'link', 'move_map'])
// Tools whose every landed call draws, moves or removes something.
const ALWAYS_VISIBLE_TOOLS = new Set([
  'execute_canvas_program', 'search_and_create_document', 'create_canvas_image', 'create_shape', 'delete_shapes', 'connect_shapes', 'place',
])
// update_shape's words-only form: its text keys (anything else it sets is a look).
const UPDATE_SHAPE_WORDS = new Set(['id', 'targets', 'operation', 'allowDestructiveReplace', 'text', 'content', 'label', 'title'])
const KEY_CHARS = 1500
const TRACE_ENTRIES = 6
const SUMMARY_CHARS = 140

/** The change list a change_board call sends, read the way change_board reads it (aliases, one bare change). */
const changesOf = (args) => {
  const read = readChangeArgs(args && typeof args === 'object' ? args : {})
  return Array.isArray(read.changes) ? read.changes.filter((change) => change && typeof change === 'object') : []
}

function isVisibleBoardChange(change) {
  const op = opOf(change)
  if (CHANGE_BOARD_VISIBLE_OPS.has(op)) return true
  return op === 'update' && UPDATE_LOOK_KEYS.some((key) => change[key] !== undefined)
}

function updateShapeLooks(args) {
  const set = [...Object.keys(args), ...Object.keys(args.props || {}), ...Object.keys(args.changes || {})]
  return set.some((key) => !UPDATE_SHAPE_WORDS.has(key) && key !== 'props' && key !== 'changes')
}

/**
 * Does this tool call change how the board looks? One answer for every way Em
 * changes the board (Em trim, step 5): a visible change comes back with the
 * picture of what it changed. A `show` or a words-only edit does not.
 */
export function isVisibleChange(toolCall) {
  const args = toolCall?.arguments && typeof toolCall.arguments === 'object' ? toolCall.arguments : {}
  const name = toolCall?.name
  if (ALWAYS_VISIBLE_TOOLS.has(name)) return true
  if (name === 'change_board') return changesOf(args).some(isVisibleBoardChange)
  if (name === 'mind_map') return MIND_MAP_SPATIAL_ACTIONS.has(args.action)
  if (name === 'update_shape') return updateShapeLooks(args)
  return false
}

/** Ids the edit made or named, for the receipt's fallback look. */
export function touchedIdsOf(toolCall, result) {
  const ids = new Set()
  const add = (value) => { if (typeof value === 'string' && value) ids.add(value) }
  for (const id of Array.isArray(result?.createdIds) ? result.createdIds : []) add(id)
  add(result?.documentId)
  // The ids the answer names (id, shapeId, updatedIds, names, ...), as the edit result reads them.
  for (const id of receiptIds(result)) add(id)
  for (const change of changesOf(toolCall?.name === 'change_board' ? toolCall?.arguments : null)) {
    add(change.id)
    for (const id of Array.isArray(change.ids) ? change.ids : []) add(id)
  }
  add(toolCall?.arguments?.nodeId)
  return [...ids]
}

/**
 * A landed visible change whose picture did not come. Without this line Em cannot tell
 * "no picture came" from "this edit needed none" (Em Policy P7). The receipt gives no
 * reason, so the line names none.
 */
export const NO_VISUAL_RECEIPT = 'no picture of this edit: it could not be drawn just now. glance to see it.'

function withoutVisualReceipt(result) {
  return { ...result, visualReceipt: NO_VISUAL_RECEIPT }
}

/**
 * The edit's answer with the picture of its change attached (as a glance result carries it).
 * When the picture could not be drawn, the answer says so. Not a visible change, or not landed:
 * the answer as it was.
 *
 * `picture` (true, false, or a function of the answer) overrides isVisibleChange for a caller
 * that knows better (canvas_bash_apply's script batches); `touched` gives the ids to fall back to.
 */
export async function withVisualReceipt(glance, toolCall, result, { picture, touched } = {}) {
  const wanted = typeof picture === 'function' ? picture(result) : (picture ?? isVisibleChange(toolCall))
  if (!wanted) return result
  return withReceiptOf(glance, touched ? touched(result) : touchedIdsOf(toolCall, result), result)
}

/** The answer with the picture of these ids attached, or with the no-picture line; failed, refused or unconfirmed answers as they were. */
export async function withReceiptOf(glance, ids, result) {
  if (!result || typeof result !== 'object' || refusedEdit(result) || result.confirmed === false) return result
  const receipt = await glance.receipt(ids).catch(() => ({ ok: false }))
  if (!receipt?.ok) return withoutVisualReceipt(result)
  const key = String(receipt.key || '')
  return {
    ...result,
    visualReceipt: `picture of what this edit changed (${receipt.size}), with its key`,
    // toolMessageContent puts this key in its own text part before the picture and drops the picture after one round.
    key: key.length > KEY_CHARS ? `${key.slice(0, KEY_CHARS - 1)}…` : key,
    [GLANCE_IMAGE]: receipt[GLANCE_IMAGE],
  }
}

const clip = (text, max = SUMMARY_CHARS) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`
}

const COUNT_WORDS = [['create', 'created'], ['update', 'updated'], ['move', 'moved'], ['connect', 'connected'], ['delete', 'deleted']]

function countsLine(counts) {
  if (!counts || typeof counts !== 'object') return ''
  return COUNT_WORDS.filter(([key]) => counts[key] > 0).map(([key, word]) => `${counts[key]} ${word}`).join(', ')
}

function failureLine(result) {
  const reason = result?.error || result?.reason || (result?.confirmed === false ? 'not confirmed' : 'failed')
  return `failed: ${clip(String(reason).split('\n')[0], 80)}`
}

function summaryOf(entry, glanceTarget) {
  const result = entry.result && typeof entry.result === 'object' ? entry.result : {}
  const failed = entry.success === false || result.error || result.ok === false
  if (entry.name === 'glance') {
    const name = `glance(${glanceTarget || 'look'})`
    return `${name} → ${failed ? failureLine(result) : `ok${result.size ? ` ${result.size}` : ''}`}`
  }
  if (failed) return `${entry.name} → ${failureLine(result)}`
  const counted = countsLine(result.counts)
  return `${entry.name} → ${counted || (result.summary ? clip(result.summary, 80) : 'ok')}`
}

/**
 * The turn's tool calls as short lines: at most the last six, each `{ tool, summary }`.
 * `glanceTargets` are the targets of the turn's glance calls, in call order.
 */
export function buildToolTrace(toolResults, { glanceTargets = [] } = {}) {
  let glances = 0
  const lines = (Array.isArray(toolResults) ? toolResults : [])
    .filter((entry) => entry && typeof entry.name === 'string')
    .map((entry) => ({ tool: entry.name, summary: clip(summaryOf(entry, entry.name === 'glance' ? glanceTargets[glances++] : null)) }))
  return lines.slice(-TRACE_ENTRIES)
}

/**
 * The client sends chat as role and content only, so the tool lines saved on Em's earlier
 * replies are looked up in the saved conversation (matched by the reply's words) and put back.
 */
export function withSavedToolTrace(history, saved) {
  const byContent = new Map()
  for (const row of Array.isArray(saved) ? saved : []) {
    if (row?.role === 'assistant' && Array.isArray(row.toolTrace) && row.toolTrace.length) byContent.set(row.content, row.toolTrace)
  }
  if (!byContent.size) return history
  return history.map((row) => (row?.role === 'assistant' && !row.toolTrace && byContent.has(row.content) ? { ...row, toolTrace: byContent.get(row.content) } : row))
}

/** The history for this turn on the empowered profile: the client's rows with their saved tool lines. */
export async function historyWithToolTrace(history, loadSaved) {
  if (!history.length) return history
  return withSavedToolTrace(history, await Promise.resolve().then(loadSaved).catch(() => []))
}

/**
 * One turn's empowered hooks for muse.js, so each rule is one call there and the
 * skills turn passes through unchanged. Off (any other profile): every hook gives back
 * what the turn would have used anyway.
 */
export function empoweredTurn(profile, { glanceCap } = {}) {
  const on = Boolean(profile?.empowered)
  // The target of each glance call this turn, in call order (the tool trace names them).
  const glanceTargets = []
  return {
    on,
    glanceToolCap: on ? glanceCap : undefined,
    // Jev does not steer an empowered turn, so nothing waits for it.
    jevWaitMs: (otherwise) => (on ? 0 : otherwise()),
    jevArm: (otherwise) => (on ? 'keyword' : otherwise()),
    critic: (critic) => (on ? null : critic),
    history: (history, loadSaved) => (on ? historyWithToolTrace(history, loadSaved) : history),
    sawToolCall(toolCall) {
      if (on && toolCall?.name === 'glance') glanceTargets.push(toolCall.arguments?.target)
    },
    // The picture of what a visible change changed comes back with the edit.
    answer: (glance, canGlance, toolCall, result, options) => (on && canGlance ? withVisualReceipt(glance, toolCall, result, options) : result),
    // What Em did, in a few short lines, for her later turns (never shown in chat).
    replyFields(toolResults) {
      const toolTrace = on ? buildToolTrace(toolResults, { glanceTargets }) : []
      return toolTrace.length ? { toolTrace } : {}
    },
  }
}
