import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { displayInboxTitle } from '../lib/home-board.js'
import { canvasFile, vaultPaths } from '../lib/paths.js'
import { parseProductCanvasId } from '../lib/canvas-id.js'
import { listMemory, readJsonl } from '../vault/memory.js'
import { readBoardTitle } from './board-title.js'
import { longDay } from './dream-days.js'
import { previewUserText, readTurnJournal } from './turn-journal.js'
import { shapeText } from './workspace-search.js'

/**
 * One day's chronology for the daily dream, read from files that already exist:
 *
 * - Em conversations on every board that day. Threads (`threads/*.jsonl`) have
 *   no timestamps, so the day's exchanges are found by lining the app-data
 *   turn journal (time + a 160-char preview of each message) up with the
 *   thread. A daily board's thread is that day's by definition, so it is read
 *   whole when the journal is gone (new machine, deleted app-data).
 * - Board changes, as the journal counts them (what the person added or
 *   edited between Em's replies, and the turns where Em changed the board).
 * - The day's daily board (`canvases/daily/YYYY-MM-DD.json`) text.
 * - Things the person asked Em to remember that day (explicit memory rows).
 *
 * Returns the transcript text for the model and counts for the journal.
 */

export const DAY_TRANSCRIPT_CHAR_CAP = 14_000
const USER_CHARS = 700
const EM_CHARS = 450
const BOARD_TEXT_CHARS = 3_000
const BOARD_ITEM_CHARS = 280
export const BOARD_EDIT_TOOL = /^(change_board$|canvas_bash_apply$|create_|update_|delete_|connect_|edit_|transform_|place|pack_|mind_map|execute_canvas_program|process_meeting_notes)/

export function isBoardEditTool(tool) {
  return BOARD_EDIT_TOOL.test(String(tool || ''))
}

function safeThreadName(surfaceId) {
  return String(surfaceId || 'home').replace(/[^a-zA-Z0-9._:-]/g, '_')
}

function clip(text, max) {
  const compact = String(text || '').replace(/\s+/g, ' ').trim()
  return compact.length > max ? `${compact.slice(0, max)}…` : compact
}

function messageText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join(' ')
  return ''
}

export function boardLabel(surfaceId, homeTitle) {
  if (surfaceId === 'home') return displayInboxTitle(homeTitle)
  if (String(surfaceId).startsWith('daily-')) return `Daily board ${surfaceId.slice(6)}`
  if (String(surfaceId).startsWith('project-')) return `Project board "${surfaceId.slice(8)}"`
  return `Board "${surfaceId}"`
}

async function resolveHomeTitle(vaultRoot, surfaces, ctx) {
  if (!surfaces.includes('home')) return null
  return readBoardTitle(vaultRoot, 'home', ctx).catch(() => null)
}

/**
 * Line journal rows (all days, one board, oldest first) up with the thread's
 * user messages, newest first, so repeated short messages ("hi") land on the
 * right turn. Returns Map(rowIndex → messageIndex).
 */
export function alignRowsToThread(rows, messages) {
  const matched = new Map()
  let cursor = messages.length
  for (let r = rows.length - 1; r >= 0; r -= 1) {
    const preview = rows[r].userPreview
    if (!preview) continue
    for (let m = cursor - 1; m >= 0; m -= 1) {
      if (messages[m].role === 'user' && previewUserText(messageText(messages[m].content)) === preview) {
        matched.set(r, m)
        cursor = m
        break
      }
    }
  }
  return matched
}

function exchangeAt(messages, index) {
  const user = messages[index]
  const next = messages[index + 1]
  return {
    user: messageText(user?.content),
    em: next?.role === 'assistant' ? messageText(next.content) : '',
  }
}

async function readThread(vaultRoot, surfaceId) {
  const file = join(vaultPaths(vaultRoot).threads, `${safeThreadName(surfaceId)}.jsonl`)
  if (!existsSync(file)) return []
  return (await readJsonl(file)).filter((row) => row.role === 'user' || row.role === 'assistant')
}

async function dailyBoardTexts(vaultRoot, day) {
  const { kind, id } = parseProductCanvasId(`daily-${day}`)
  const file = canvasFile(vaultRoot, kind, id)
  if (!existsSync(file)) return []
  let doc
  try { doc = JSON.parse(await readFile(file, 'utf8')) } catch { return [] }
  const shapes = Array.isArray(doc.shapes) ? doc.shapes : Object.values(doc.shapes || {})
  return shapes.map(shapeText).filter(Boolean).map((text) => clip(text, BOARD_ITEM_CHARS))
}

function sum(rows, pick) {
  return rows.reduce((total, row) => total + (Number(pick(row)) || 0), 0)
}

function describeChanges(rows) {
  const notes = rows.map((row) => row.boardNote).filter(Boolean)
  const added = sum(notes, (n) => n.added)
  const edited = sum(notes, (n) => n.edited)
  const removed = sum(notes, (n) => n.removed)
  const moved = sum(notes, (n) => n.moved)
  const emTurns = rows.filter((row) => (row.tools || []).some(isBoardEditTool)).length
  const parts = [
    added && `you added ${added}`,
    edited && `edited ${edited}`,
    removed && `removed ${removed}`,
    moved && `moved ${moved}`,
  ].filter(Boolean)
  const person = parts.length ? `${parts.join(', ')} item(s) between Em's replies` : null
  const em = emTurns ? `Em changed the board in ${emTurns} turn(s)` : null
  return { text: [person, em].filter(Boolean).join('; '), changes: added + edited + removed + moved + emTurns }
}

/**
 * @returns {Promise<{ day, empty: boolean, text: string, counts: { chats, boards, boardChanges, boardItems, remembered, sources, chars } }>}
 */
export async function gatherDay({ vaultRoot, ctx = {}, day, timeZone, localDayOf, journal = null }) {
  const rows = journal || await readTurnJournal(vaultRoot, ctx).catch(() => [])
  const turnRows = rows.filter((row) => !row.kind && row.at)
  const bySurface = new Map()
  for (const row of turnRows) {
    const surface = String(row.surfaceId || 'home')
    if (!bySurface.has(surface)) bySurface.set(surface, [])
    bySurface.get(surface).push({ ...row, day: localDayOf(new Date(row.at)) })
  }

  const dailySurface = `daily-${day}`
  const surfaces = [...bySurface.entries()]
    .filter(([, list]) => list.some((row) => row.day === day))
    .map(([surface]) => surface)
  if (!surfaces.includes(dailySurface)) surfaces.push(dailySurface)

  const homeTitle = await resolveHomeTitle(vaultRoot, surfaces, ctx)
  const sections = []
  let chats = 0
  let boards = 0
  let boardChanges = 0
  for (const surface of surfaces) {
    const messages = await readThread(vaultRoot, surface)
    const allRows = bySurface.get(surface) || []
    const dayRows = allRows.filter((row) => row.day === day)
    let exchanges = []
    if (dayRows.length) {
      const aligned = alignRowsToThread(allRows, messages)
      exchanges = allRows
        .map((row, index) => (row.day === day && aligned.has(index) ? exchangeAt(messages, aligned.get(index)) : null))
        .filter(Boolean)
    } else if (surface === dailySurface && !allRows.length) {
      // No journal for this board (new machine or deleted app-data): the daily board's thread is the day.
      for (let i = 0; i < messages.length; i += 1) {
        if (messages[i].role === 'user') exchanges.push(exchangeAt(messages, i))
      }
    }
    const changes = describeChanges(dayRows)
    if (!exchanges.length && !changes.changes) continue
    boards += 1
    chats += exchanges.length
    boardChanges += changes.changes
    const head = [`### ${boardLabel(surface, homeTitle)} [board: ${surface}]`, exchanges.length ? `${exchanges.length} exchange(s) with Em` : null, changes.text || null]
      .filter(Boolean).join(' — ')
    const lines = exchanges.map(({ user, em }) => [
      `You: ${clip(user, USER_CHARS)}`,
      em ? `Em: ${clip(em, EM_CHARS)}` : null,
    ].filter(Boolean).join('\n'))
    sections.push([head, ...lines].join('\n'))
  }

  const boardItems = await dailyBoardTexts(vaultRoot, day)
  if (boardItems.length) {
    const kept = []
    let used = 0
    for (const item of boardItems) {
      if (used + item.length > BOARD_TEXT_CHARS) break
      kept.push(`- ${item}`)
      used += item.length
    }
    const more = boardItems.length - kept.length
    sections.push([`### What is written on the daily board for ${day} (${boardItems.length} item(s))`, ...kept, more ? `- … ${more} more` : null].filter(Boolean).join('\n'))
  }

  const facts = await listMemory(vaultRoot, 'facts').catch(() => [])
  const remembered = facts.filter((fact) => {
    const source = String(fact.source || 'user')
    if (!['user', 'explicit_tool'].includes(source)) return false
    const created = Date.parse(fact.createdAt || '')
    return Number.isFinite(created) && localDayOf(new Date(created)) === day
  })
  if (remembered.length) {
    sections.push(['### Asked Em to remember that day', ...remembered.map((fact) => `- ${fact.type ? `(${fact.type}) ` : ''}${clip(fact.content ?? fact.text, 300)}`)].join('\n'))
  }

  const empty = chats === 0 && boardItems.length === 0 && remembered.length === 0
  let text = [`Day: ${longDay(day)} (${timeZone})`, ...sections].join('\n\n')
  if (text.length > DAY_TRANSCRIPT_CHAR_CAP) text = `${text.slice(0, DAY_TRANSCRIPT_CHAR_CAP)}\n… (rest of the day cut for length)`
  const sources = chats + (boardItems.length ? 1 : 0) + remembered.length
  return {
    day,
    empty,
    text,
    counts: { chats, boards, boardChanges, boardItems: boardItems.length, remembered: remembered.length, sources, chars: text.length },
  }
}
