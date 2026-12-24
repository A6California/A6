/**
 * What the sidebar's jump lists show. Pure, so it is unit-tested without a browser.
 *
 * Recent is the newest edits (the board file's own time, the Desk's sort key),
 * not creation and not opening: a save that changes nothing leaves the file
 * alone. Pinned boards live only under Pinned. The full library is the Desk's
 * "All boards"; the sidebar never lists every board.
 */
import { getFoldedBoardSearch, matchesFoldedWords, splitSearchWords } from '../pages/homeDeskText.js'

/** Recent rows. Past this, ⌘K or "See all" finds a board faster than scanning. */
export const RECENT_LIMIT = 10
/** Pinned rows before "N more". */
export const PINNED_LIMIT = 5

const edited = (board) => Number(board.editedAt ?? board.updatedAt) || 0
const newestEdit = (a, b) => edited(b) - edited(a)

/**
 * @param {object[]} boards project and Inbox rows from /api/canvas/list
 * @param {object} options
 * @param {string|null} options.activeId the open board's id ('home' for the Inbox)
 * @param {Record<string, number>} options.ready waiting results by surface id
 * @param {(board: object) => string} options.surfaceId
 * @param {boolean} options.showAllPins
 */
export function sidebarLists(boards, {
  activeId = null,
  ready = {},
  surfaceId = (board) => board.canvasId,
  showAllPins = false,
} = {}) {
  const all = (boards || []).filter((board) => board.kind === 'project' || board.kind === 'home')
  const live = all.filter((board) => !board.archived)
  const pinnedAll = live.filter((board) => board.starred).sort(newestEdit)
  let pinned = showAllPins ? pinnedAll : pinnedAll.slice(0, PINNED_LIMIT)
  const activePin = pinnedAll.find((board) => board.id === activeId)
  if (activePin && !pinned.includes(activePin)) pinned = [...pinned, activePin]

  // A board with a result waiting rises to the top, as it does in the Desk's Pick up.
  const unpinned = live.filter((board) => !board.starred).sort(newestEdit)
  const waiting = unpinned.filter((board) => ready[surfaceId(board)])
  const recent = [...new Set([...waiting, ...unpinned])].slice(0, RECENT_LIMIT)

  const shown = new Set([...pinned, ...recent].map((board) => board.id))
  const active = all.find((board) => board.id === activeId)
  return {
    pinned,
    morePins: pinnedAll.length - pinned.length,
    recent,
    // The open board keeps a row even when it is old or archived.
    transient: active && !shown.has(active.id) ? active : null,
    total: live.length,
    archivedCount: all.length - live.length,
  }
}

/**
 * Rows in the order they had when the person reached into the list. Rows that
 * were there keep their places; rows new since then go below them. A list
 * never re-sorts under the pointer.
 * @param {object[]} rows the fresh sort
 * @param {string[]|null} heldIds row ids in the order shown when the hold began
 */
export function holdOrder(rows, heldIds) {
  if (!heldIds) return rows
  const place = new Map(heldIds.map((id, index) => [id, index]))
  const kept = rows.filter((row) => place.has(row.id)).sort((a, b) => place.get(a.id) - place.get(b.id))
  return [...kept, ...rows.filter((row) => !place.has(row.id))]
}

/** A compact edit age for a row's right edge: 1m, 2h, 3d, 4mo, 1y. */
export function shortAgo(time, now = Date.now()) {
  const ms = Number(time)
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const minutes = Math.max(0, Math.floor((now - ms) / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  const months = Math.floor(days / 30)
  if (months < 12) return `${months}mo`
  return `${Math.floor(days / 365)}y`
}

/** Unpinned boards at the top of an empty switcher: the ones you most likely want next. */
export const SWITCHER_RECENT = 5

/**
 * Board switcher results. Empty query: the newest edits, then pinned, then
 * the rest, each tagged with its `group` label. Otherwise the Desk's matcher
 * over names and the words on each board, newest edit first.
 */
export function switcherResults(boards, query, limit = 50) {
  const live = (boards || []).filter((board) => !board.archived)
  const words = splitSearchWords(query)
  if (!words.length) {
    const unpinned = live.filter((board) => !board.starred).sort(newestEdit)
    const pinned = live.filter((board) => board.starred).sort(newestEdit)
    return [
      ...unpinned.slice(0, SWITCHER_RECENT).map((board) => ({ ...board, group: 'Recent' })),
      ...pinned.map((board) => ({ ...board, group: 'Pinned' })),
      ...unpinned.slice(SWITCHER_RECENT).map((board) => ({ ...board, group: 'Older' })),
    ].slice(0, limit)
  }
  return live.filter((board) => matchesFoldedWords(board, words)).sort(newestEdit).slice(0, limit)
}

/** Return the first board line matching pre-folded query words when the title does not match. */
export function matchedLineForWords(board, words) {
  if (!words?.length || !board) return ''
  const { foldedTitle, foldedLines } = getFoldedBoardSearch(board)
  if (words.every((word) => foldedTitle.includes(word))) return ''
  const index = foldedLines.findIndex((line) => words.some((word) => line.includes(word)))
  return index >= 0 ? (board.lines?.[index] || '') : ''
}

/** The first line on a board that holds a query word, when the name itself does not match. */
export function matchedLine(board, query) {
  return matchedLineForWords(board, splitSearchWords(query))
}
