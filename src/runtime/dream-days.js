import { getLocalDateParts } from '../../server/agent-v2/recipes/recipeStore.js'

/**
 * Which days and weeks are ready to dream. Pure: no files, no clock of its own.
 *
 * A day is closed at 04:00 the next morning, in the machine's time zone. So
 * at 03:59 on the 28th the 27th is still "tonight"; at 04:00 it is ready.
 * Catch-up looks back at most `DREAM_CATCH_UP_DAYS` closed days, never further.
 * A week (ISO, Monday–Sunday) is ready once its Sunday is closed, i.e. from
 * 04:00 on Monday.
 */

export const DREAM_HOUR = 4
export const DREAM_CATCH_UP_DAYS = 7
export const WEEK_CATCH_UP = 2
/** A failed dream is tried again on the next launch, once. */
export const DREAM_MAX_FAILURES = 2

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const WEEK_RE = /^(\d{4})-W(\d{2})$/

function toUtc(dayKey) {
  const [y, m, d] = dayKey.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

function fromUtc(date) {
  return date.toISOString().slice(0, 10)
}

export function isDayKey(value) {
  return typeof value === 'string' && DAY_RE.test(value)
}

export function isWeekKey(value) {
  return typeof value === 'string' && WEEK_RE.test(value)
}

export function shiftDay(dayKey, days) {
  const date = toUtc(dayKey)
  date.setUTCDate(date.getUTCDate() + days)
  return fromUtc(date)
}

/** 0 = Monday … 6 = Sunday. */
export function isoWeekday(dayKey) {
  return (toUtc(dayKey).getUTCDay() + 6) % 7
}

/** `2026-09-27` → `2026-W39` (ISO 8601 week). */
export function isoWeekKey(dayKey) {
  const date = toUtc(dayKey)
  date.setUTCDate(date.getUTCDate() + 3 - isoWeekday(dayKey)) // Thursday of this week
  const year = date.getUTCFullYear()
  const jan4 = new Date(Date.UTC(year, 0, 4))
  const week = 1 + Math.round(((date - jan4) / 86_400_000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7)
  return `${year}-W${String(week).padStart(2, '0')}`
}

/** Monday … Sunday of an ISO week key. */
export function weekDays(weekKey) {
  const [, y, w] = weekKey.match(WEEK_RE).map(Number)
  const jan4 = `${y}-01-04`
  const monday = shiftDay(jan4, -isoWeekday(jan4) + (w - 1) * 7)
  return Array.from({ length: 7 }, (_, i) => shiftDay(monday, i))
}

export function localDay(date, timeZone) {
  return getLocalDateParts(date, timeZone).dayKey
}

/** Today's date and whether the 04:00 line has passed, in `timeZone`. */
export function localNow(now, timeZone) {
  const parts = getLocalDateParts(now, timeZone)
  return { today: parts.dayKey, afterDreamHour: parts.hour >= DREAM_HOUR }
}

/** The most recent day that is closed (ready to dream). */
export function latestClosedDay(now, timeZone) {
  const { today, afterDreamHour } = localNow(now, timeZone)
  return shiftDay(today, afterDreamHour ? -1 : -2)
}

/** Closed days in the catch-up window, oldest first. */
export function closedDays(now, timeZone, cap = DREAM_CATCH_UP_DAYS) {
  const last = latestClosedDay(now, timeZone)
  return Array.from({ length: cap }, (_, i) => shiftDay(last, i - cap + 1))
}

/** Complete ISO weeks worth rolling up, oldest first (at most `cap`). */
export function completeWeeks(now, timeZone, cap = WEEK_CATCH_UP) {
  const last = latestClosedDay(now, timeZone)
  // The week that holds the last closed day is complete only if that day is its Sunday.
  const lastSunday = isoWeekday(last) === 6 ? last : shiftDay(last, -(isoWeekday(last) + 1))
  return Array.from({ length: cap }, (_, i) => isoWeekKey(shiftDay(lastSunday, (i - cap + 1) * 7)))
}

/**
 * Should this day or week be dreamed now?
 * - a note already in the vault wins: never again (and never overwritten);
 * - ok / empty / kept: done;
 * - failed: once more on a later launch; the second failure is stored as
 *   `gave-up` (done with failure), so nothing waits on it forever.
 */
export function needsDream(entry, { noteExists = false, launchId = null } = {}) {
  if (noteExists) return false
  if (!entry) return true
  if (['ok', 'empty', 'kept', 'gave-up'].includes(entry.status)) return false
  if (entry.status === 'failed') {
    return (entry.failures || 0) < DREAM_MAX_FAILURES && entry.launchId !== launchId
  }
  return true
}

/** Days to dream now, oldest first. `state.days[day]` is the app-data record. */
export function dueDays({ now, timeZone, state = {}, existingNotes = new Set(), launchId = null, cap = DREAM_CATCH_UP_DAYS }) {
  return closedDays(now, timeZone, cap).filter((day) => needsDream(state.days?.[day], {
    noteExists: existingNotes.has(day),
    launchId,
  }))
}

/** Weeks to roll up now, oldest first. */
export function dueWeeks({ now, timeZone, state = {}, existingNotes = new Set(), launchId = null, cap = WEEK_CATCH_UP }) {
  return completeWeeks(now, timeZone, cap).filter((week) => needsDream(state.weeks?.[week], {
    noteExists: existingNotes.has(week),
    launchId,
  }))
}

const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** `2026-09-27` → `Sunday, September 27, 2026`. */
export function longDay(dayKey) {
  const [y, m, d] = dayKey.split('-').map(Number)
  return `${WEEKDAY_NAMES[isoWeekday(dayKey)]}, ${MONTH_NAMES[m - 1]} ${d}, ${y}`
}

/** `2026-09-27` → `Sun, Sep 27`. */
export function shortDay(dayKey) {
  const [, m, d] = dayKey.split('-').map(Number)
  return `${WEEKDAY_NAMES[isoWeekday(dayKey)].slice(0, 3)}, ${MONTH_NAMES[m - 1].slice(0, 3)} ${d}`
}

/** `2026-W39` → `Week 39, 2026 (Sep 21 – Sep 27)`. */
export function weekTitle(weekKey) {
  const days = weekDays(weekKey)
  const [y, w] = weekKey.split('-W')
  const md = (day) => shortDay(day).slice(5)
  return `Week ${Number(w)}, ${y} (${md(days[0])} – ${md(days[6])})`
}
