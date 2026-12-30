import { randomUUID } from 'node:crypto'
import { displayInboxTitle } from '../lib/home-board.js'
import { listVaultBoards } from '../storage/store.js'
import { machineTimeZone, readVaultCheckIns, writeVaultCheckIns } from '../vault/schedules.js'
import { surfaceHref } from '../../shared/surfaceRoute.js'

/**
 * One-off check-ins: "remind me at end of day", "ping me at 3".
 *
 * - What the person asked for is saved in the vault, in `.a6/schedules.json`
 *   under `checkIns`, next to the recurring schedules. Each entry has the time
 *   (`dueAt`, an instant), the person's time zone, the board and their words.
 *   `firedAt` is written there too, so rebuilding app-data never fires one twice.
 * - The job runner's minute scan (and its launch scan) fires a due check-in once:
 *   a finished job that holds one card for the board, and a `job_ready` event.
 *   No model runs. The Mac host turns that event into a notification; the open
 *   window shows it in the app when A6 is in front, and places the card when
 *   the board is open.
 * - A check-in missed while A6 was closed fires once on the next launch, with
 *   an honest "This was due at 5:00 PM" line.
 * - Check-ins fire only while A6 is open. There is no login item.
 */

/** "End of day" when the person names no time. Em says this time back. */
export const END_OF_DAY = Object.freeze({ hour: 17, minute: 0, label: '5:00 PM' })
/** Fired more than this after its time: say when it was due. */
export const LATE_AFTER_MS = 2 * 60_000
const MAX_WORDS = 280
const MAX_AHEAD_DAYS = 366

export const checkInSchema = Object.freeze({
  type: 'function',
  function: {
    name: 'check_in',
    description: 'One-off timed check-ins for the person: "remind me at end of day", "ping me at 3", "check back tomorrow at 9". '
      + 'set saves one for this board; at that time A6 shows a Mac notification (or a notice in the app when A6 is in front) and puts a card with their words on this board. '
      + 'list shows the ones waiting; cancel removes one by id. '
      + 'The answer is what was saved: say its time, words and board as returned. A time in the past or one A6 cannot read comes back as an error. '
      + 'It fires only while A6 is open; if A6 is closed then, it shows once when A6 next opens.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['set', 'list', 'cancel'] },
        at: {
          type: 'string',
          description: 'set: when, in the person\'s own clock. Examples: "end of day" (5:00 PM), "3pm", "15:00", "3" (3:00 PM), "tomorrow 9am", "friday 10:30am", "in 20 minutes", "2026-11-21 09:00". Pass their phrase; A6 works out the time.',
        },
        words: {
          type: 'string',
          description: 'set: what to check back on, in the person\'s own words (e.g. "call the print shop"). It goes on the card and the notification.',
        },
        id: { type: 'string', description: 'cancel: the check-in id from set or list.' },
      },
      required: ['action'],
    },
  },
})

// ── Time ───────────────────────────────────────────────────────────────────

function zoneParts(ms, zone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(new Date(ms))
  const get = (type) => parts.find((part) => part.type === type)?.value
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'))
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
    second: Number(get('second')),
    weekday,
  }
}

function offsetMs(ms, zone) {
  const p = zoneParts(ms, zone)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000
}

/** The instant a wall-clock time in `zone` names (day may overflow; Date.UTC normalises it). */
export function wallTimeToInstant({ year, month, day, hour, minute }, zone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute)
  const first = guess - offsetMs(guess, zone)
  const second = guess - offsetMs(first, zone)
  return new Date(second)
}

function validZone(zone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(new Date())
    return true
  } catch {
    return false
  }
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const WEEKDAY_SHORT = { sun: 0, mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6 }

function weekdayIndex(word) {
  const index = WEEKDAYS.indexOf(word)
  if (index >= 0) return index
  return Object.prototype.hasOwnProperty.call(WEEKDAY_SHORT, word) ? WEEKDAY_SHORT[word] : -1
}

const CLOCK_RE = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|a|p)?$/

/** 12-hour clock with am/pm. */
function withMeridiem(hour, minute, meridiem) {
  if (hour < 1 || hour > 12) return null
  if (meridiem === 'a') return { hour: hour % 12, minute }
  return { hour: hour === 12 ? 12 : hour + 12, minute }
}

/** No am/pm: "15:00" as written; a bare 1–6 is afternoon, 7–12 as written (working hours). */
function withoutMeridiem(hour, minute) {
  if (hour > 23) return null
  return { hour: hour >= 1 && hour <= 6 ? hour + 12 : hour, minute }
}

/** "3pm", "3:30 pm", "15:00", "3", "noon". */
function parseClock(text) {
  const t = text.replace(/\s+/g, ' ').trim()
  if (/^(noon|midday)$/.test(t)) return { hour: 12, minute: 0 }
  const match = t.match(CLOCK_RE)
  if (!match) return null
  const hour = Number(match[1])
  const minute = match[2] ? Number(match[2]) : 0
  if (minute > 59) return null
  const meridiem = match[3]?.[0] || null
  return meridiem ? withMeridiem(hour, minute, meridiem) : withoutMeridiem(hour, minute)
}

const unreadable = (raw) => ({ error: `A6 cannot read "${raw}" as a time. Try "3pm", "end of day" or "tomorrow 9am".` })

/** "in 20 minutes", "in an hour". Null when the text is not that form. */
function parseRelative(text, raw, nowMs) {
  const relative = text.match(/^in (\d+|an?|one|half an?) ?(minutes?|mins?|m|hours?|hrs?|h)$/)
  if (!relative) return null
  let count = 1
  if (/^\d+$/.test(relative[1])) count = Number(relative[1])
  else if (relative[1].startsWith('half')) count = 0.5
  if (!(count > 0)) return unreadable(raw)
  const unit = relative[2].startsWith('h') ? 3_600_000 : 60_000
  return finish(new Date(nowMs + count * unit), { raw, nowMs })
}

/** "2026-11-21 09:00", or a date alone (end of day). Null when the text is not that form. */
function parseIsoDate(text, raw, nowMs, zone) {
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[t ](\d{1,2}):(\d{2}))?$/)
  if (!iso) return null
  const [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])]
  const timed = Boolean(iso[4])
  const clock = timed ? { hour: Number(iso[4]), minute: Number(iso[5]) } : { hour: END_OF_DAY.hour, minute: END_OF_DAY.minute }
  const valid = month >= 1 && month <= 12 && day >= 1 && day <= 31 && clock.hour <= 23 && clock.minute <= 59
  if (!valid) return unreadable(raw)
  return finish(wallTimeToInstant({ year, month, day, ...clock }, zone), {
    raw, nowMs, assumed: timed ? null : `No time given, so end of day (${END_OF_DAY.label}).`,
  })
}

/** Days ahead a day word names (today, tomorrow, a weekday), or null. */
function dayOffsetFor(word, todayWeekday) {
  if (word === 'today' || word === 'this') return 0
  if (['tomorrow', 'tmrw', 'tmr'].includes(word)) return 1
  const index = weekdayIndex(word)
  return index < 0 ? null : (index - todayWeekday + 7) % 7
}

/** Take a day word off the front or the end: { offset, named, rest }. */
function splitDay(text, todayWeekday) {
  const words = text.split(' ')
  for (const position of [0, words.length - 1]) {
    const offset = dayOffsetFor(words[position], todayWeekday)
    if (offset === null) continue
    words.splice(position, 1)
    if (words[0] === 'at') words.shift()
    return { offset, named: true, rest: words.join(' ').trim().replace(/^the /, '') }
  }
  return { offset: 0, named: false, rest: text.replace(/^the /, '') }
}

const END_OF_DAY_RE = /^(end of (the )?(day|today|work( ?day)?|business)|eod|cob|close of business|this evening|evening|tonight)$/

/** The clock time in what is left after the day word: { clock, assumed } or { error }. */
function clockFor(rest, dayNamed, raw) {
  if (END_OF_DAY_RE.test(rest) || (dayNamed && !rest)) {
    return { clock: { hour: END_OF_DAY.hour, minute: END_OF_DAY.minute }, assumed: `End of day means ${END_OF_DAY.label}.` }
  }
  if (/^(this )?afternoon$/.test(rest)) return { error: '"This afternoon" is not one time. Ask the person for a time, or use "3pm".' }
  if (/^(this )?morning$/.test(rest)) return { error: '"Morning" is not one time. Ask the person for a time, or use "9am".' }
  const clock = parseClock(rest)
  return clock ? { clock, assumed: null } : unreadable(raw)
}

/**
 * When a check-in is due, from the person's phrase.
 * Returns { dueAt, assumed? } or { error }. Never rolls a past time forward:
 * "3pm" after 3 PM is an error, so Em asks rather than guessing a day.
 */
export function parseCheckInTime(at, { now = new Date(), zone = machineTimeZone() } = {}) {
  const raw = String(at || '').trim()
  if (!raw) return { error: 'Say when: a time such as "3pm", "end of day" or "tomorrow 9am".' }
  if (!validZone(zone)) return { error: `A6 cannot read the time zone ${zone}.` }
  const text = raw.toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(at|by|around|on)\s+/, '')
  const nowMs = now.getTime()
  const direct = parseRelative(text, raw, nowMs) || parseIsoDate(text, raw, nowMs, zone)
  if (direct) return direct
  const today = zoneParts(nowMs, zone)
  const day = splitDay(text, today.weekday)
  const time = clockFor(day.rest, day.named, raw)
  if (time.error) return { error: time.error }
  const due = wallTimeToInstant({ year: today.year, month: today.month, day: today.day + day.offset, ...time.clock }, zone)
  return finish(due, { raw, nowMs, assumed: time.assumed })
}

function finish(due, { raw, nowMs, assumed = null }) {
  if (Number.isNaN(due.getTime())) return { error: `A6 cannot read "${raw}" as a time.` }
  if (due.getTime() <= nowMs) return { error: `"${raw}" is already past. Ask the person for a later time, or say "tomorrow …".`, past: true }
  if (due.getTime() - nowMs > MAX_AHEAD_DAYS * 86_400_000) return { error: 'That is more than a year away. A check-in is for today or the coming days.' }
  return { dueAt: due, ...(assumed ? { assumed } : {}) }
}

// ── Wording ────────────────────────────────────────────────────────────────

/** "5:00 PM" */
export function clockText(date, zone) {
  return new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(date)
}

function zoneName(date, zone) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' })
      .formatToParts(date).find((part) => part.type === 'timeZoneName')?.value || zone
  } catch {
    return zone
  }
}

function dayKey(ms, zone) {
  const p = zoneParts(ms, zone)
  return Date.UTC(p.year, p.month - 1, p.day)
}

/** "today at 5:00 PM", "tomorrow at 9:00 AM", "Monday, Nov 23 at 9:00 AM". */
export function whenText(date, zone, now = new Date()) {
  const days = Math.round((dayKey(date.getTime(), zone) - dayKey(now.getTime(), zone)) / 86_400_000)
  const clock = clockText(date, zone)
  if (days === 0) return `today at ${clock}`
  if (days === 1) return `tomorrow at ${clock}`
  if (days === -1) return `yesterday at ${clock}`
  const day = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'long', month: 'short', day: 'numeric' }).format(date)
  return `${day} at ${clock}`
}

/** For a check-in that fired late: "This was due at 5:00 PM." (with the day when it was not today) */
export function lateLine(entry, now = new Date()) {
  const due = new Date(entry.dueAt)
  if (!(now.getTime() - due.getTime() > LATE_AFTER_MS)) return null
  const zone = entry.timezone || machineTimeZone()
  const when = whenText(due, zone, now)
  let at = when
  if (when.startsWith('today at ')) at = `at ${when.slice('today at '.length)}`
  else if (!when.startsWith('yesterday')) at = `on ${when}`
  return `This was due ${at}; A6 was closed then.`
}

function checkInBoardLabel(entry) {
  if (entry?.surfaceId === 'home') return displayInboxTitle(entry.boardTitle)
  return entry?.boardTitle || null
}

function describe(entry, now) {
  const zone = entry.timezone || machineTimeZone()
  const due = new Date(entry.dueAt)
  return {
    id: entry.id,
    when: `${whenText(due, zone, now)} (${zoneName(due, zone)})`,
    words: entry.words,
    board: checkInBoardLabel(entry) || entry.surfaceId,
    surfaceId: entry.surfaceId,
    status: entry.cancelledAt ? 'cancelled' : entry.firedAt ? 'fired' : 'waiting',
  }
}

const OPEN_ONLY = 'It fires only while A6 is open; if A6 is closed then, it shows once when A6 next opens.'

// ── Store ──────────────────────────────────────────────────────────────────

let chain = Promise.resolve()
/** One read-change-write of the check-ins at a time in this process. */
function locked(work) {
  const run = chain.then(work, work)
  chain = run.catch(() => {})
  return run
}

async function boardTitle(vaultRoot, surfaceId, ctx) {
  if (!surfaceId) return null
  const boards = await listVaultBoards(vaultRoot, ctx).catch(() => [])
  const found = boards.find((board) => board.canvasId === surfaceId || board.id === surfaceId)
  if (surfaceId === 'home') return displayInboxTitle(found?.title)
  return found?.title || String(surfaceId).replace(/^project-/, '')
}

const PRUNE_AFTER_MS = 30 * 86_400_000

/** Set one check-in. Returns the tool answer. */
export async function setCheckIn(vaultRoot, { at, words, surfaceId, now = new Date(), zone = machineTimeZone(), ctx = {} }) {
  const text = String(words || '').replace(/\s+/g, ' ').trim().slice(0, MAX_WORDS)
  if (!text) return { error: 'Say what to check back on, in the person\'s words (words).' }
  if (!surfaceId) return { error: 'A check-in needs a board to come back to; open a board first.' }
  const time = parseCheckInTime(at, { now, zone })
  if (time.error) return { error: time.error }
  const entry = {
    id: `ci_${randomUUID().slice(0, 8)}`,
    dueAt: time.dueAt.toISOString(),
    timezone: zone,
    when: `${whenText(time.dueAt, zone, now)} (${zoneName(time.dueAt, zone)})`,
    surfaceId,
    boardTitle: await boardTitle(vaultRoot, surfaceId, ctx),
    words: text,
    asked: String(at || '').slice(0, 80),
    createdAt: now.toISOString(),
  }
  await locked(async () => {
    const all = await readVaultCheckIns(vaultRoot)
    // Old fired or cancelled entries leave the file after a month.
    const kept = all.filter((item) => !(item.firedAt || item.cancelledAt)
      || now.getTime() - Date.parse(item.firedAt || item.cancelledAt) < PRUNE_AFTER_MS)
    await writeVaultCheckIns(vaultRoot, [...kept, entry])
  })
  const shown = describe(entry, now)
  return {
    ok: true,
    checkIn: shown,
    ...(time.assumed ? { assumed: time.assumed } : {}),
    confirm: `Check-in set for ${shown.when} on “${shown.board}”: “${entry.words}”. ${OPEN_ONLY}`,
    wording: 'This is the check-in exactly as saved. Tell the person the time, words and board as written, and say once that it fires only while A6 is open.'
      + (time.assumed ? ` Say the assumed time too (${time.assumed}).` : ''),
  }
}

export async function listCheckIns(vaultRoot, { now = new Date() } = {}) {
  const all = await readVaultCheckIns(vaultRoot)
  const waiting = all.filter((item) => !item.firedAt && !item.cancelledAt).map((item) => describe(item, now))
  return {
    ok: true,
    checkIns: waiting,
    ...(waiting.length ? {} : { note: 'No check-ins are waiting.' }),
  }
}

export async function cancelCheckIn(vaultRoot, { id, now = new Date() } = {}) {
  const key = String(id || '').trim()
  if (!key) return { error: 'cancel needs the check-in id (from set or list).' }
  return locked(async () => {
    const all = await readVaultCheckIns(vaultRoot)
    const found = all.find((item) => item.id === key)
    if (!found) return { error: `No check-in with id ${key}. Use list to see the ones waiting.` }
    if (found.firedAt) return { error: 'That check-in already fired.', checkIn: describe(found, now) }
    if (found.cancelledAt) return { ok: true, checkIn: describe(found, now), confirm: 'That check-in was already cancelled.' }
    const next = all.map((item) => (item.id === key ? { ...item, cancelledAt: now.toISOString() } : item))
    await writeVaultCheckIns(vaultRoot, next)
    const shown = describe({ ...found, cancelledAt: now.toISOString() }, now)
    return { ok: true, checkIn: shown, confirm: `Cancelled the check-in for ${shown.when}: “${found.words}”.` }
  })
}

/** Run one `check_in` tool call. */
export async function runCheckInTool(args = {}, { vaultRoot, surfaceId, now = new Date(), zone = machineTimeZone(), ctx = {} }) {
  try {
    const action = String(args.action || '').trim().toLowerCase()
    if (action === 'set') return await setCheckIn(vaultRoot, { at: args.at, words: args.words, surfaceId, now, zone, ctx })
    if (action === 'list') return await listCheckIns(vaultRoot, { now })
    if (action === 'cancel') return await cancelCheckIn(vaultRoot, { id: args.id, now })
    return { error: 'action must be set, list or cancel.' }
  } catch (error) {
    if (error?.code === 'SCHEDULES_UNREADABLE') return { error: error.message }
    throw error
  }
}

// ── Firing ─────────────────────────────────────────────────────────────────

/**
 * Mark every due check-in as fired, in the vault file, and return them.
 * Marked first, then delivered: a crash in between loses a notification
 * rather than repeating one every minute.
 */
export async function takeDueCheckIns(vaultRoot, now = new Date()) {
  return locked(async () => {
    let all
    try {
      all = await readVaultCheckIns(vaultRoot)
    } catch {
      return []
    }
    const due = all.filter((item) => !item.firedAt && !item.cancelledAt && Date.parse(item.dueAt) <= now.getTime())
    if (!due.length) return []
    const ids = new Set(due.map((item) => item.id))
    const firedAt = now.toISOString()
    await writeVaultCheckIns(vaultRoot, all.map((item) => (ids.has(item.id) ? { ...item, firedAt } : item)))
    return due.map((item) => ({ ...item, firedAt }))
  })
}

/** The card a fired check-in puts on its board: the person's words, and the time. */
export function checkInCardOps(entry, now = new Date()) {
  const zone = entry.timezone || machineTimeZone()
  const late = lateLine(entry, now)
  const lines = [
    `Check back · ${clockText(new Date(entry.dueAt), zone)}`,
    entry.words,
    ...(late ? ['', late] : []),
  ]
  return [{
    opId: `checkin-${entry.id}`,
    actionType: 'create',
    params: {
      type: 'note',
      config: {
        variant: 'card',
        content: lines.join('\n'),
        w: 320,
        h: late ? 200 : 160,
        meta: { source: `check-in:${entry.id}` },
      },
    },
  }]
}

/** What the runtime event carries for a fired check-in (the notification and in-app notice read it). */
export function checkInEventFields(entry, now = new Date()) {
  const zone = entry.timezone || machineTimeZone()
  return {
    checkIn: {
      id: entry.id,
      words: entry.words,
      dueText: clockText(new Date(entry.dueAt), zone),
      late: lateLine(entry, now),
    },
    boardTitle: checkInBoardLabel(entry),
    href: surfaceHref(entry.surfaceId),
  }
}
