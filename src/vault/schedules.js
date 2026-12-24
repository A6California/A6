import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { atomicWriteJson } from '../lib/atomic-write.js'
import { vaultPaths } from '../lib/paths.js'
import { getLocalDateParts, parseSimpleCron, recipeEnrollmentId } from '../../server/agent-v2/recipes/recipeStore.js'

/**
 * Schedules the person set up with Em live in the vault, at `.a6/schedules.json`.
 *
 * They are user intent, like canvases and memory: they survive a deleted
 * app-data folder (`a6 doctor --rebuild`) and travel with the vault to another
 * machine. Run history, locks and job state stay in app-data (`kv/recipes:*`,
 * `kv/recipe-run:*`, `kv/muse-job:*`) because they are rebuildable working state.
 *
 * The file is plain JSON a person can read or edit. `when` is written for
 * people; the runtime reads `schedule` (a five-field cron) and `timezone`.
 */

export const SCHEDULES_FORMAT = 1

export const SCHEDULES_ABOUT = 'Schedules you set up with Em. They run only while A6 is open. '
  + 'If A6 is closed at the time, a schedule runs once when you next open A6 that day; earlier days are skipped. '
  + 'Run history stays outside the vault. Turn one off with "enabled": false, or `a6 schedules off <id>`. '
  + '"checkIns" are one-off check-ins: each fires once at "dueAt" (a notification and a card on its board), '
  + 'or once on the next launch if A6 was closed then; "firedAt" marks one that has fired.'

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** The machine's IANA time zone, e.g. Europe/Oslo. */
export function machineTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function joinWords(parts) {
  if (parts.length <= 1) return parts.join('')
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
}

function cronParts(schedule) {
  const cron = parseSimpleCron(schedule)
  if (!cron) return null
  const minute = [...(cron.minute.values || [0])][0] ?? 0
  const hour = [...(cron.hour.values || [0])][0] ?? 0
  const days = cron.dayOfWeek.any ? [0, 1, 2, 3, 4, 5, 6] : [...cron.dayOfWeek.values].sort()
  return { minute, hour, days, time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` }
}

function daysText(days) {
  const key = days.join(',')
  if (key === '0,1,2,3,4,5,6') return 'every day'
  if (key === '1,2,3,4,5') return 'every weekday'
  if (key === '0,6') return 'every Saturday and Sunday'
  return `every ${joinWords(days.map((day) => DAY_NAMES[day]))}`
}

/** "every weekday at 07:00" — plus the zone when it is not this machine's. */
export function describeWhen(enrollment = {}, { localZone = machineTimeZone() } = {}) {
  const parts = cronParts(enrollment.schedule)
  if (!parts) return 'on a schedule A6 cannot read'
  const zone = enrollment.timezone && enrollment.timezone !== localZone ? ` (${enrollment.timezone} time)` : ''
  return `${daysText(parts.days)} at ${parts.time}${zone}`
}

/** The exact wording Em uses for a stored schedule. */
export function describeSchedule(enrollment = {}, options = {}) {
  if (enrollment.enabled === false) return `off (was ${describeWhen(enrollment, options)})`
  return `${describeWhen(enrollment, options)}, while A6 is open — if A6 is closed then, it runs once when you next open it that day`
}

/**
 * When the next run happens: "today at 07:00", "tomorrow at 07:00",
 * "Monday at 07:00". `runs` is the shared run history (`recipeId:YYYY-MM-DD`).
 */
export function describeNextRun(enrollment = {}, { now = new Date(), runs = {} } = {}) {
  if (enrollment.enabled === false) return null
  const parts = cronParts(enrollment.schedule)
  if (!parts) return null
  const today = getLocalDateParts(now, enrollment.timezone || 'UTC')
  const scheduled = parts.hour * 60 + parts.minute
  const id = recipeEnrollmentId(enrollment)
  const todayRun = runs?.[`${id}:${today.dayKey}`]
  for (let offset = 0; offset <= 7; offset += 1) {
    const weekday = (today.weekday + offset) % 7
    if (!parts.days.includes(weekday)) continue
    if (offset === 0) {
      if (todayRun) continue
      if (today.hour * 60 + today.minute < scheduled) return `today at ${parts.time}`
      return 'within a minute (today’s time has passed and it has not run yet)'
    }
    if (offset === 1) return `tomorrow at ${parts.time}`
    return `${DAY_NAMES[weekday]} at ${parts.time}`
  }
  return null
}

function toVaultEntry(enrollment) {
  const { id: _id, when: _when, ...rest } = enrollment || {}
  return { id: recipeEnrollmentId(rest), when: describeWhen(rest), ...rest }
}

function fromVaultEntry(entry) {
  const { id: _id, when: _when, ...rest } = entry || {}
  return rest
}

const list = (value) => (Array.isArray(value) ? value : [])

/**
 * Read `.a6/schedules.json`. A missing file is empty. A file that is not
 * valid JSON throws: it may be a person's half-finished edit, so the runtime
 * reads it as empty and refuses to overwrite it.
 */
export async function readVaultSchedules(vaultRoot) {
  const file = vaultPaths(vaultRoot).schedules
  if (!existsSync(file)) return { exists: false, enrollments: [], userRecipes: [], drafts: [], checkIns: [] }
  let doc
  try {
    doc = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    const error = new Error('.a6/schedules.json is not valid JSON. Fix it or move it away; A6 will not overwrite it.')
    error.code = 'SCHEDULES_UNREADABLE'
    throw error
  }
  return {
    exists: true,
    enrollments: list(doc?.schedules).map(fromVaultEntry),
    userRecipes: list(doc?.customRecipes),
    drafts: list(doc?.drafts),
    checkIns: list(doc?.checkIns),
  }
}

/**
 * Write the whole file. `checkIns` left out keeps the one-off check-ins already
 * in the file: the recipe store writes only its own parts and must not drop them.
 */
export async function writeVaultSchedules(vaultRoot, parts = {}) {
  return oneWriteAtATime(() => writeWhole(vaultRoot, parts))
}

// Every write of the file in this process goes through one queue, so a
// check-in save and a recipe save never interleave and drop each other.
let queue = Promise.resolve()
function oneWriteAtATime(work) {
  const run = queue.then(work, work)
  queue = run.catch(() => {})
  return run
}

async function writeWhole(vaultRoot, { enrollments = [], userRecipes = [], drafts = [], checkIns } = {}) {
  let keep = checkIns
  if (keep === undefined) keep = (await readVaultSchedules(vaultRoot).catch(() => ({ checkIns: [] }))).checkIns
  await atomicWriteJson(vaultPaths(vaultRoot).schedules, {
    format: SCHEDULES_FORMAT,
    about: SCHEDULES_ABOUT,
    schedules: list(enrollments).map(toVaultEntry),
    customRecipes: list(userRecipes),
    drafts: list(drafts),
    checkIns: list(keep),
  })
}

/** The one-off check-ins in `.a6/schedules.json` (set, fired and cancelled). */
export async function readVaultCheckIns(vaultRoot) {
  return (await readVaultSchedules(vaultRoot)).checkIns
}

/** Replace the check-ins; everything else in the file stays as it is. */
export async function writeVaultCheckIns(vaultRoot, checkIns = []) {
  // Read and write in one turn of the queue: the recipe lists are the ones on disk now.
  return oneWriteAtATime(async () => {
    const state = await readVaultSchedules(vaultRoot)
    await writeWhole(vaultRoot, { ...state, checkIns: list(checkIns) })
  })
}

/** For the CLI and Em: every schedule with its id, wording and state. */
export async function listSchedules(vaultRoot) {
  const { enrollments } = await readVaultSchedules(vaultRoot)
  return enrollments.map((enrollment) => ({
    id: recipeEnrollmentId(enrollment),
    enabled: enrollment.enabled !== false,
    when: describeWhen(enrollment),
    schedule: enrollment.schedule,
    timezone: enrollment.timezone,
    params: enrollment.params || {},
  }))
}

/** Turn a schedule off (`enabled: false`) or on. Returns whether it was found. */
export async function setScheduleEnabled(vaultRoot, id, enabled) {
  const state = await readVaultSchedules(vaultRoot)
  let found = false
  const enrollments = state.enrollments.map((item) => {
    if (recipeEnrollmentId(item) !== id) return item
    found = true
    return { ...item, enabled, updatedAt: new Date().toISOString() }
  })
  if (found) await writeVaultSchedules(vaultRoot, { ...state, checkIns: undefined, enrollments })
  return found
}

/** Remove a schedule (and its custom recipe definition, if any). */
export async function removeSchedule(vaultRoot, id) {
  const state = await readVaultSchedules(vaultRoot)
  const enrollments = state.enrollments.filter((item) => recipeEnrollmentId(item) !== id)
  if (enrollments.length === state.enrollments.length) return false
  await writeVaultSchedules(vaultRoot, {
    ...state,
    // Left out: the write keeps the check-ins on disk at that moment.
    checkIns: undefined,
    enrollments,
    userRecipes: state.userRecipes.filter((item) => item?.id !== id),
  })
  return true
}
