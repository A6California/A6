/**
 * Words and small pure helpers for the Desk (Home). Kept apart from the
 * component so they are unit-tested without a browser.
 */

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The first word of the name from Settings, or '' when there is none. */
export function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0].slice(0, 40)
}

/** "Good afternoon", or "Good afternoon, Espen" when the name is known. */
export function greeting(now = new Date(), name = '') {
  const hour = now.getHours()
  const part = hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const who = firstName(name)
  return who ? `${part}, ${who}` : part
}

/** "Saturday, Oct 10" */
export function longDate(now = new Date()) {
  return `${WEEKDAYS[now.getDay()]}, ${MONTHS[now.getMonth()]} ${now.getDate()}`
}

function dayFromKey(key) {
  const [y, m, d] = String(key).split('-').map(Number)
  return new Date(y, m - 1, d)
}

/** "Sat" / "10" for a YYYY-MM-DD key. */
export function dayParts(key) {
  const date = dayFromKey(key)
  return { weekday: WEEKDAYS[date.getDay()].slice(0, 3), date: date.getDate() }
}

/** "today", "yesterday", or "on Thursday" for a day note's key. */
export function whichDay(key, todayKey) {
  const diff = Math.round((dayFromKey(todayKey) - dayFromKey(key)) / DAY)
  if (diff <= 0) return 'today'
  if (diff === 1) return 'yesterday'
  return `on ${WEEKDAYS[dayFromKey(key).getDay()]}`
}

/** "Edited just now", "Edited 3h ago", "Edited yesterday", "Edited Oct 2". */
export function editedLabel(updatedAt, now = Date.now()) {
  const at = Number(updatedAt)
  if (!Number.isFinite(at) || at <= 0) return ''
  const age = now - at
  if (age < 2 * MINUTE) return 'Edited just now'
  if (age < HOUR) return `Edited ${Math.floor(age / MINUTE)}m ago`
  if (age < DAY) return `Edited ${Math.floor(age / HOUR)}h ago`
  if (age < 2 * DAY) return 'Edited yesterday'
  if (age < 7 * DAY) return `Edited ${Math.floor(age / DAY)} days ago`
  const date = new Date(at)
  return `Edited ${MONTHS[date.getMonth()]} ${date.getDate()}`
}

export function resultsLabel(count) {
  if (!count) return ''
  return count === 1 ? '1 result' : `${count} results`
}

/**
 * Boards for the Desk: live (not archived) boards, newest edit first.
 * `pickUp` is the three most recent; `rest` is everything else, pinned first.
 * A board with a waiting result is always picked up.
 */
export function arrangeBoards(boards, ready = {}) {
  const live = (boards || []).filter((board) => !board.archived)
  const newest = [...live].sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
  const waiting = newest.filter((board) => ready[board.surfaceId])
  const pickUp = [...new Set([...waiting, ...newest])].slice(0, 3)
  const picked = new Set(pickUp.map((board) => board.surfaceId))
  const rest = newest
    .filter((board) => !picked.has(board.surfaceId))
    .sort((a, b) => Number(Boolean(b.starred)) - Number(Boolean(a.starred)))
  return { pickUp, rest }
}

const boardSearchCache = new WeakMap()

/** Normalize text for case- and accent-insensitive search matching. */
export function foldSearchText(value) {
  return String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

/** Fold and split a search query into non-empty terms once per input change. */
export function splitSearchWords(query) {
  return foldSearchText(query).split(/\s+/).filter(Boolean)
}

/** Return cached folded search fields for a board object, recomputing only if fields changed. */
export function getFoldedBoardSearch(board) {
  if (!board || typeof board !== 'object') {
    return { foldedTitle: '', foldedLines: [], haystack: '' }
  }
  const cached = boardSearchCache.get(board)
  if (cached && cached.title === board.title && cached.lines === board.lines && cached.words === board.words) {
    return cached
  }
  const foldedTitle = foldSearchText(board.title)
  const foldedLines = (board.lines || []).map(foldSearchText)
  const foldedWords = foldSearchText(board.words)
  const entry = {
    title: board.title,
    lines: board.lines,
    words: board.words,
    foldedTitle,
    foldedLines,
    haystack: [foldedTitle, ...foldedLines, foldedWords].filter(Boolean).join(' '),
  }
  boardSearchCache.set(board, entry)
  return entry
}

/** Match pre-folded query words against a board's cached folded haystack. */
export function matchesFoldedWords(board, words) {
  if (!words?.length) return true
  const { haystack } = getFoldedBoardSearch(board)
  return words.every((word) => haystack.includes(word))
}

/** Case- and accent-insensitive match on a board's name and the text on it. */
export function matchesQuery(board, query) {
  return matchesFoldedWords(board, splitSearchWords(query))
}

/** One or two sentences from a day note's "What you worked on". */
export function summarySentence(items, max = 2) {
  const picked = (items || []).slice(0, max).map((item) => item.trim().replace(/[.;:,]+$/, ''))
  if (!picked.length) return ''
  return picked.map((item) => `${item.charAt(0).toUpperCase()}${item.slice(1)}.`).join(' ')
}

/**
 * "first-run" while the person has fewer boards of their own than the
 * runtime's threshold; "returning" after that, for good once `settled`.
 */
export function deskState(data, settled = false) {
  if (settled || !data || !data.firstRun) return 'returning'
  return 'first-run'
}

export function hasKey(data) {
  return data?.muse === 'ready'
}

/** "1 of 3 boards so far." under the welcome. */
export function startedLine(started = 0, needed = 3) {
  const made = Math.min(Number(started) || 0, needed)
  return `Your Desk fills in as you make boards. ${made} of ${needed} so far.`
}

/**
 * `summarySentence` for note lines that carry links: each item is
 * `[{ text, href? }]`, and the result is one flat list of parts.
 */
export function sentenceParts(items, max = 2) {
  const out = []
  for (const item of (items || []).slice(0, max)) {
    const parts = item.map((part) => ({ ...part })).filter((part) => part.text)
    if (!parts.length) continue
    const first = parts[0]
    first.text = first.text.trimStart()
    first.text = `${first.text.charAt(0).toUpperCase()}${first.text.slice(1)}`
    const last = parts.at(-1)
    last.text = last.text.trimEnd().replace(/[.;:,]+$/, '')
    if (out.length) out.push({ text: ' ' })
    out.push(...parts, { text: '.' })
  }
  return out
}

const RUN_TITLE = 60

function clipTitle(text) {
  const title = String(text || '').trim()
  return title.length > RUN_TITLE ? `${title.slice(0, RUN_TITLE - 1).trimEnd()}…` : title
}

/**
 * One line about what Em finished and nobody has placed yet, as parts:
 * "Em finished [Cabin options] on Team offsite and [Pricing scan] on Inbox."
 * Each link opens the board, where the result waits. Empty when nothing is waiting.
 */
export function emRunParts(readyBoards, boardName = (board) => board.title, max = 2) {
  const runs = []
  for (const board of readyBoards || []) {
    const jobs = board.jobs?.length ? board.jobs : Array.from({ length: board.count || 0 }, () => ({}))
    for (const job of jobs) runs.push({ title: clipTitle(job.title), board: boardName(board), href: board.href })
  }
  if (!runs.length) return []
  const shown = runs.slice(0, max)
  const more = runs.length - shown.length
  const parts = [{ text: 'Em finished ' }]
  shown.forEach((run, index) => {
    if (index) parts.push({ text: index === shown.length - 1 && !more ? ' and ' : ', ' })
    parts.push({ text: run.title || 'a result', href: run.href, label: `Open ${run.board}` })
    parts.push({ text: ` on ${run.board}` })
  })
  if (more) parts.push({ text: ` and ${more} more` })
  parts.push({ text: '.' })
  return parts
}

/** Small, true things A6 can do. One shows at a time until it is tried or dismissed. */
export const TIPS = [
  { id: 'notes-open', text: 'Select a shape and press ⌘J to open it in Notes. Edits show on the board as you type.' },
  { id: 'notes-checkbox', text: 'In Notes, type [ ] at the start of a line to make a checkbox.' },
  { id: 'notes-new-doc', text: 'Press ⇧⌘N to start a new doc on the board you are on.' },
  { id: 'em-toggle', text: 'Press ⌘/ on any board to show or hide Em.' },
  { id: 'em-research', text: 'Ask Em to research something. It keeps working while you do, and the result waits on that board.' },
  { id: 'right-click-notes', text: 'Right-click a shape and choose Open in notes to write about it at length.' },
]

/** The first tip not yet seen, or null when all are done. */
export function nextTip(seen = []) {
  const done = new Set(seen)
  return TIPS.find((tip) => !done.has(tip.id)) || null
}
