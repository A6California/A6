import { listEditions, readEdition, saveEdition } from '../vault/editions.js'
import {
  describeNextRun,
  describeSchedule,
  machineTimeZone,
  readVaultSchedules,
  removeSchedule,
  setScheduleEnabled,
} from '../vault/schedules.js'
import { parseSimpleCron } from '../../server/agent-v2/recipes/recipeStore.js'
import { describeSpecimen } from '../editions/specimen.js'
import { readBoardTitle } from './board-title.js'
import { runEditionsTool } from './local-editions.js'
import { createVaultKv } from './vault-kv.js'
import { readJsonBody } from './request.js'

/**
 * Local HTTP routes for Settings → Editions:
 *
 *   GET  /api/editions         saved Editions, waiting/running jobs, and older schedules
 *   POST /api/editions/action  pause, resume, run, revert, remove, discard_pending, or toggle an older schedule
 */

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function shapeFill(shape) {
  const color = shape?.props?.background || shape?.props?.color || shape?.props?.fill
  return typeof color === 'string' && color.startsWith('#') ? color : null
}

function primarySwatch(specimen) {
  const shapes = specimen?.shapes || []
  const primary = shapes.find((s) => s.role === 'rewrite') || shapes[0]
  return primary ? shapeFill(primary) : null
}

function buildSpecimenPreview(specimen) {
  const shapes = (specimen?.shapes || []).slice(0, 12).map((shape) => ({
    dx: Math.round(shape.dx || 0),
    dy: Math.round(shape.dy || 0),
    w: Math.max(1, Math.round(shape.w || 1)),
    h: Math.max(1, Math.round(shape.h || 1)),
    type: String(shape.type || 'document'),
    role: String(shape.role || 'keep'),
    fill: shapeFill(shape),
  }))
  return {
    w: Math.max(1, Math.round(specimen?.bounds?.w || 1)),
    h: Math.max(1, Math.round(specimen?.bounds?.h || 1)),
    shapes,
  }
}

function scheduleSpec(schedule) {
  if (!schedule?.cron) return null
  const parsed = parseSimpleCron(schedule.cron)
  if (!parsed) {
    const days = Array.isArray(schedule.daysOfWeek) ? schedule.daysOfWeek.filter(Number.isInteger) : []
    return { time: String(schedule.time || ''), days }
  }
  const minute = [...(parsed.minute.values || [0])][0] ?? 0
  const hour = [...(parsed.hour.values || [0])][0] ?? 0
  const days = parsed.dayOfWeek.any ? [0, 1, 2, 3, 4, 5, 6] : [...parsed.dayOfWeek.values].sort((a, b) => a - b)
  return {
    time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    days,
  }
}

async function resolveDestination(vaultRoot, destination) {
  if (destination?.kind !== 'board' || !destination.boardId) {
    return { destinationKind: 'daily', destination: 'Daily board', destinationBoardId: null }
  }
  const boardId = destination.boardId
  const title = await readBoardTitle(vaultRoot, boardId).catch(() => null)
  const fallback = boardId === 'home' ? 'Inbox' : boardId.replace(/^project-/, '')
  return {
    destinationKind: 'board',
    destination: title || fallback,
    destinationBoardId: boardId,
  }
}

function shortScheduleLabel(whenText) {
  return String(whenText || '')
    .replace(/, while A6 is open\s*[—–-][\s\S]*$/i, '')
    .trim()
}

async function formatEditionRow(item, now, vaultRoot) {
  const entry = item.schedule?.cron
    ? { schedule: item.schedule.cron, timezone: item.schedule.timezone || machineTimeZone(), enabled: item.enabled }
    : null
  const when = entry ? shortScheduleLabel(describeSchedule(entry)) : 'On demand'
  const dest = await resolveDestination(vaultRoot, item.destination)
  return {
    id: item.id,
    name: item.name,
    intent: item.intent || '',
    enabled: item.enabled !== false,
    scheduled: Boolean(entry),
    schedule: scheduleSpec(item.schedule),
    when,
    nextRun: entry && item.enabled !== false ? describeNextRun(entry, { now }) : null,
    ...dest,
    kept: describeSpecimen(item.specimen),
    swatch: primarySwatch(item.specimen),
    specimenPreview: buildSpecimenPreview(item.specimen),
    version: item.version,
    canRevert: Array.isArray(item.history) && item.history.length > 0,
    lastLearnedNote: item.lastLearnedNote || null,
    skipDates: item.skipDates || [],
    metrics: item.metrics || { runs: 0, kept: 0, edited: 0, dismissed: 0, discarded: 0 },
  }
}

function formatLegacyRow(entry, recipeById, now) {
  const id = entry.userRecipeId || entry.recipeId
  const def = recipeById.get(id)
  const cfg = def?.recipeConfig || entry.recipeConfig || {}
  const enabled = entry.enabled !== false
  const name = cfg.name || entry.params?.name || id
  const intent = String(cfg.intent || cfg.task?.prompt || cfg.description || '').trim()
  const scheduleObj = { schedule: entry.schedule, timezone: entry.timezone || machineTimeZone(), enabled }
  return {
    id,
    name,
    intent,
    enabled,
    when: shortScheduleLabel(describeSchedule(scheduleObj)),
    nextRun: enabled ? describeNextRun(scheduleObj, { now }) : null,
  }
}

async function listLegacySchedules(vaultRoot, now) {
  const state = await readVaultSchedules(vaultRoot).catch(() => null)
  if (!state?.enrollments?.length) return []
  const recipeById = new Map((state.userRecipes || []).map((item) => [item?.id, item]))
  return state.enrollments
    .filter((entry) => entry && (entry.userRecipeId || entry.recipeId))
    .map((entry) => formatLegacyRow(entry, recipeById, now))
}

async function listPendingRuns(jobRunner) {
  if (!jobRunner?.readyBoards) return []
  const boards = await jobRunner.readyBoards().catch(() => [])
  return boards.flatMap((board) => (board.jobs || []).map((job) => ({
    jobId: job.jobId,
    title: job.title,
    surfaceId: board.surfaceId,
    boardTitle: board.title,
    status: 'ready',
  })))
}

async function readEditionsSnapshot(vaultRoot, ctx = {}) {
  const now = typeof ctx.clock === 'function' ? ctx.clock() : new Date()
  const [rawEditions, legacySchedules, pendingRuns] = await Promise.all([
    listEditions(vaultRoot).catch(() => []),
    listLegacySchedules(vaultRoot, now),
    listPendingRuns(ctx.jobRunner),
  ])
  const editions = await Promise.all(rawEditions.map((item) => formatEditionRow(item, now, vaultRoot)))
  return { editions, legacySchedules, pendingRuns }
}

async function runLegacySettingsAction(action, id, vaultRoot) {
  if (!id) return { status: 400, body: { ok: false, error: 'Schedule id is required.' } }
  if (action === 'legacy_remove') {
    const removed = await removeSchedule(vaultRoot, id)
    return { status: removed ? 200 : 404, body: { ok: removed, id } }
  }
  const enabled = action === 'legacy_resume'
  const updated = await setScheduleEnabled(vaultRoot, id, enabled)
  return { status: updated ? 200 : 404, body: { ok: updated, id, enabled } }
}

async function toggleEditionEnabled(action, id, vaultRoot) {
  const edition = await readEdition(vaultRoot, id)
  if (!edition) return { status: 404, body: { ok: false, error: 'Edition not found.' } }
  const saved = await saveEdition(vaultRoot, { ...edition, enabled: action === 'resume' })
  return { status: 200, body: { ok: true, id: saved.id, enabled: saved.edition.enabled } }
}

const LEGACY_ACTIONS = new Set(['legacy_pause', 'legacy_resume', 'legacy_remove'])
const TOOL_ACTIONS = new Set(['run', 'revert', 'remove', 'discard_pending'])

async function runSettingsAction(body, vaultRoot, ctx) {
  const action = String(body?.action || '').trim()
  const id = String(body?.id || '').trim()

  if (LEGACY_ACTIONS.has(action)) return runLegacySettingsAction(action, id, vaultRoot)
  if (action === 'pause' || action === 'resume') return toggleEditionEnabled(action, id, vaultRoot)
  if (!TOOL_ACTIONS.has(action)) return { status: 400, body: { ok: false, error: `Unsupported action: ${action}` } }

  const kv = createVaultKv(vaultRoot, ctx)
  const result = await runEditionsTool(
    { action, id: id || undefined, jobId: body?.jobId ? String(body.jobId) : undefined },
    {
      vaultRoot,
      kv,
      jobRunner: ctx.jobRunner,
      poke: () => ctx.jobRunner?.poke(),
      now: typeof ctx.clock === 'function' ? ctx.clock() : new Date(),
      timeZone: ctx.timeZone,
      ctx,
    },
  )
  return { status: result?.ok ? 200 : 400, body: result }
}

export async function handleEditionsApi(req, res, vaultRoot, ctx = {}) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname

  if (req.method === 'GET' && path === '/api/editions') {
    send(res, 200, await readEditionsSnapshot(vaultRoot, ctx))
    return true
  }

  if (req.method === 'POST' && path === '/api/editions/action') {
    const body = await readJsonBody(req)
    const outcome = await runSettingsAction(body, vaultRoot, ctx)
    const snapshot = await readEditionsSnapshot(vaultRoot, ctx)
    send(res, outcome.status, { ...outcome.body, ...snapshot })
    return true
  }

  return false
}
