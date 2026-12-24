/**
 * "Since your last reply" — what changed on the board between Em's turns.
 *
 * Factual only: the same identity-aware diff and change vocabulary the canvas
 * timeline uses, without the observer's reading. Compares the board index the
 * client marked when Em's previous turn ended with the board the user sends
 * now. Silent when nothing changed.
 */

import { describeCanvasChange } from '../../../shared/canvasChangeVocabulary.js'
import { diffShapeIndexes } from '../jobs/watcherShapeDiff.js'
import { connectorEnds, describeLookingAt, placeOf } from './boardPlaces.js'

export const BOARD_NOTE_HEADER = '[Observed on the board since your last reply]'
const LABELS_PER_LINE = 3
// Connectors follow the shapes they bind, so their moves are echoes.
const FOLLOWER_TYPES = new Set(['arrow', 'line'])

// Words for shapes that carry no text of their own.
const UNLABELED = { draw: 'a drawing', image: 'an image', arrow: 'an arrow', line: 'a line', frame: 'a frame' }
// Above this, a short quote undersells what was written, so say how much.
const LONG_TEXT_WORDS = 40

const SHORT_QUOTE_CHARS = 120

function clip(text, max) {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

function quoted(item) {
  const label = typeof item?.label === 'string' ? item.label.trim() : ''
  if (!label) return UNLABELED[item?.type] || `a ${item?.type || 'shape'}`
  const words = Number(item?.words) || 0
  // Long writing keeps the whole stored excerpt; short items stay short.
  return words > LONG_TEXT_WORDS
    ? `${item.type} of ~${words} words starting "${label}"`
    : `"${clip(label, SHORT_QUOTE_CHARS)}"`
}

function bucketLine(kind, items, total, places = []) {
  if (!total) return null
  const shown = items.slice(0, LABELS_PER_LINE)
  // One place for everything: say it once at the end. Otherwise per item.
  const shared = total === items.length && places.length === items.length && places[0]
    && places.every((place) => place === places[0])
  const line = describeCanvasChange({
    kind,
    [{ add: 'added', remove: 'removed', edit: 'edited', move: 'moved' }[kind]]: total,
    labels: shown.map((item, i) => (!shared && places[i] ? `${quoted(item)} (${places[i]})` : quoted(item))),
  })
  return `- ${line}${shared ? ` ${places[0]}` : ''}`
}

function connectedLine(connections, total) {
  if (!total) return null
  const shown = connections.slice(0, LABELS_PER_LINE)
  const more = total - shown.length
  return `- Connected ${shown.join(', ')}${more > 0 ? ` +${more}` : ''}`
}

function selectionLine(previous, current) {
  const before = [...(previous?.selectedIds || [])].sort()
  const now = [...(current?.selectedIds || [])].sort()
  if (before.length === now.length && before.every((id, i) => id === now[i])) return null
  if (!now.length) return '- Selection cleared'
  const items = now.map((id) => ({ ...current.shapes[id] }))
  const unnamed = Math.max(0, items.length - LABELS_PER_LINE)
  return `- Selected ${items.slice(0, LABELS_PER_LINE).map(quoted).join(', ')}${unnamed ? ` +${unnamed}` : ''}`
}

/**
 * @param {object|null} previous board index at the end of Em's last turn
 * @param {object|null} current board index now
 * @param {{ viewport?: object|null, header?: string }} [options]
 *   viewport: the visible board rect this turn, for "Looking at"
 * @returns {{ text: string|null, counts: object|null }}
 *   counts is null when there was no previous mark to compare against.
 */
export function describeBoardSinceLastReply(previous, current, { viewport = null, header = BOARD_NOTE_HEADER } = {}) {
  const looking = describeLookingAt(current, viewport)
  if (!previous?.shapes || !current?.shapes) {
    return { text: looking ? [header, looking].join('\n') : null, counts: null }
  }

  const diff = diffShapeIndexes(previous.shapes, current.shapes)
  const words = (items, index) => items.map((item) => ({ ...item, words: index[item.id]?.words }))
  // A new connector between named shapes says more as "A → B" than as "an arrow".
  const connections = []
  const connectorIds = new Set()
  for (const item of diff.added) {
    const ends = connectorEnds(item.id, current)
    if (!ends) continue
    connections.push(ends)
    connectorIds.add(item.id)
  }
  const added = diff.added.filter((item) => !connectorIds.has(item.id))
  const moved = diff.moved.filter((item) => !FOLLOWER_TYPES.has(item.type))
  const movedTotal = diff.counts.moved - (diff.moved.length - moved.length)
  const selection = selectionLine(previous, current)
  // "near" points at something that was already there, not at another change.
  const changed = new Set([...diff.added, ...diff.edited, ...moved].map((item) => item.id))
  const places = (items, before = null) => items.map((item) => placeOf(item.id, current, { exclude: changed, before }))

  const counts = {
    added: diff.counts.added - connectorIds.size,
    connected: connectorIds.size,
    removed: diff.counts.removed,
    edited: diff.counts.edited,
    moved: movedTotal,
    selection: Boolean(selection),
    looking: Boolean(looking),
  }
  const lines = [
    bucketLine('add', words(added, current.shapes), counts.added, places(added)),
    connectedLine(connections, counts.connected),
    bucketLine('edit', words(diff.edited, current.shapes), counts.edited, places(diff.edited)),
    bucketLine('remove', words(diff.removed, previous.shapes), counts.removed),
    bucketLine('move', moved, counts.moved, places(moved, previous)),
    selection,
    looking,
  ].filter(Boolean)

  return {
    text: lines.length ? [header, ...lines].join('\n') : null,
    counts,
  }
}

/** Put the note ahead of the user's words for this turn only. */
export function applyBoardNoteToUserMessage(userMessage, note) {
  return note ? `${note}\n\n${userMessage}` : userMessage
}
