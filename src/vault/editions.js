import { existsSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteJson } from '../lib/atomic-write.js'
import { vaultPaths } from '../lib/paths.js'

/**
 * Editions live in the vault at `editions/{id}.json`, next to `styles/{id}.json`.
 *
 * Each file is plain, human-readable JSON: one sentence of intent, a lossless
 * snapshot of the example shapes on the canvas (normalized to `(0, 0)`), an
 * optional schedule and destination, a short version history for 1-step revert,
 * and quiet outcome counters for A/B comparison against legacy form recipes.
 */

export const EDITION_FORMAT = 'a6-edition-v1'
export const MAX_EDITION_HISTORY = 10
export const MAX_SPECIMEN_SHAPES = 40
export const SLOT_ROLES = Object.freeze(['keep', 'rewrite', 'date', 'image'])
const ROLE_SET = new Set(SLOT_ROLES)

/**
 * Env-only feature flag for Editions (A6-648), off by default.
 * Vault-aware callers should use `editionsEnabledForVault` in
 * `src/runtime/experimental-settings.js` so `experimental.json` is respected.
 *
 * - Explicit `A6_EDITIONS=1|true|on` enables Editions.
 * - Unset or `0|false|off`: Editions are off unless turned on in
 *   Settings → Experimental. Saved recipe schedules still run either way.
 */
export function editionsEnabled(env = process.env) {
  const raw = String(env?.A6_EDITIONS ?? '').trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'on'
}

export function slugifyEditionId(value) {
  const slug = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return slug || 'edition'
}

function editionPath(vaultRoot, id) {
  return join(vaultPaths(vaultRoot).editions, `${slugifyEditionId(id)}.json`)
}

function finiteNumber(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function normalizeSlotRole(role) {
  return ROLE_SET.has(role) ? role : 'keep'
}

function normalizeSpecimenShape(raw, index) {
  if (!raw || typeof raw !== 'object' || !raw.type) return null
  const slotId = String(raw.slotId || `s${index + 1}`).trim() || `s${index + 1}`
  return {
    slotId,
    role: normalizeSlotRole(raw.role),
    type: String(raw.type),
    dx: Math.round(finiteNumber(raw.dx, 0)),
    dy: Math.round(finiteNumber(raw.dy, 0)),
    w: Math.max(1, Math.round(finiteNumber(raw.w, 200))),
    h: Math.max(1, Math.round(finiteNumber(raw.h, 100))),
    ...(finiteNumber(raw.rotation, 0) ? { rotation: finiteNumber(raw.rotation, 0) } : {}),
    parentSlotId: raw.parentSlotId ? String(raw.parentSlotId) : null,
    props: raw.props && typeof raw.props === 'object' ? { ...raw.props } : {},
    ...(raw.bindings && typeof raw.bindings === 'object' ? { bindings: { ...raw.bindings } } : {}),
    ...(raw.example && typeof raw.example === 'object' ? { example: { ...raw.example } } : {}),
  }
}

export function normalizeSpecimen(raw = {}) {
  const list = Array.isArray(raw?.shapes) ? raw.shapes : []
  const shapes = list
    .slice(0, MAX_SPECIMEN_SHAPES)
    .map((shape, index) => normalizeSpecimenShape(shape, index))
    .filter(Boolean)
  const w = Math.max(1, Math.round(finiteNumber(raw?.bounds?.w, maxExtent(shapes, 'dx', 'w'))))
  const h = Math.max(1, Math.round(finiteNumber(raw?.bounds?.h, maxExtent(shapes, 'dy', 'h'))))
  return {
    bounds: { w, h },
    shapes,
    ...(raw?.thumbnailAsset ? { thumbnailAsset: String(raw.thumbnailAsset) } : {}),
  }
}

function maxExtent(shapes, offsetKey, sizeKey) {
  if (!shapes.length) return 1
  return Math.max(...shapes.map((shape) => (shape[offsetKey] || 0) + (shape[sizeKey] || 0)), 1)
}

function normalizeDestination(raw) {
  if (raw?.kind === 'board' && typeof raw.boardId === 'string' && raw.boardId.trim()) {
    return { kind: 'board', boardId: raw.boardId.trim() }
  }
  return { kind: 'daily' }
}

function normalizeEditionSchedule(raw) {
  if (!raw || typeof raw !== 'object' || !raw.cron) return null
  return {
    type: String(raw.type || 'daily'),
    time: String(raw.time || ''),
    timezone: String(raw.timezone || 'UTC'),
    daysOfWeek: Array.isArray(raw.daysOfWeek) ? raw.daysOfWeek.filter(Number.isInteger) : [],
    cron: String(raw.cron),
    human: String(raw.human || ''),
  }
}

function normalizePlacement(raw) {
  if (!raw || typeof raw !== 'object') return { x: 120, y: 120 }
  return {
    x: Math.round(finiteNumber(raw.x, 120)),
    y: Math.round(finiteNumber(raw.y, 120)),
  }
}

function normalizeMetrics(raw) {
  const m = raw && typeof raw === 'object' ? raw : {}
  const count = (key) => Math.max(0, Math.round(finiteNumber(m[key], 0)))
  return {
    runs: count('runs'),
    kept: count('kept'),
    edited: count('edited'),
    dismissed: count('dismissed'),
    discarded: count('discarded'),
  }
}

function normalizeHistoryEntry(entry) {
  if (!entry || typeof entry !== 'object' || !entry.specimen) return null
  return {
    version: Math.max(1, Math.round(finiteNumber(entry.version, 1))),
    at: String(entry.at || ''),
    note: String(entry.note || '').slice(0, 240),
    specimen: normalizeSpecimen(entry.specimen),
  }
}

function normalizeLastDelivered(raw) {
  if (!raw || typeof raw !== 'object' || !raw.surfaceId || !Array.isArray(raw.shapes)) return null
  return {
    surfaceId: String(raw.surfaceId),
    runDate: String(raw.runDate || ''),
    deliveredAt: String(raw.deliveredAt || ''),
    jobId: raw.jobId ? String(raw.jobId) : null,
    version: Math.max(1, Math.round(finiteNumber(raw.version, 1))),
    learnedApplied: Boolean(raw.learnedApplied),
    shapes: raw.shapes.filter((shape) => shape && typeof shape === 'object' && shape.shapeId && shape.slotId),
  }
}

export function normalizeEdition(raw = {}, { id } = {}) {
  const name = String(raw.name || 'Edition').trim().slice(0, 80) || 'Edition'
  const resolvedId = slugifyEditionId(id || raw.id || name)
  const skipDates = [...new Set((Array.isArray(raw.skipDates) ? raw.skipDates : []).map(String).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort()
  const history = (Array.isArray(raw.history) ? raw.history : [])
    .map(normalizeHistoryEntry)
    .filter(Boolean)
    .slice(-MAX_EDITION_HISTORY)

  return {
    format: EDITION_FORMAT,
    id: resolvedId,
    name,
    intent: String(raw.intent || '').trim().slice(0, 800),
    enabled: raw.enabled !== false,
    schedule: normalizeEditionSchedule(raw.schedule),
    skipDates,
    destination: normalizeDestination(raw.destination),
    placement: normalizePlacement(raw.placement),
    version: Math.max(1, Math.round(finiteNumber(raw.version, 1))),
    specimen: normalizeSpecimen(raw.specimen),
    history,
    lastDelivered: normalizeLastDelivered(raw.lastDelivered),
    metrics: normalizeMetrics(raw.metrics),
    ...(raw.lastLearnedNote ? { lastLearnedNote: String(raw.lastLearnedNote).slice(0, 240) } : {}),
    createdAt: String(raw.createdAt || new Date().toISOString()),
    updatedAt: String(raw.updatedAt || new Date().toISOString()),
  }
}

export async function readEdition(vaultRoot, id) {
  const abs = editionPath(vaultRoot, id)
  if (!existsSync(abs)) return null
  try {
    const raw = JSON.parse(await readFile(abs, 'utf8'))
    return normalizeEdition(raw, { id: raw.id || id })
  } catch {
    return null
  }
}

export async function saveEdition(vaultRoot, edition) {
  const now = new Date().toISOString()
  const normalized = normalizeEdition({
    ...edition,
    createdAt: edition?.createdAt || now,
    updatedAt: now,
  })
  const abs = editionPath(vaultRoot, normalized.id)
  const replaced = existsSync(abs)
  await atomicWriteJson(abs, normalized, { keepBak: replaced })
  return {
    id: normalized.id,
    relpath: `editions/${normalized.id}.json`,
    replaced,
    edition: normalized,
  }
}

export async function listEditions(vaultRoot) {
  const dir = vaultPaths(vaultRoot).editions
  if (!existsSync(dir)) return []
  const files = (await readdir(dir)).filter((name) => name.endsWith('.json')).sort()
  const editions = await Promise.all(files.map((name) => readEdition(vaultRoot, name.slice(0, -5))))
  return editions.filter(Boolean)
}

export async function deleteEdition(vaultRoot, id) {
  const abs = editionPath(vaultRoot, id)
  if (!existsSync(abs)) return false
  await rm(abs, { force: true })
  return true
}
