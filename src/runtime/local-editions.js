import { randomUUID } from 'node:crypto'
import { newJobId, PENDING_QUEUE_KEY, saveEmJob } from '../../server/agent-v2/jobs/museJobStore.js'
import { normalizeSchedule } from '../../server/agent-v2/recipes/schedule.js'
import {
  acquireRecipeRunLock,
  getLocalDateParts,
  parseSimpleCron,
} from '../../server/agent-v2/recipes/recipeStore.js'
import {
  describeNextRun,
  describeSchedule,
  machineTimeZone,
  readVaultSchedules,
  removeSchedule,
  setScheduleEnabled,
} from '../vault/schedules.js'
import {
  deleteEdition,
  listEditions,
  normalizeEdition,
  readEdition,
  saveEdition,
  slugifyEditionId,
} from '../vault/editions.js'
import { editionsEnabledForVault } from './experimental-settings.js'
import { captureSpecimenFromShapes, describeSpecimen } from '../editions/specimen.js'
import { applyLearnedSpecimen, revertEditionSpecimen } from '../editions/learn.js'
import { buildStarterPreviewOps, getStarterEdition, listStarterEditions } from '../editions/starters.js'
import { runEdition } from '../editions/runner.js'

/**
 * Local Editions runtime: Em tool, natural schedule parser, due-edition
 * scanner, and pending-run cancel/discard (closing A6-640 in chat).
 */

const LOCAL_USER = 'local'
const RUN_KEY_PREFIX = 'edition-run:'
const DAY_INDEX = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 }

export const editionsToolSchema = Object.freeze({
  type: 'function',
  function: {
    name: 'editions',
    description: 'Create, update, run, pause, skip, revert, or remove Editions (show Em an example on the canvas plus one sentence and an optional time; she delivers a fresh one in that exact look). '
      + 'Also lists crafted starter Editions (`starters`), clones a starter onto the canvas with sample content so the person can tweak it (`clone_starter`), and cancels/discards waiting background runs (`discard_pending`).',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['save', 'update', 'run', 'list', 'starters', 'clone_starter', 'pause', 'resume', 'skip', 'revert', 'discard_pending', 'remove'],
        },
        id: { type: 'string', description: 'Edition id or name for update, run, pause, resume, skip, revert, or remove.' },
        name: { type: 'string', description: 'Short name in the person’s words (e.g. "Morning Page", "Weekly Review").' },
        intent: { type: 'string', description: 'One plain sentence saying what each fresh Edition should gather and write.' },
        when: { type: 'string', description: 'Optional schedule phrase ("weekdays at 6am", "daily at 7:30", "fridays at 4pm", "manual"). Leave empty for on-demand.' },
        destination: { type: 'string', description: '"daily" (default: that day’s canvas), "current" (this board), or a board id.' },
        shapeIds: { type: 'array', items: { type: 'string' }, description: 'Canvas shape ids to capture as the example. Defaults to the current selection.' },
        roles: { type: 'object', description: 'Optional map of shapeId or slotId to role ("keep", "rewrite", "date", "image").' },
        starterId: { type: 'string', description: 'For clone_starter: starter id ("morning-page", "studio-morning", "weekly-review", "evening-close").' },
        sampleSlots: { type: 'object', description: 'For clone_starter: optional map of slotId to sample { title, content } tailored to the person’s brief.' },
        skipDate: { type: 'string', description: 'For skip: "tomorrow", "today", or YYYY-MM-DD.' },
        look: { type: 'object', description: 'For update: optional quick look changes ({ background, color, shadow, w, h }) applied to the primary specimen shape.' },
        jobId: { type: 'string', description: 'For discard_pending: waiting job id, or omit to cancel waiting runs on this board.' },
        replaceLegacyId: { type: 'string', description: 'For save: optional id of an older form schedule from list.legacySchedules to turn off when upgrading it to an Edition.' },
      },
      required: ['action'],
    },
  },
})

function parseClockPhrase(raw) {
  const text = String(raw || '').toLowerCase()
  const match = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/)
  if (!match) return '07:00'
  let hour = Number(match[1])
  const minute = Number(match[2] || 0)
  const meridiem = match[3]
  if (meridiem === 'pm' && hour < 12) hour += 12
  if (meridiem === 'am' && hour === 12) hour = 0
  if (hour > 23 || minute > 59) return null
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/** Parse a natural schedule phrase or structured schedule into a safe cron object. */
export function parseEditionSchedule(when, timezone = machineTimeZone()) {
  if (!when) return { ok: true, schedule: null }
  if (typeof when === 'object') return normalizeSchedule({ ...when, timezone })
  const text = String(when).trim().toLowerCase()
  if (!text || /\b(manual|on[- ]demand|none|off)\b/.test(text)) {
    return { ok: true, schedule: null }
  }
  const time = parseClockPhrase(text)
  if (!time) return { ok: false, error: `Could not read the time in "${when}". Try something like "weekdays at 6am" or "daily at 7:30".` }

  const days = []
  for (const [token, idx] of Object.entries(DAY_INDEX)) {
    if (new RegExp(`\\b${token}s?\\b`, 'i').test(text)) days.push(idx)
  }
  const uniqueDays = [...new Set(days)].sort()

  const input = uniqueDays.length
    ? { type: 'weekly', daysOfWeek: uniqueDays, time, timezone }
    : /\bweekday/i.test(text)
      ? { type: 'weekdays', time, timezone }
      : { type: 'daily', time, timezone }
  const normalized = normalizeSchedule(input)
  if (!normalized.ok) return { ok: false, error: normalized.errors.join(' ') }
  return { ok: true, schedule: normalized.schedule }
}

function resolveDestination(raw, surfaceId) {
  const value = String(raw || '').trim()
  if (!value || value === 'daily' || value === 'daily_canvas') return { kind: 'daily' }
  if (value === 'current' || value === 'this' || value === 'here') {
    return surfaceId && !surfaceId.startsWith('daily-') ? { kind: 'board', boardId: surfaceId } : { kind: 'daily' }
  }
  return { kind: 'board', boardId: value }
}

function targetSurfaceForRun(edition, dayKey, fallbackSurfaceId) {
  if (edition.destination?.kind === 'board' && edition.destination.boardId) {
    return edition.destination.boardId
  }
  if (dayKey) return `daily-${dayKey}`
  return fallbackSurfaceId || 'home'
}

function editionRunLockKey(editionId, dayKey) {
  return `${RUN_KEY_PREFIX}${editionId}:${dayKey}`
}

function scheduleEntryForDescription(edition) {
  if (!edition?.schedule?.cron) return null
  return { schedule: edition.schedule.cron, timezone: edition.schedule.timezone || machineTimeZone() }
}

function todaySchedulePassed(edition, now) {
  if (!edition?.schedule?.cron) return null
  const cron = parseSimpleCron(edition.schedule.cron)
  if (!cron) return null
  const parts = getLocalDateParts(now, edition.schedule.timezone || machineTimeZone())
  const onDay = cron.dayOfWeek.any || cron.dayOfWeek.values?.has(parts.weekday)
  const minute = [...(cron.minute.values || [0])][0] ?? 0
  const hour = [...(cron.hour.values || [0])][0] ?? 0
  return { onDay, passed: parts.hour * 60 + parts.minute >= hour * 60 + minute, dayKey: parts.dayKey }
}

/** If an edition is saved after today's time has already passed, start tomorrow (never fire immediately). */
async function markSetUpAfterTime(kv, edition, now) {
  if (!kv || !edition?.enabled || !edition?.schedule?.cron) return
  const today = todaySchedulePassed(edition, now)
  if (!today?.onDay || !today.passed) return
  const lockKey = editionRunLockKey(edition.id, today.dayKey)
  if (await kv.get(lockKey).catch(() => null)) return
  await kv.set(lockKey, {
    status: 'skipped',
    reason: 'set_up_after_time',
    at: now.toISOString(),
  })
}

async function resolveEditionByQuery(vaultRoot, query) {
  const q = String(query || '').trim()
  if (!q) return null
  const exact = await readEdition(vaultRoot, q)
  if (exact) return exact
  const all = await listEditions(vaultRoot)
  const lowered = q.toLowerCase()
  return all.find((item) => item.name.toLowerCase() === lowered || item.id === slugifyEditionId(q)) || null
}

function resolveSkipDateKey(raw, now, zone) {
  const text = String(raw || 'tomorrow').trim().toLowerCase()
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  const offsetDays = text === 'today' ? 0 : 1
  const shifted = new Date(now.getTime() + offsetDays * 86_400_000)
  return getLocalDateParts(shifted, zone).dayKey
}

function applyQuickLookPatch(specimen, look = {}) {
  if (!look || typeof look !== 'object' || !specimen?.shapes?.length) return null
  const primary = specimen.shapes.find((s) => s.role === 'rewrite') || specimen.shapes[0]
  const nextShapes = specimen.shapes.map((shape) => {
    if (shape.slotId !== primary.slotId) return shape
    const nextProps = { ...shape.props }
    if (look.background != null) {
      if (shape.type === 'document') nextProps.background = look.background
      else nextProps.color = look.background
    }
    if (look.color != null) {
      if (shape.type === 'document') nextProps.background = look.color
      else nextProps.color = look.color
    }
    if (typeof look.shadow === 'boolean') nextProps.shadow = look.shadow
    return {
      ...shape,
      ...(Number.isFinite(Number(look.w)) ? { w: Math.max(80, Math.round(Number(look.w))) } : {}),
      ...(Number.isFinite(Number(look.h)) ? { h: Math.max(80, Math.round(Number(look.h))) } : {}),
      props: nextProps,
    }
  })
  return { ...specimen, shapes: nextShapes }
}

async function createEditionJob(kv, { surfaceId, title, editionId, targetDate, timezone, preview = false }) {
  const now = new Date().toISOString()
  const job = {
    jobId: newJobId(),
    userId: LOCAL_USER,
    surfaceId,
    jobType: 'edition',
    title: title || 'Edition',
    editionId,
    targetDate,
    timezone: timezone || machineTimeZone(),
    preview: preview === true,
    status: 'queued',
    phase: 'queued',
    logs: ['Edition queued'],
    canvasQueue: [],
    error: null,
    lockUntil: 0,
    createdAt: now,
    updatedAt: now,
  }
  await saveEmJob(kv, job)
  await kv.rpush(PENDING_QUEUE_KEY, JSON.stringify({ userId: LOCAL_USER, jobId: job.jobId }))
  return job
}

async function enqueueEditionJob({ kv, edition, surfaceId, runDate, preview = false, poke }) {
  const job = await createEditionJob(kv, {
    surfaceId,
    title: edition.name,
    editionId: edition.id,
    targetDate: runDate,
    timezone: edition.schedule?.timezone || machineTimeZone(),
    preview,
  })
  poke?.()
  return job
}

function resolveCaptureIds(args, state) {
  if (Array.isArray(args.shapeIds) && args.shapeIds.length) return args.shapeIds
  return state.selectedIds || []
}

async function readLegacySchedulesSummary(vaultRoot) {
  const state = await readVaultSchedules(vaultRoot).catch(() => null)
  if (!state?.enrollments?.length) return []
  const recipeNames = new Map(
    (state.userRecipes || []).map((item) => [item?.id, item?.recipeConfig?.name || item?.name || item?.id]),
  )
  return state.enrollments
    .filter((entry) => entry && entry.enabled !== false)
    .map((entry) => {
      const id = entry.userRecipeId || entry.recipeId
      return {
        id,
        name: recipeNames.get(id) || entry.params?.name || id,
        when: describeSchedule({ schedule: entry.schedule, timezone: entry.timezone }),
        enabled: true,
      }
    })
}

async function retireMatchingLegacySchedule(vaultRoot, { replaceLegacyId, name, id }) {
  const legacy = await readLegacySchedulesSummary(vaultRoot)
  if (!legacy.length) return null
  const nameSlug = slugifyEditionId(name)
  const matches = legacy.filter((item) => (
    (replaceLegacyId && item.id === replaceLegacyId)
    || item.id === id
    || slugifyEditionId(item.name) === nameSlug
  ))
  if (!matches.length) return null
  let firstRetired = null
  for (const target of matches) {
    const turnedOff = await setScheduleEnabled(vaultRoot, target.id, false).catch(() => false)
    if (turnedOff && !firstRetired) firstRetired = target
  }
  return firstRetired
}

function markLastDeliveredApplied(edition) {
  if (!edition?.lastDelivered || edition.lastDelivered.learnedApplied) return edition
  return { ...edition, lastDelivered: { ...edition.lastDelivered, learnedApplied: true } }
}

function buildSaveConfirmation(saved, kept, now, retiredLegacy) {
  const entry = scheduleEntryForDescription(saved.edition)
  const scheduleText = entry ? describeSchedule(entry) : 'On demand'
  const passed = Boolean(todaySchedulePassed(saved.edition, now)?.passed)
  const nextRun = entry ? describeNextRun(entry, { now, alreadyRanToday: passed }) : null
  const legacyNote = retiredLegacy ? ` Turned off the older "${retiredLegacy.name}" form schedule so it won't double-deliver.` : ''
  return {
    scheduleText,
    nextRun,
    ...(retiredLegacy ? { retiredLegacyId: retiredLegacy.id } : {}),
    confirm: nextRun
      ? `Saved "${saved.edition.name}" (${kept}). Runs ${scheduleText}; next is ${nextRun}.${legacyNote}`
      : `Saved "${saved.edition.name}" (${kept}) for on-demand runs.${legacyNote}`,
  }
}

function buildSavedEditionRecord({ existing, args, schedule, captured, surfaceId }) {
  const name = String(args.name || '').trim() || 'Edition'
  const base = existing ? markLastDeliveredApplied(existing) : {}
  return normalizeEdition({
    ...base,
    id: existing?.id || slugifyEditionId(args.id || name),
    name,
    intent: String(args.intent || existing?.intent || '').trim(),
    enabled: true,
    schedule,
    destination: resolveDestination(args.destination, surfaceId),
    placement: captured.placement,
    specimen: captured.specimen,
    version: existing ? existing.version + 1 : 1,
  })
}

async function liveBoardShapes(ctx) {
  const state = ctx.getStoreState?.() || {}
  const fromBridge = typeof ctx.clientBridge?.readBoard === 'function'
    ? await ctx.clientBridge.readBoard({ settle: false }).catch(() => null)
    : null
  return {
    shapes: fromBridge && Object.keys(fromBridge).length ? fromBridge : (state.shapes || {}),
    selectedIds: state.selectedIds || [],
  }
}

async function handleSaveAction(args, ctx) {
  const state = await liveBoardShapes(ctx)
  const captured = captureSpecimenFromShapes(state.shapes, resolveCaptureIds(args, state), { roles: args.roles || {} })
  if (captured.error) return { ok: false, error: captured.error }

  const parsedSchedule = parseEditionSchedule(args.when, ctx.timeZone || machineTimeZone())
  if (!parsedSchedule.ok) return { ok: false, error: parsedSchedule.error }

  const existing = args.id ? await resolveEditionByQuery(ctx.vaultRoot, args.id) : null
  const edition = buildSavedEditionRecord({
    existing,
    args,
    schedule: parsedSchedule.schedule,
    captured,
    surfaceId: ctx.surfaceId,
  })
  const saved = await saveEdition(ctx.vaultRoot, edition)
  await markSetUpAfterTime(ctx.kv, saved.edition, ctx.now)
  const retiredLegacy = await retireMatchingLegacySchedule(ctx.vaultRoot, {
    replaceLegacyId: args.replaceLegacyId,
    name: saved.edition.name,
    id: saved.id,
  })
  const details = buildSaveConfirmation(saved, captured.summary, ctx.now, retiredLegacy)
  return { ok: true, id: saved.id, name: saved.edition.name, kept: captured.summary, ...details }
}

async function handleCloneStarterAction(args, ctx) {
  const starter = getStarterEdition(args.starterId || args.id || 'morning-page')
  if (!starter) {
    return { ok: false, error: `Unknown starter "${args.starterId}". Available: ${listStarterEditions().map((s) => s.id).join(', ')}.` }
  }
  const state = ctx.getStoreState?.() || {}
  const built = buildStarterPreviewOps(starter, {
    sampleSlots: args.sampleSlots || {},
    existingShapes: state.shapes || {},
  })
  if (!ctx.clientBridge?.applyCanvasBatch) {
    return { ok: true, starter: starter.id, name: starter.name, ops: built.ops, note: 'Preview ops built (no live board bridge).' }
  }
  // The board takes a batch: the steps go in `operations`. A bare list reads as no steps.
  const operations = built.ops.map((op) => ({ id: op.opId, actionType: op.actionType, params: op.params }))
  const applied = await ctx.clientBridge.applyCanvasBatch({ id: `starter-${starter.id}`, goal: `${starter.name} starter`, operations })
  const error = starterBatchError(applied)
  return {
    ok: !error,
    starterId: starter.id,
    name: starter.name,
    shapeIds: built.deliveredShapes.map((shape) => shape.shapeId),
    kept: describeSpecimen(starter.specimen),
    ...(error ? { error } : {}),
  }
}

/** Why the board did not take the starter, or null when it did. */
function starterBatchError(applied) {
  if (applied?.error) return applied.error
  if (applied?.success === false) return applied.errors?.[0] || 'The board did not take the starter.'
  return null
}

function applySpecimenUpdate(edition, args, state, now) {
  const targetIds = args.look && !args.shapeIds?.length ? [] : resolveCaptureIds(args, state)
  if (targetIds.length) {
    const captured = captureSpecimenFromShapes(state.shapes, targetIds, { roles: args.roles || {} })
    if (captured.error) return { error: captured.error }
    const next = applyLearnedSpecimen(markLastDeliveredApplied(edition), captured.specimen, `Updated example (${captured.summary})`, now)
    return { edition: { ...next, placement: captured.placement }, note: `example → ${captured.summary}` }
  }
  const patched = args.look ? applyQuickLookPatch(edition.specimen, args.look) : null
  if (!patched) return { edition, note: null }
  const next = applyLearnedSpecimen(markLastDeliveredApplied(edition), patched, 'Updated look from chat', now)
  return { edition: next, note: `look → ${describeSpecimen(next.specimen)}` }
}

function applyMetadataUpdates(edition, args, ctx) {
  const next = { ...edition }
  const notes = []
  if (typeof args.intent === 'string' && args.intent.trim()) {
    next.intent = args.intent.trim()
    notes.push('updated intent')
  }
  if (args.when !== undefined) {
    const parsed = parseEditionSchedule(args.when, ctx.timeZone || machineTimeZone())
    if (!parsed.ok) return { error: parsed.error }
    next.schedule = parsed.schedule
    notes.push(parsed.schedule ? `schedule → ${describeSchedule(scheduleEntryForDescription(next))}` : 'switched to on-demand')
  }
  if (args.destination) {
    next.destination = resolveDestination(args.destination, ctx.surfaceId)
    notes.push(`destination → ${next.destination.kind === 'board' ? next.destination.boardId : 'daily board'}`)
  }
  return { edition: next, notes }
}

async function handleUpdateAction(args, ctx) {
  const edition = await resolveEditionByQuery(ctx.vaultRoot, args.id || args.name)
  if (!edition) return { ok: false, error: 'Could not find that Edition.' }

  const state = await liveBoardShapes(ctx)
  const specResult = applySpecimenUpdate(edition, args, state, ctx.now)
  if (specResult.error) return { ok: false, error: specResult.error }

  const metaResult = applyMetadataUpdates(specResult.edition, args, ctx)
  if (metaResult.error) return { ok: false, error: metaResult.error }

  const notes = [specResult.note, ...metaResult.notes].filter(Boolean)
  const saved = await saveEdition(ctx.vaultRoot, metaResult.edition)
  if (args.when !== undefined) await markSetUpAfterTime(ctx.kv, saved.edition, ctx.now)
  const retiredLegacy = await retireMatchingLegacySchedule(ctx.vaultRoot, {
    replaceLegacyId: args.replaceLegacyId,
    name: saved.edition.name,
    id: saved.id,
  })
  const legacyNote = retiredLegacy ? ` Turned off the older "${retiredLegacy.name}" form schedule so it won't double-deliver.` : ''
  return {
    ok: true,
    id: saved.id,
    name: saved.edition.name,
    version: saved.edition.version,
    kept: describeSpecimen(saved.edition.specimen),
    changes: notes,
    ...(retiredLegacy ? { retiredLegacyId: retiredLegacy.id } : {}),
    confirm: `Updated "${saved.edition.name}" (${notes.join('; ') || 'saved'}).${legacyNote}`,
  }
}

async function handleDiscardPendingAction(args, ctx) {
  if (!ctx.jobRunner?.cancelPending) return { ok: false, error: 'Background runner is not active.' }
  return ctx.jobRunner.cancelPending({
    surfaceId: ctx.surfaceId,
    jobId: args.jobId ? String(args.jobId).trim() : null,
    now: ctx.now,
  })
}

async function handleListAction(ctx) {
  const editions = await listEditions(ctx.vaultRoot)
  const legacySchedules = await readLegacySchedulesSummary(ctx.vaultRoot)
  const readyBoards = ctx.jobRunner ? await ctx.jobRunner.readyBoards().catch(() => []) : []
  const pendingRuns = readyBoards.flatMap((board) => (board.jobs || []).map((job) => ({
    jobId: job.jobId,
    title: job.title,
    surfaceId: board.surfaceId,
    boardTitle: board.title,
  })))

  return {
    ok: true,
    editions: editions.map((item) => {
      const entry = scheduleEntryForDescription(item)
      return {
        id: item.id,
        name: item.name,
        intent: item.intent,
        enabled: item.enabled,
        when: entry ? describeSchedule(entry) : 'On demand',
        nextRun: entry && item.enabled ? describeNextRun(entry, { now: ctx.now }) : null,
        kept: describeSpecimen(item.specimen),
        version: item.version,
        skipDates: item.skipDates,
        metrics: item.metrics,
      }
    }),
    legacySchedules,
    pendingRuns,
  }
}

function legacyMatchesQuery(entry, names, query, lowered, slug) {
  const id = entry?.userRecipeId || entry?.recipeId
  if (!id) return null
  const name = names.get(id) || entry.params?.name || id
  const hit = id === query || name.toLowerCase() === lowered || slugifyEditionId(name) === slug
  return hit ? { id, name } : null
}

async function findLegacyScheduleByQuery(vaultRoot, query) {
  const q = String(query || '').trim()
  if (!q) return null
  const state = await readVaultSchedules(vaultRoot).catch(() => null)
  if (!state?.enrollments?.length) return null
  const names = new Map(
    (state.userRecipes || []).map((item) => [item?.id, item?.recipeConfig?.name || item?.name || item?.id]),
  )
  const slug = slugifyEditionId(q)
  const lowered = q.toLowerCase()
  for (const entry of state.enrollments) {
    const match = legacyMatchesQuery(entry, names, q, lowered, slug)
    if (match) return match
  }
  return null
}

async function handleLegacyToggleAction(action, query, vaultRoot) {
  if (!['pause', 'resume', 'remove'].includes(action)) return null
  const legacy = await findLegacyScheduleByQuery(vaultRoot, query)
  if (!legacy) return null
  if (action === 'remove') {
    await removeSchedule(vaultRoot, legacy.id)
    return { ok: true, id: legacy.id, legacy: true, removed: true, confirm: `Removed older schedule "${legacy.name}".` }
  }
  const enabled = action === 'resume'
  await setScheduleEnabled(vaultRoot, legacy.id, enabled)
  return {
    ok: true,
    id: legacy.id,
    legacy: true,
    enabled,
    confirm: enabled ? `Resumed older schedule "${legacy.name}".` : `Turned off older schedule "${legacy.name}".`,
  }
}

async function toggleEditionEntry(action, edition, args, ctx) {
  if (action === 'pause' || action === 'resume') {
    const enabled = action === 'resume'
    const saved = await saveEdition(ctx.vaultRoot, { ...edition, enabled })
    return { ok: true, id: saved.id, enabled, confirm: enabled ? `Resumed "${saved.edition.name}".` : `Paused "${saved.edition.name}".` }
  }
  if (action === 'skip') {
    const zone = edition.schedule?.timezone || ctx.timeZone || machineTimeZone()
    const dateKey = resolveSkipDateKey(args.skipDate, ctx.now, zone)
    const skipDates = [...new Set([...(edition.skipDates || []), dateKey])].sort()
    const saved = await saveEdition(ctx.vaultRoot, { ...edition, skipDates })
    return { ok: true, id: saved.id, skipDate: dateKey, confirm: `Will skip "${saved.edition.name}" on ${dateKey}.` }
  }
  if (action === 'revert') {
    const reverted = revertEditionSpecimen(edition, ctx.now)
    if (!reverted.ok) return reverted
    const saved = await saveEdition(ctx.vaultRoot, reverted.edition)
    return { ok: true, id: saved.id, version: saved.edition.version, kept: describeSpecimen(saved.edition.specimen), confirm: `Reverted "${saved.edition.name}" (${reverted.note || 'previous version restored'}).` }
  }
  if (action === 'remove') {
    await deleteEdition(ctx.vaultRoot, edition.id)
    return { ok: true, id: edition.id, removed: true, confirm: `Removed "${edition.name}".` }
  }
  return { ok: false, error: `Unsupported action: ${action}` }
}

async function handleSimpleToggleAction(action, args, ctx) {
  const query = args.id || args.name
  const edition = await resolveEditionByQuery(ctx.vaultRoot, query)
  if (edition) return toggleEditionEntry(action, edition, args, ctx)
  const legacyResult = await handleLegacyToggleAction(action, query, ctx.vaultRoot)
  return legacyResult || { ok: false, error: 'Could not find that Edition.' }
}

async function handleRunAction(args, toolCtx) {
  const edition = await resolveEditionByQuery(toolCtx.vaultRoot, args.id || args.name)
  if (!edition) return { ok: false, error: 'Could not find that Edition.' }
  const zone = edition.schedule?.timezone || toolCtx.timeZone || machineTimeZone()
  const dayKey = getLocalDateParts(toolCtx.now, zone).dayKey
  const surfaceId = args.destination === 'current' && toolCtx.surfaceId
    ? toolCtx.surfaceId
    : targetSurfaceForRun(edition, dayKey, toolCtx.surfaceId)
  const job = await enqueueEditionJob({
    kv: toolCtx.kv,
    edition,
    surfaceId,
    runDate: dayKey,
    preview: true,
    poke: toolCtx.poke,
  })
  return { ok: true, id: edition.id, jobId: job.jobId, surfaceId, confirm: `Started a fresh "${edition.name}" for ${surfaceId}.` }
}

const EDITION_ACTION_HANDLERS = {
  starters: () => ({ ok: true, starters: listStarterEditions() }),
  clone_starter: handleCloneStarterAction,
  save: handleSaveAction,
  update: handleUpdateAction,
  list: (_args, ctx) => handleListAction(ctx),
  discard_pending: handleDiscardPendingAction,
  run: handleRunAction,
}

/** Run the `editions` Em tool in a local turn. */
export async function runEditionsTool(args = {}, ctx = {}) {
  const action = String(args.action || '').trim()
  const toolCtx = { ...ctx, now: ctx.now instanceof Date ? ctx.now : new Date() }
  const handler = EDITION_ACTION_HANDLERS[action]
  if (handler) return handler(args, toolCtx)
  return handleSimpleToggleAction(action, args, toolCtx)
}

async function tryScheduleSingleEdition(edition, { kv, now }) {
  if (!edition.enabled || !edition.schedule?.cron) return null
  const check = todaySchedulePassed(edition, now)
  if (!check?.onDay || !check.passed) return null
  if ((edition.skipDates || []).includes(check.dayKey)) return null

  const lockKey = editionRunLockKey(edition.id, check.dayKey)
  if (await kv.get(lockKey).catch(() => null)) return null
  if (!(await acquireRecipeRunLock(kv, LOCAL_USER, `edition:${edition.id}`, check.dayKey))) return null

  const surfaceId = targetSurfaceForRun(edition, check.dayKey)
  const job = await createEditionJob(kv, {
    surfaceId,
    title: edition.name,
    editionId: edition.id,
    targetDate: check.dayKey,
    timezone: edition.schedule.timezone || machineTimeZone(),
  })
  await kv.set(lockKey, { status: 'enqueued', jobId: job.jobId, surfaceId, at: now.toISOString() })
  return { editionId: edition.id, jobId: job.jobId, surfaceId }
}

/** Scan all vault Editions and enqueue any scheduled one due today (once per day). */
export async function scanDueEditions({ vaultRoot, kv, now = new Date(), env = process.env, ctx = null, log = console } = {}) {
  const runtimeCtx = ctx ? { ...ctx, env: ctx.env || env } : { env }
  if (!(await editionsEnabledForVault(vaultRoot, runtimeCtx))) return []
  const editions = await listEditions(vaultRoot).catch(() => [])
  const started = []
  for (const edition of editions) {
    const item = await tryScheduleSingleEdition(edition, { kv, now })
    if (item) started.push(item)
  }
  if (started.length) log.info?.(`[a6 editions] started ${started.length} scheduled edition(s)`)
  return started
}

function applyFinishedEditionToJob(job, result) {
  job.canvasQueue = (result.ops || []).map((op) => ({
    opId: op.opId || randomUUID(),
    actionType: op.actionType,
    params: op.params,
  }))
  job.summary = result.summary
  job.learnedNote = result.learnedNote || null
  job.sourceUrls = result.sourceUrls || []
  job.webSearch = result.webSearch
  job.status = 'done'
  job.phase = 'done'
  const count = job.canvasQueue.length
  job.logs = [
    ...(job.logs || []),
    ...(result.learnedNote ? [result.learnedNote] : []),
    ...(result.webSearch ? [result.webSearch.message] : []),
    `Ready (${count} item${count === 1 ? '' : 's'})`,
  ]
}

/** Advance one `jobType: 'edition'` job inside the local job runner. */
export async function executeLocalEditionJob(job, _apiKey, { vaultRoot, ctx = {}, surfaceStore = null } = {}) {
  if (job.phase === 'queued') {
    job.status = 'running'
    job.phase = 'compose'
    job.logs = [...(job.logs || []), `Preparing Edition "${job.title}"`]
    return
  }

  const edition = await readEdition(vaultRoot, job.editionId)
  if (!edition) {
    job.status = 'failed'
    job.phase = 'done'
    job.error = `Edition "${job.editionId}" no longer exists.`
    job.logs = [...(job.logs || []), `Failed: ${job.error}`]
    return
  }

  const now = typeof ctx.clock === 'function' ? ctx.clock() : new Date()
  const tz = job.timezone || ctx.timeZone || machineTimeZone()
  const result = await runEdition({
    edition,
    vaultRoot,
    surfaceId: job.surfaceId,
    surfaceStore,
    runDate: job.targetDate || getLocalDateParts(now, tz).dayKey,
    jobId: job.jobId,
    preview: Boolean(job.preview),
    ctx,
    now,
    timeZone: tz,
  })
  applyFinishedEditionToJob(job, result)
}
