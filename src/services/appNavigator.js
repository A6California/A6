/**
 * Centralized end-to-end A6 navigation bridge for Voice Em: moves between
 * Home Desk, Inbox, Daily/Project boards, Notes, and Settings, and discovers
 * places without yanking the user unasked.
 */
import { useCanvasStore } from '../canvas-engine/core/store.js'
import { JOURNAL_TITLE, isJournal, shapeTitle, writtenKind } from '../canvas-engine/utils/writtenShapes.js'
import { SETTINGS, SETTINGS_PAGES } from '../settings/registry.js'
import { formatDateKey, parseDateKey, todayDateKey } from '../utils/dateUtils.js'
import { whenBoardOpen } from './emTurnBoard.js'
import { notesPane, useNotesPane } from './notesPane.js'

const NAVIGATE_READY_TIMEOUT_MS = 4000
const MAX_RESULTS_PER_BUCKET = 8

const RELATIVE_DAY_OFFSETS = Object.freeze({
  today: 0,
  yesterday: -1,
  tomorrow: 1,
})

const WEEKDAY_INDEX = Object.freeze({
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
})

let controls = {
  navigate: null,
  setEmOpen: null,
  setSidebarVisible: null,
  openSettings: null,
  closeSettings: null,
  openSwitcher: null,
  closeSwitcher: null,
  getState: null,
}

/** Register live React Router & shell overlay callbacks from AppLayout. */
export function registerAppNavigator(next = {}) {
  controls = {
    navigate: next.navigate || null,
    setEmOpen: next.setEmOpen || null,
    setSidebarVisible: next.setSidebarVisible || null,
    openSettings: next.openSettings || null,
    closeSettings: next.closeSettings || null,
    openSwitcher: next.openSwitcher || null,
    closeSwitcher: next.closeSwitcher || null,
    getState: next.getState || null,
  }
}

/** Return the registered shell navigation callbacks (primarily for tools & tests). */
export function getAppNavigator() {
  return controls
}

/** Describe the current A6 route location cleanly for runtime & UI. */
export function describeAppLocation(pathname = '/') {
  const path = String(pathname || '/') || '/'
  if (path === '/') return { kind: 'desk', surfaceId: '', pathname: '/' }
  if (path === '/home') return { kind: 'inbox', surfaceId: 'home', pathname: '/home' }
  const daily = path.match(/^\/canvas\/([^/]+)$/)
  if (daily) return { kind: 'daily', date: daily[1], surfaceId: `daily-${daily[1]}`, pathname: path }
  const project = path.match(/^\/project\/([^/]+)$/)
  if (project) return { kind: 'project', id: project[1], surfaceId: `project-${project[1]}`, pathname: path }
  return { kind: 'other', surfaceId: '', pathname: path }
}

function addLocalDays(now, offsetDays) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays)
  return formatDateKey(d.getFullYear(), d.getMonth(), d.getDate())
}

function isValidIsoDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false
  const { year, month, day } = parseDateKey(text)
  const check = new Date(year, month, day)
  return check.getFullYear() === year && check.getMonth() === month && check.getDate() === day
}

/** Parse ISO dates, today/yesterday/tomorrow, or weekday names into YYYY-MM-DD. */
export function parseNaturalDate(raw, now = new Date()) {
  const clean = String(raw || '').trim().toLowerCase()
  if (!clean) return null
  if (isValidIsoDate(clean)) return clean
  if (Object.hasOwn(RELATIVE_DAY_OFFSETS, clean)) return addLocalDays(now, RELATIVE_DAY_OFFSETS[clean])

  const lastPrefixed = clean.startsWith('last ')
  const word = clean.replace(/^(?:last|this)\s+/, '')
  if (!Object.hasOwn(WEEKDAY_INDEX, word)) return null
  const targetDow = WEEKDAY_INDEX[word]
  const diff = (now.getDay() - targetDow + 7) % 7
  const offset = diff === 0 && lastPrefixed ? -7 : -diff
  return addLocalDays(now, offset)
}

function queryTokens(query) {
  return String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean)
}

function matchesTokens(tokens, fields) {
  if (!tokens.length) return true
  const haystack = fields.filter(Boolean).join(' ').toLowerCase()
  return tokens.every((tok) => haystack.includes(tok))
}

async function fetchJsonSafe(fetchImpl, url) {
  if (typeof fetchImpl !== 'function') return null
  try {
    const res = await fetchImpl(url)
    return res?.ok ? await res.json() : null
  } catch {
    return null
  }
}

function collectBoardNotes(canvasContext, tokens) {
  const raw = canvasContext?.shapes || Object.values(useCanvasStore.getState().shapes || {})
  const list = Array.isArray(raw) ? raw : Object.values(raw || {})
  const items = list
    .filter((s) => s && writtenKind(s))
    .map((s) => ({
      id: s.id,
      kind: isJournal(s) ? 'journal' : writtenKind(s),
      title: isJournal(s) ? JOURNAL_TITLE : (shapeTitle(s) || 'Untitled note'),
    }))
  if (!items.some((i) => i.kind === 'journal')) {
    items.unshift({ id: 'journal', kind: 'journal', title: JOURNAL_TITLE })
  }
  return items.filter((item) => matchesTokens(tokens, [item.title, item.kind])).slice(0, MAX_RESULTS_PER_BUCKET)
}

const PUBLIC_SETTINGS_PAGES = SETTINGS_PAGES.filter((p) => p.when !== 'adminDev')
const PUBLIC_SETTINGS_PAGE_IDS = new Set(PUBLIC_SETTINGS_PAGES.map((p) => p.id))
const PUBLIC_SETTINGS = SETTINGS.filter((s) => PUBLIC_SETTINGS_PAGE_IDS.has(s.page))

function searchSettingsEntries(tokens) {
  const entries = [
    ...PUBLIC_SETTINGS_PAGES.map((p) => ({ id: p.id, kind: 'page', label: p.label, section: 'Settings page', keywords: [] })),
    ...PUBLIC_SETTINGS.map((s) => ({ id: s.id, kind: 'setting', label: s.label, section: s.section, description: s.description, keywords: s.keywords || [] })),
  ]
  return entries
    .filter((e) => matchesTokens(tokens, [e.id, e.label, e.section, e.description, ...(e.keywords || [])]))
    .slice(0, MAX_RESULTS_PER_BUCKET)
    .map(({ id, kind, label, section }) => ({ id, kind, label, section }))
}

async function searchBoardsBucket(fetchImpl, tokens) {
  const idx = await fetchJsonSafe(fetchImpl, '/api/boards/index')
  const allBoards = Array.isArray(idx?.boards) ? idx.boards : []
  return allBoards
    .filter((b) => matchesTokens(tokens, [b.title, b.id, b.surfaceId, b.kind, ...(b.lines || []), b.words]))
    .slice(0, MAX_RESULTS_PER_BUCKET)
    .map(({ id, surfaceId, kind: boardKind, title, href }) => ({ id, surfaceId, kind: boardKind, title, href }))
}

async function searchDailyBucket(fetchImpl, tokens) {
  const home = await fetchJsonSafe(fetchImpl, `/api/home?today=${todayDateKey()}`)
  const days = Array.isArray(home?.days) ? home.days : []
  return days
    .filter((d) => matchesTokens(tokens, [d.day, d.label, d.note]))
    .slice(0, MAX_RESULTS_PER_BUCKET)
    .map(({ day, label, hasBoard, note }) => ({ day, label: label || day, hasBoard: Boolean(hasBoard), preview: note || '' }))
}

/** Search boards, recent days, current-board notes/docs, and settings across A6. */
export async function findAppPlaces({ query = '', kind = 'all', fetchImpl = globalThis.fetch, canvasContext = null } = {}) {
  const tokens = queryTokens(query)
  const scope = String(kind || 'all').toLowerCase()
  const include = (name) => scope === 'all' || scope === name
  const [boards, daily] = await Promise.all([
    include('boards') ? searchBoardsBucket(fetchImpl, tokens) : null,
    include('daily') ? searchDailyBucket(fetchImpl, tokens) : null,
  ])
  return {
    ok: true,
    ...(boards ? { boards } : {}),
    ...(daily ? { daily } : {}),
    ...(include('notes') ? { notes: collectBoardNotes(canvasContext, tokens) } : {}),
    ...(include('settings') ? { settings: searchSettingsEntries(tokens) } : {}),
  }
}

const VIEW_ACTIONS = Object.freeze({
  full_canvas(nav) {
    nav.setEmOpen?.(false)
    nav.setSidebarVisible?.(false)
    nav.closeSettings?.()
    nav.closeSwitcher?.()
    notesPane.close()
  },
  show_chat(nav) {
    nav.closeSettings?.()
    nav.setEmOpen?.(true)
  },
  toggle_sidebar(nav) {
    nav.setSidebarVisible?.((open) => !open)
  },
  open_notes() {
    notesPane.open('journal')
  },
  close_notes() {
    notesPane.close()
  },
  notes_focus() {
    notesPane.toggleFocus()
  },
  close_settings(nav) {
    nav.closeSettings?.()
  },
  open_board_switcher(nav) {
    nav.closeSettings?.()
    nav.openSwitcher?.()
  },
})

/** Apply an app/canvas chrome layout change (sidebars, Notes, Settings, Full Canvas). */
export function applyWorkspaceView(view, nav = controls) {
  const fn = Object.hasOwn(VIEW_ACTIONS, view) ? VIEW_ACTIONS[view] : null
  if (!fn) return false
  fn(nav)
  return true
}

function closeOverlaysBeforeNav(nav) {
  nav.closeSettings?.()
  nav.closeSwitcher?.()
}

async function openBoardHref({ href, surfaceId, waitForBoard, focusQuery, focusAfter }) {
  controls.navigate?.(href)
  const ready = surfaceId
    ? await waitForBoard(surfaceId, { timeoutMs: NAVIGATE_READY_TIMEOUT_MS, requireTracked: true })
    : false
  if (ready === true && focusQuery && typeof focusAfter === 'function') {
    await focusAfter(focusQuery)
  }
  return ready === true
}

function pickBestBoardMatch(boards, args) {
  if (args.id) {
    const idNeedle = String(args.id).trim().toLowerCase()
    const byId = boards.filter((b) => String(b.id || '').toLowerCase() === idNeedle || String(b.surfaceId || '').toLowerCase() === idNeedle)
    return { matches: byId, exact: byId.length === 1 }
  }
  const q = String(args.query || '').trim().toLowerCase()
  const exactTitle = boards.filter((b) => String(b.title || '').trim().toLowerCase() === q)
  if (exactTitle.length === 1) return { matches: exactTitle, exact: true }
  const tokens = queryTokens(args.query)
  if (!tokens.length) return { matches: [], exact: false }
  const fuzzy = boards.filter((b) => matchesTokens(tokens, [b.title, b.id, ...(b.lines || []), b.words]))
  return { matches: fuzzy, exact: fuzzy.length === 1 }
}

async function navigateToBoardTarget(args, { fetchImpl, waitForBoard, focusAfter }) {
  const idx = await fetchJsonSafe(fetchImpl, '/api/boards/index')
  const boards = Array.isArray(idx?.boards) ? idx.boards : []
  const { matches } = pickBestBoardMatch(boards, args)
  if (!matches.length) return { ok: false, error: 'No matching board found.' }
  if (matches.length > 1) {
    return {
      ok: false,
      ambiguous: true,
      matches: matches.slice(0, 5).map(({ id, surfaceId, title, kind }) => ({ id, surfaceId, title, kind })),
    }
  }
  const board = matches[0]
  closeOverlaysBeforeNav(controls)
  const ready = await openBoardHref({
    href: board.href,
    surfaceId: board.surfaceId,
    waitForBoard,
    focusQuery: args.focusQuery,
    focusAfter,
  })
  if (!ready) {
    return {
      ok: false,
      error: 'Board did not finish loading in time.',
      target: 'board',
      board: { id: board.id, surfaceId: board.surfaceId, title: board.title, href: board.href },
      ready: false,
      loading: true,
    }
  }
  return { ok: true, target: 'board', board: { id: board.id, surfaceId: board.surfaceId, title: board.title, href: board.href }, ready }
}

async function navigateToDailyTarget(args, { waitForBoard, focusAfter }) {
  const date = parseNaturalDate(args.date || args.query)
  if (!date) return { ok: false, error: 'Could not recognize that date.' }
  const surfaceId = `daily-${date}`
  closeOverlaysBeforeNav(controls)
  const ready = await openBoardHref({
    href: `/canvas/${date}`,
    surfaceId,
    waitForBoard,
    focusQuery: args.focusQuery,
    focusAfter,
  })
  if (!ready) {
    return { ok: false, error: 'Board did not finish loading in time.', target: 'daily', date, surfaceId, ready: false, loading: true }
  }
  return { ok: true, target: 'daily', date, surfaceId, ready }
}

function activeSurfaceId() {
  return controls.getState?.()?.surfaceId || useNotesPane.getState().board || ''
}

function navigateToNotesDoc(args, canvasContext) {
  if (!activeSurfaceId()) return { ok: false, error: 'Open a board before opening a note.' }
  const raw = canvasContext?.shapes || Object.values(useCanvasStore.getState().shapes || {})
  const shapes = (Array.isArray(raw) ? raw : Object.values(raw || {})).filter((s) => s && writtenKind(s))
  if (args.noteId) {
    if (!shapes.some((s) => s.id === args.noteId)) {
      return { ok: false, error: 'No matching note ID found on this board.' }
    }
    controls.closeSettings?.()
    notesPane.open(args.noteId)
    return { ok: true, target: 'notes_doc', noteId: args.noteId }
  }
  const tokens = queryTokens(args.query)
  if (!tokens.length) return { ok: false, error: 'Provide a note title or ID to open.' }
  const matches = shapes.filter((s) => matchesTokens(tokens, [shapeTitle(s), s.id]))
  if (!matches.length) return { ok: false, error: 'No matching document or note found on this board.' }
  if (matches.length > 1) {
    return {
      ok: false,
      ambiguous: true,
      matches: matches.slice(0, 5).map((s) => ({ id: s.id, title: shapeTitle(s) || 'Note' })),
    }
  }
  const match = matches[0]
  controls.closeSettings?.()
  notesPane.open(match.id)
  return { ok: true, target: 'notes_doc', noteId: match.id, title: shapeTitle(match) || 'Note' }
}

function navigateToSettingsTarget(args) {
  const raw = String(args.setting || args.query || '').trim().toLowerCase()
  let targetId = ''
  if (raw) {
    const direct = PUBLIC_SETTINGS.find((s) => s.id.toLowerCase() === raw) || PUBLIC_SETTINGS_PAGES.find((p) => p.id.toLowerCase() === raw)
    if (direct) targetId = direct.id
    else {
      const hit = searchSettingsEntries(queryTokens(raw))[0]
      targetId = hit?.id || ''
    }
  }
  controls.openSettings?.(targetId || null)
  return { ok: true, target: 'settings', setting: targetId || 'general' }
}

async function navigateToInboxTarget(args, opts) {
  closeOverlaysBeforeNav(controls)
  const ready = await openBoardHref({ href: '/home', surfaceId: 'home', waitForBoard: opts.waitForBoard, focusQuery: args.focusQuery, focusAfter: opts.focusAfter })
  if (!ready) {
    return { ok: false, error: 'Board did not finish loading in time.', target: 'inbox', surfaceId: 'home', ready: false, loading: true }
  }
  return { ok: true, target: 'inbox', surfaceId: 'home', ready }
}

const TARGET_HANDLERS = Object.freeze({
  desk() {
    closeOverlaysBeforeNav(controls)
    controls.navigate('/')
    return { ok: true, target: 'desk', location: describeAppLocation('/'), ephemeral: true }
  },
  inbox: navigateToInboxTarget,
  today: (args, opts) => navigateToDailyTarget({ date: todayDateKey(), focusQuery: args.focusQuery }, opts),
  daily: navigateToDailyTarget,
  board: navigateToBoardTarget,
  back() {
    closeOverlaysBeforeNav(controls)
    controls.navigate(-1)
    return { ok: true, target: 'back' }
  },
  notes_journal() {
    if (!activeSurfaceId()) return { ok: false, error: 'Open a board before opening Notes.' }
    controls.closeSettings?.()
    notesPane.open('journal')
    return { ok: true, target: 'notes_journal' }
  },
  notes_doc: (args, opts) => navigateToNotesDoc(args, opts.canvasContext),
  settings: (args) => navigateToSettingsTarget(args),
})

/** Execute a Phase 1 `go_to` navigation command end-to-end inside A6. */
export async function navigateAppTo(
  args = {},
  { fetchImpl = globalThis.fetch, canvasContext = null, waitForBoard = whenBoardOpen, focusAfter = null } = {},
) {
  if (typeof controls.navigate !== 'function') {
    return { ok: false, error: 'App navigation is unavailable right now.' }
  }
  const target = String(args.target || '').trim()
  const handler = Object.hasOwn(TARGET_HANDLERS, target) ? TARGET_HANDLERS[target] : null
  if (!handler) return { ok: false, error: `Unsupported navigation target: ${target || '(missing)'}` }
  return handler(args, { fetchImpl, canvasContext, waitForBoard, focusAfter })
}
