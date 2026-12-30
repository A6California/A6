/**
 * "Elsewhere": which other boards the person touched recently, with a few
 * lines of what is on them. Facts for Em, not tasks. Read from vault files
 * (file times and saved text), so it costs a few small reads and no model.
 *
 * Jev decides per turn whether Em gets it (jevAllowsElsewhere); this module
 * only builds the note.
 */
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { displayInboxTitle } from '../lib/home-board.js'
import { productCanvasId } from '../storage/store.js'
import { boardFiles, shapeText } from './workspace-search.js'
import { boardLabel } from './dream-sources.js'
import { localDateKey, readMessages } from './conversation-read.js'
import { vaultPaths } from '../lib/paths.js'

export const ELSEWHERE_WINDOW_HOURS = 72
const MAX_BOARDS = 3
const MAX_LINES = 3
const MAX_LINE_CHARS = 70
const MAX_BOARD_BYTES = 2 * 1024 * 1024
const HOUR_MS = 60 * 60 * 1000
const YESTERDAY_LINES = 3
// Long enough to keep a whole thought: at 140 the cut fell in the middle of what was wrong.
const YESTERDAY_LINE_CHARS = 400
// Words that point back to yesterday. Only then does the peek come along, so
// small talk on a new day does not keep pulling yesterday back up.
const POINTS_TO_YESTERDAY = /\b(yesterday|last night|slept on|where (we|i) left off|where were we|i går|igår)\b/i

export function pointsToYesterday(message) {
  return POINTS_TO_YESTERDAY.test(String(message || ''))
}

/** 5 min → "just now", 3 h → "3h ago", 30 h → "yesterday", 50 h → "2 days ago". */
export function editedAgo(ms) {
  if (ms < HOUR_MS) return 'just now'
  if (ms < 24 * HOUR_MS) return `${Math.floor(ms / HOUR_MS)}h ago`
  if (ms < 48 * HOUR_MS) return 'yesterday'
  return `${Math.floor(ms / (24 * HOUR_MS))} days ago`
}

function shapesOf(document) {
  return Array.isArray(document?.shapes) ? document.shapes : Object.values(document?.shapes || {})
}

function clip(text, max = MAX_LINE_CHARS) {
  const flat = String(text).replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

/**
 * What yesterday's daily-board chat held, so a passing "yesterday" has its
 * context at hand (Em Policy P2: curious when it is cheap). Their own words,
 * one per line and long enough to keep the thought. Work done by voice saves
 * only Em's row, so a day with none of their words gives hers, named as hers.
 * Only when their message points back to yesterday; one small file read; []
 * when there is no chat or this is it.
 */
export async function describeYesterdayChat({ message, ...where } = {}) {
  return pointsToYesterday(message) ? readYesterdayChat(where) : []
}

async function readYesterdayChat({ vaultRoot, surfaceId, now = new Date() }) {
  const today = now instanceof Date ? now : new Date(Number(now))
  const day = localDateKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1))
  if (`daily-${day}` === surfaceId) return []
  const file = join(vaultPaths(vaultRoot).threads, `daily-${day}.jsonl`)
  const info = await stat(file).catch(() => null)
  if (!info) return []
  const { messages } = await readMessages(file, info.size)
  const theirs = messages.filter((message) => message.role === 'user')
  const lead = theirs.length ? 'what they told you in' : 'what you told them in'
  const rows = (theirs.length ? theirs : messages).slice(-YESTERDAY_LINES)
  if (!rows.length) return []
  return [
    `  • Yesterday (${day}), ${lead} the daily board chat:`,
    ...rows.map((message) => `    "${clip(message.content, YESTERDAY_LINE_CHARS)}"`),
  ]
}

/** Top-left first, the way a person reads a board. */
function readingOrder(a, b) {
  return (Number(a.y) || 0) - (Number(b.y) || 0) || (Number(a.x) || 0) - (Number(b.x) || 0)
}

function boardName(document, surfaceId) {
  if (surfaceId === 'home') return displayInboxTitle(document?.title)
  const title = String(document?.title || '').trim()
  return title || boardLabel(surfaceId)
}

/**
 * Up to three other boards edited in the last 72 hours, newest first.
 * Returns { text, counts } where text is '' when nothing qualifies.
 */
export async function describeElsewhere({ vaultRoot, surfaceId, message, now = new Date(), windowHours = ELSEWHERE_WINDOW_HOURS } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now)
  const files = await boardFiles(vaultRoot).catch(() => [])
  const recent = []
  for (const board of files) {
    const id = productCanvasId(board.kind, board.id)
    if (id === surfaceId) continue
    const info = await stat(board.file).catch(() => null)
    if (!info || info.size > MAX_BOARD_BYTES) continue
    const age = nowMs - info.mtimeMs
    if (age < 0 || age > windowHours * HOUR_MS) continue
    recent.push({ ...board, surfaceId: id, age })
  }
  recent.sort((a, b) => a.age - b.age)

  const lines = []
  let items = 0
  for (const board of recent.slice(0, MAX_BOARDS)) {
    let document
    try {
      document = JSON.parse(await readFile(board.file, 'utf8'))
    } catch {
      continue
    }
    const texts = shapesOf(document)
      .filter((shape) => shapeText(shape))
      .sort(readingOrder)
      .map((shape) => clip(shapeText(shape)))
    if (!texts.length) continue
    items += texts.length
    const sample = texts.slice(0, MAX_LINES).map((text) => `"${text}"`).join(' · ')
    const more = texts.length > MAX_LINES ? ` (+${texts.length - MAX_LINES} more)` : ''
    lines.push(`  • ${boardName(document, board.surfaceId)}, edited ${editedAgo(board.age)}: ${sample}${more}`)
  }
  const yesterday = await describeYesterdayChat({ vaultRoot, surfaceId, message, now: nowMs }).catch(() => [])
  return elsewhereNote(lines, items, yesterday)
}

function elsewhereNote(lines, items, yesterday) {
  if (!lines.length && !yesterday.length) return { text: '', counts: { boards: 0, items: 0 } }
  return {
    text: ['[ELSEWHERE: other boards they touched recently. Facts, not tasks.]', ...lines, ...yesterday].join('\n'),
    counts: { boards: lines.length, items, ...(yesterday.length ? { yesterday: yesterday.length - 1 } : {}) },
  }
}

/** The note goes ahead of the message, like the selection block. */
export function applyElsewhereToUserMessage(userMessage, note) {
  const text = String(userMessage || '')
  if (!note) return text
  return `${note}\n\n${text}`
}
