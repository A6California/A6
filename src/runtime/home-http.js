/**
 * Home (the Desk): one read that gives the landing page everything it shows.
 *
 *   GET /api/home?today=YYYY-MM-DD
 *
 * Boards with a small picture of each (shapes pruned for a thumbnail), the
 * last seven days with Em's overnight note for each, and "where you left off"
 * from the newest day note, with the boards it names as links, and the name
 * the person gave in Settings. Also whether this is still a first run and
 * whether a model key is set (never the key). No model call, no writes.
 * `today` comes from the browser so the strip matches the sidebar calendar.
 */
import { readFile, stat } from 'node:fs/promises'
import { ensureHomeBoardTitle, listVaultBoards } from '../storage/store.js'
import { canvasFile } from '../lib/paths.js'
import { DEFAULT_HOME_TITLE } from '../lib/home-board.js'
import { noteSections, readDreamNote } from '../vault/dream-notes.js'
import { WELCOME_ID } from '../vault/welcome-board.js'
import { loadProfile } from '../storage/profile.js'
import { shapeText } from './workspace-search.js'
import { loadModelKeys, emStatus } from './keys.js'

export const HOME_DAYS = 7
/** Boards of your own before the Desk drops its welcome: one full "Pick up" row. */
export const FIRST_RUN_BOARDS = 3
export const MAX_PICTURE_BOARDS = 24
export const MAX_PICTURE_SHAPES = 80
const MAX_POINTS = 120
const MAX_TEXT = 280
const MAX_LINE = 90
const MAX_WORDS = 4000
const MAX_BOARD_BYTES = 4 * 1024 * 1024
const MAX_PICTURE_CACHE_ENTRIES = 500
const BOARD_READ_CONCURRENCY = 16
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const TEXT_PROPS = ['content', 'htmlContent', 'text', 'label', 'title', 'caption', 'description']
const boardPictureCache = new Map()

/** Reset the cached board picture summaries (used in tests). */
export function clearBoardPictureCache() {
  boardPictureCache.clear()
}

function setCachedPicture(file, entry) {
  if (boardPictureCache.has(file)) boardPictureCache.delete(file)
  boardPictureCache.set(file, entry)
  if (boardPictureCache.size > MAX_PICTURE_CACHE_ENTRIES) {
    const oldest = boardPictureCache.keys().next().value
    if (oldest !== undefined) boardPictureCache.delete(oldest)
  }
}

async function maybeEnsureHomeTitle(vaultRoot, ctx) {
  if (ctx?.homeTitleEnsured === true) return
  await ensureHomeBoardTitle(vaultRoot, ctx).catch(() => null)
}

async function mapConcurrent(items, limit, fn) {
  if (!items.length) return []
  const results = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await fn(items[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

function plain(value) {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
}

function clip(text, max) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

function thinPoints(points) {
  if (!Array.isArray(points) || points.length <= MAX_POINTS) return points
  const step = points.length / MAX_POINTS
  const out = []
  for (let i = 0; i < MAX_POINTS; i += 1) out.push(points[Math.floor(i * step)])
  out.push(points[points.length - 1])
  return out
}

/** One shape, small enough for a thumbnail: text as short plain text, ink thinned. */
export function pictureShape(shape) {
  const props = { ...(shape.props || {}) }
  for (const key of TEXT_PROPS) {
    if (typeof props[key] === 'string') props[key] = clip(plain(props[key]), MAX_TEXT)
  }
  delete props.htmlContent
  if (props.points) props.points = thinPoints(props.points)
  return {
    id: shape.id,
    type: shape.type,
    x: Number(shape.x) || 0,
    y: Number(shape.y) || 0,
    w: Number(shape.w) || 0,
    h: Number(shape.h) || 0,
    rotation: Number(shape.rotation) || 0,
    zIndex: shape.zIndex ?? 0,
    parentId: shape.parentId ?? null,
    props,
  }
}

function shapesOf(document) {
  return Array.isArray(document?.shapes) ? document.shapes : Object.values(document?.shapes || {})
}

function onFirstPage(document, shape) {
  const page = document?.currentPageId || document?.pages?.[0]?.id
  return !page || !shape.pageId || shape.pageId === page
}

/** Top-left first, the way a person reads a board. */
function readingOrder(a, b) {
  return (Number(a.y) || 0) - (Number(b.y) || 0) || (Number(a.x) || 0) - (Number(b.x) || 0)
}

/** One line that names a shape: a doc by its title or first line, anything else by its text. */
function lineOf(shape) {
  const props = shape.props || {}
  if (shape.type === 'document') {
    const title = String(props.title || '').trim()
    if (title && title !== 'Untitled') return title
    return plain(props.content || props.htmlContent).split('\n').find(Boolean) || ''
  }
  return shapeText(shape)
}

/**
 * The picture and a few lines of text for one board document.
 * Frames and connectors stay; otherwise the largest shapes win.
 */
export function boardPicture(document) {
  const all = shapesOf(document).filter((shape) => shape && shape.type && onFirstPage(document, shape))
  const area = (s) => (Number(s.w) || 0) * (Number(s.h) || 0)
  const keep = [...all]
    .sort((a, b) => area(b) - area(a))
    .slice(0, MAX_PICTURE_SHAPES)
  const ids = new Set(keep.map((s) => s.id))
  // An arrow bound to a shape we dropped would draw to nowhere.
  const shapes = keep
    .filter((s) => s.type !== 'arrow' || [s.props?.startBinding, s.props?.endBinding].every((b) => !b?.shapeId || ids.has(b.shapeId)))
    .map(pictureShape)
  const read = all.filter((shape) => shape.type !== 'frame').sort(readingOrder)
  const lines = read.map((shape) => clip(lineOf(shape), MAX_LINE)).filter(Boolean)
  return {
    shapes,
    shapeCount: all.length,
    lines: [...new Set(lines)].slice(0, 3),
    words: clip([...new Set(read.map(shapeText).filter(Boolean))].join(' '), MAX_WORDS),
    images: all.filter((shape) => shape.type === 'image').length,
  }
}

async function readBoardSummary(file, existingStat = null) {
  const info = existingStat || await stat(file).catch(() => null)
  if (!info || info.size > MAX_BOARD_BYTES) {
    boardPictureCache.delete(file)
    return null
  }
  const cached = boardPictureCache.get(file)
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
    return cached
  }
  try {
    const document = JSON.parse(await readFile(file, 'utf8'))
    const entry = {
      mtimeMs: info.mtimeMs,
      size: info.size,
      picture: boardPicture(document),
      totalShapes: shapesOf(document).length,
    }
    setCachedPicture(file, entry)
    return entry
  } catch {
    boardPictureCache.delete(file)
    return null
  }
}

function shiftDay(day, delta) {
  const [y, m, d] = day.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d + delta))
  return date.toISOString().slice(0, 10)
}

const MD_LINK = /\[([^\]]+)\]\(([^)]*)\)/g
const BOARD_PATH = /^\/(project\/[^/?#]+|canvas\/\d{4}-\d{2}-\d{2}|home)$/

/** `[text](url)` → `text`, and drop a trailing "· Fri 9" style day tag. */
function noteLine(line) {
  return String(line || '')
    .replace(MD_LINK, '$1')
    .replace(/\*\*|__/g, '')
    .trim()
}

/** An A6 link Em wrote in a note, as an in-app path. Web links stay text. */
function boardPath(url) {
  try {
    const parsed = new URL(url, 'http://127.0.0.1')
    if (!['127.0.0.1', 'localhost'].includes(parsed.hostname)) return null
    return BOARD_PATH.test(parsed.pathname) ? parsed.pathname : null
  } catch {
    return null
  }
}

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Boards a note line may name: titled project boards, longest title first. */
export function linkableBoards(boards) {
  return (boards || [])
    .filter((board) => board.kind === 'project' && !board.archived)
    .map((board) => ({ title: String(board.title || '').trim(), href: board.href }))
    .filter((board) => board.title.length >= 3 && !/^untitled/i.test(board.title))
    .sort((a, b) => b.title.length - a.title.length)
    .map((board) => ({ ...board, re: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(board.title)}(?![\\p{L}\\p{N}])`, 'iu') }))
}

/** Plain text split where it names a board: `[{ text }, { text, href }, …]`. */
function nameBoards(text, boards, used) {
  let best = null
  for (const board of boards) {
    if (used.has(board.href)) continue
    const match = board.re.exec(text)
    if (match && (!best || match.index < best.index)) best = { index: match.index, text: match[0], href: board.href }
  }
  if (!best) return text ? [{ text }] : []
  used.add(best.href)
  return [
    ...(best.index ? [{ text: text.slice(0, best.index) }] : []),
    { text: best.text, href: best.href },
    ...nameBoards(text.slice(best.index + best.text.length), boards, used),
  ]
}

/**
 * One note line as parts the Desk can render with links: the A6 links Em
 * wrote, plus the first mention of each board by name.
 */
export function noteParts(line, boards = []) {
  const raw = String(line || '').replace(/\*\*|__/g, '').trim()
  const parts = []
  const used = new Set()
  let at = 0
  for (const match of raw.matchAll(MD_LINK)) {
    parts.push(...nameBoards(raw.slice(at, match.index), boards, used))
    const href = boardPath(match[2])
    if (href) used.add(href)
    parts.push(href ? { text: match[1], href } : { text: match[1] })
    at = match.index + match[0].length
  }
  parts.push(...nameBoards(raw.slice(at), boards, used))
  return parts
}

/** The parts of a day note the Desk shows. Null when there is no note. */
export function dayNoteSummary(note, boards = null) {
  if (!note?.body) return null
  const sections = noteSections(note.body)
  const lines = (key) => (sections.get(key) || []).filter((line) => noteLine(line))
  const pick = (key) => lines(key).map(noteLine)
  const workedOn = pick('what you worked on')
  const openThreads = pick('open threads / follow-ups')
  const decisions = pick('decisions')
  if (!workedOn.length && !openThreads.length && !decisions.length) return null
  const summary = { workedOn, openThreads, decisions, edited: Boolean(note.edited) }
  if (boards) {
    summary.workedOnParts = lines('what you worked on').map((line) => noteParts(line, boards))
    summary.openThreadParts = lines('open threads / follow-ups').map((line) => noteParts(line, boards))
  }
  return summary
}

function boardFile(vaultRoot, row) {
  return canvasFile(vaultRoot, row.kind, row.kind === 'home' ? 'home' : row.id)
}

/** Last edit is the board file's own time (null when it was never saved). */
export async function editedAt(vaultRoot, row) {
  const info = await stat(boardFile(vaultRoot, row)).catch(() => null)
  return info ? Math.round(info.mtimeMs) : null
}

/**
 * Every live board's name and text, newest edit first: what the ⌘K switcher
 * matches on. The Desk's lines and words without the pictures.
 */
export async function buildBoardIndex(vaultRoot, { ctx = {} } = {}) {
  await maybeEnsureHomeTitle(vaultRoot, ctx)
  const rows = (await listVaultBoards(vaultRoot, ctx)).filter((row) => row.kind !== 'daily' && !row.archived)
  const boards = await mapConcurrent(rows, BOARD_READ_CONCURRENCY, async (row) => {
    const summary = await readBoardSummary(boardFile(vaultRoot, row))
    const { lines = [], words = '' } = summary ? summary.picture : {}
    return {
      surfaceId: row.canvasId,
      kind: row.kind,
      id: row.id,
      title: row.title,
      href: row.href,
      starred: row.starred,
      updatedAt: summary ? Math.round(summary.mtimeMs) : null,
      lines,
      words,
    }
  })
  if (!boards.some((board) => board.kind === 'home')) {
    boards.push({ surfaceId: 'home', kind: 'home', id: 'home', title: DEFAULT_HOME_TITLE, href: '/home', starred: false, updatedAt: null, lines: [], words: '' })
  }
  boards.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
  return { boards }
}

function toHomeBoardRecord(row, info) {
  return {
    surfaceId: row.canvasId,
    kind: row.kind,
    id: row.id,
    title: row.title,
    href: row.href,
    starred: row.starred,
    archived: row.archived,
    updatedAt: info ? Math.round(info.mtimeMs) : null,
    createdAt: row.createdAt ?? null,
  }
}

function applyBoardPictureSummary(board, summary, pictured) {
  if (!summary) return pictured
  // Every board gets its lines and words (search finds text anywhere on any
  // board); only the newest get the picture, which is most of the payload.
  // Archived boards show their lines behind "Show archived", never a picture.
  const { shapes, ...rest } = summary.picture
  Object.assign(board, rest)
  if (board.archived) {
    delete board.words
    return pictured
  }
  if (pictured < MAX_PICTURE_BOARDS) {
    board.shapes = shapes
    return pictured + 1
  }
  return pictured
}

async function loadHomeBoards(vaultRoot, rows) {
  // Last edit is the board file's own time. The index is rebuilt on every
  // launch and stamps every row with that moment, so its time is not an edit.
  const projectRows = rows.filter((row) => row.kind !== 'daily')
  const entries = await mapConcurrent(projectRows, BOARD_READ_CONCURRENCY, async (row) => {
    const file = boardFile(vaultRoot, row)
    const info = await stat(file).catch(() => null)
    return { board: toHomeBoardRecord(row, info), file, info }
  })
  // The Inbox is always there: Em places finished work on it before it has ever been saved.
  if (!entries.some(({ board }) => board.kind === 'home')) {
    entries.push({
      board: { surfaceId: 'home', kind: 'home', id: 'home', title: DEFAULT_HOME_TITLE, href: '/home', starred: false, archived: false, updatedAt: null, createdAt: null },
      file: null,
      info: null,
    })
  }
  entries.sort((a, b) => (Number(b.board.updatedAt) || 0) - (Number(a.board.updatedAt) || 0))

  const summaries = await mapConcurrent(entries, BOARD_READ_CONCURRENCY, ({ file, info }) => (
    file && info ? readBoardSummary(file, info) : null
  ))
  let pictured = 0
  return entries.map(({ board }, index) => {
    pictured = applyBoardPictureSummary(board, summaries[index], pictured)
    return board
  })
}

async function loadHomeDays(vaultRoot, day, dailyRows) {
  const keys = Array.from({ length: HOME_DAYS }, (_, idx) => shiftDay(day, -(HOME_DAYS - 1 - idx)))
  const loaded = await Promise.all(keys.map(async (key, idx) => {
    const [summary, raw] = await Promise.all([
      dailyRows.has(key) ? readBoardSummary(canvasFile(vaultRoot, 'daily', key)) : Promise.resolve(null),
      readDreamNote(vaultRoot, key).catch(() => null),
    ])
    const entry = { day: key, href: `/canvas/${key}`, surfaceId: `daily-${key}`, today: idx === HOME_DAYS - 1, hasBoard: false }
    if (summary?.picture?.shapeCount) {
      const { words: _words, ...picture } = summary.picture
      Object.assign(entry, picture, { hasBoard: true })
    }
    entry.note = dayNoteSummary(raw)
    return [key, entry, raw]
  }))
  return {
    days: loaded.map(([, entry]) => entry),
    notes: new Map(loaded.map(([key, , raw]) => [key, raw])),
  }
}

export async function buildHome(vaultRoot, { today, ctx = {} } = {}) {
  const day = DAY_RE.test(String(today || '')) ? today : new Date().toISOString().slice(0, 10)
  await maybeEnsureHomeTitle(vaultRoot, ctx)
  const rows = await listVaultBoards(vaultRoot, ctx)
  const dailyRows = new Map(rows.filter((row) => row.kind === 'daily').map((row) => [row.id, row]))

  const [boards, { days, notes }, keys, profile] = await Promise.all([
    loadHomeBoards(vaultRoot, rows),
    loadHomeDays(vaultRoot, day, dailyRows),
    loadModelKeys(vaultRoot, ctx).catch(() => ({})),
    loadProfile(vaultRoot).catch(() => null),
  ])

  // Where you left off: the newest day note in the strip (today's is written overnight).
  const latest = [...days].reverse().find((entry) => entry.note)
  const summary = latest ? { day: latest.day, ...dayNoteSummary(notes.get(latest.day), linkableBoards(boards)) } : null
  const started = await countOwnBoards(vaultRoot, { boards, days, dailyRows })
  const welcome = boards.find((board) => board.kind === 'project' && board.id === WELCOME_ID && !board.archived)

  return {
    today: day,
    you: { name: profile?.customName ? profile.name : '' },
    boards,
    days,
    summary,
    muse: emStatus(keys),
    started,
    firstRun: started < FIRST_RUN_BOARDS,
    firstRunBoards: FIRST_RUN_BOARDS,
    welcomeHref: welcome ? welcome.href : null,
  }
}

/**
 * Boards the person has put something on, not counting the Welcome board.
 * Stops at FIRST_RUN_BOARDS so a vault with years of day boards reads only a few.
 */
async function countOwnBoards(vaultRoot, { boards, days, dailyRows }) {
  let count = boards.filter((board) => !board.archived && board.shapeCount > 0 && !(board.kind === 'project' && board.id === WELCOME_ID)).length
  count += days.filter((entry) => entry.hasBoard).length
  const inStrip = new Set(days.map((entry) => entry.day))
  for (const key of dailyRows.keys()) {
    if (count >= FIRST_RUN_BOARDS) break
    if (inStrip.has(key)) continue
    const summary = await readBoardSummary(canvasFile(vaultRoot, 'daily', key))
    if (summary && summary.totalShapes > 0) count += 1
  }
  return Math.min(count, FIRST_RUN_BOARDS)
}

export async function handleHomeApi(req, res, vaultRoot, ctx) {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (req.method !== 'GET') return false
  if (url.pathname === '/api/boards/index') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(await buildBoardIndex(vaultRoot, { ctx })))
    return true
  }
  if (url.pathname !== '/api/home') return false
  const body = await buildHome(vaultRoot, { today: url.searchParams.get('today'), ctx })
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
  return true
}
