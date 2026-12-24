/**
 * A daily board no other Playwright test in this run will open.
 *
 * The suite shares one vault. The board journal is saved with the day, so two
 * tests that open the same YYYY-MM-DD read each other's notes. Folding
 * Date.now() into 2040–2089 repeats about every 8.4 seconds, which is why
 * notes dictation once opened the notes pane's journal ("TripflightsFriday…").
 *
 * Each worker process gets its own block of days, and a restarted worker gets
 * a new workerIndex, so its block does not overlap a process that already wrote.
 */

const DAYS = 28
const MONTHS = 12
const PER_YEAR = DAYS * MONTHS
const YEAR0 = 2100

/** Days one worker process may open. The full suite is a few hundred tests. */
export const DATES_PER_WORKER = 500

let seq = 0

/** Slot 0 is 2100-01-01. Every id uses a real month and a day from 1 to 28. */
export function dailyDateForSlot(slot) {
  if (!Number.isInteger(slot) || slot < 0) throw new Error('slot must be a non-negative integer')
  const year = YEAR0 + Math.floor(slot / PER_YEAR)
  if (year > 9999) throw new Error('daily board dates exhausted')
  const within = slot % PER_YEAR
  const month = Math.floor(within / DAYS) + 1
  const day = (within % DAYS) + 1
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Next unused daily board for this worker. Pass Playwright's testInfo. */
export function freshDailyDate(testInfo = {}) {
  const worker = testInfo.workerIndex ?? 0
  if (!Number.isInteger(worker) || worker < 0) throw new Error('workerIndex must be a non-negative integer')
  if (seq >= DATES_PER_WORKER) throw new Error('this worker opened too many daily boards')
  const date = dailyDateForSlot(worker * DATES_PER_WORKER + seq)
  seq += 1
  return date
}

/** Test-only. Playwright workers are separate processes and do not need this. */
export function resetFreshDailyDates() {
  seq = 0
}
