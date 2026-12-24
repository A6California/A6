/**
 * Short-lived continuity gists from recent Voice Em calls.
 * Stored strictly in OS app-data (`voice-gists.json`), never in the vault.
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteJson } from '../lib/atomic-write.js'
import { vaultAppData } from '../lib/paths.js'

export const VOICE_GISTS_FILE = 'voice-gists.json'
export const VOICE_GIST_TTL_MS = 24 * 60 * 60 * 1000
const MAX_GISTS_PER_SCOPE = 2
const MAX_GIST_CHARS = 220

const writeQueues = new Map()

function inTurn(file, work) {
  const run = (writeQueues.get(file) || Promise.resolve()).then(work, work)
  const settled = run.catch(() => {})
  writeQueues.set(file, settled)
  settled.then(() => {
    if (writeQueues.get(file) === settled) writeQueues.delete(file)
  })
  return run
}

export function voiceGistsPath(vaultRoot, env = process.env, platform = process.platform) {
  return join(vaultAppData(vaultRoot, env, platform), VOICE_GISTS_FILE)
}

function normalizeScope(surfaceId) {
  return String(surfaceId || '').trim() || 'desk'
}

function pruneEntries(raw, nowMs) {
  const list = Array.isArray(raw) ? raw : []
  return list
    .filter((entry) => entry && typeof entry.gist === 'string' && entry.gist.trim() && nowMs - Number(entry.at || 0) <= VOICE_GIST_TTL_MS)
    .sort((a, b) => Number(b.at || 0) - Number(a.at || 0))
}

async function persistPrunedGists(file, pruned) {
  await inTurn(file, () => atomicWriteJson(file, { entries: pruned }, { keepBak: false })).catch(() => {})
}

async function readAllGists(vaultRoot, ctx = {}, nowMs = Date.now(), { persistPruned = true } = {}) {
  if (!vaultRoot) return []
  const file = voiceGistsPath(vaultRoot, ctx.env, ctx.platform)
  if (!existsSync(file)) return []
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    const rawEntries = Array.isArray(raw?.entries) ? raw.entries : []
    const pruned = pruneEntries(rawEntries, nowMs)
    if (persistPruned && pruned.length < rawEntries.length) {
      await persistPrunedGists(file, pruned)
    }
    return pruned
  } catch {
    return []
  }
}

/** Save a compact voice-call gist for continuity across voice & written Em turns. */
export async function saveVoiceGist(vaultRoot, { surfaceId = '', gist = '', boardTitle = '', at = Date.now() } = {}, ctx = {}) {
  const clean = String(gist || '').replace(/\s+/g, ' ').trim().slice(0, MAX_GIST_CHARS)
  if (!vaultRoot || !clean) return null
  const scope = normalizeScope(surfaceId)
  const file = voiceGistsPath(vaultRoot, ctx.env, ctx.platform)
  const entry = {
    scope,
    surfaceId: String(surfaceId || '').trim(),
    boardTitle: String(boardTitle || '').trim().slice(0, 80),
    gist: clean,
    at: Number.isFinite(Number(at)) ? Number(at) : Date.now(),
  }
  await inTurn(file, async () => {
    const existing = await readAllGists(vaultRoot, ctx, entry.at, { persistPruned: false })
    const sameScope = existing.filter((item) => item.scope === scope).slice(0, MAX_GISTS_PER_SCOPE - 1)
    const otherScopes = existing.filter((item) => item.scope !== scope).slice(0, 10)
    await atomicWriteJson(file, { entries: [entry, ...sameScope, ...otherScopes] }, { keepBak: false })
  })
  return entry
}

/** Return non-expired voice gists (optionally scoped to a specific board or desk). */
export async function readRecentVoiceGists(vaultRoot, { surfaceId = null, limit = 2, now = Date.now() } = {}, ctx = {}) {
  const entries = await readAllGists(vaultRoot, ctx, now)
  const filtered = surfaceId === null
    ? entries
    : entries.filter((item) => item.scope === normalizeScope(surfaceId))
  return filtered.slice(0, Math.max(0, limit))
}

/** Compact one-line-per-call text suitable for Em memory recall within a strict character cap. */
export async function formatRecentVoiceGistText(vaultRoot, { surfaceId = null, maxChars = MAX_GIST_CHARS, now = Date.now() } = {}, ctx = {}) {
  const entries = await readRecentVoiceGists(vaultRoot, { surfaceId, limit: 2, now }, ctx)
  if (!entries.length) return ''
  const lines = entries.map((item) => {
    const label = item.boardTitle || (item.scope === 'desk' ? 'Home Desk' : item.scope)
    return `- (${label}) ${item.gist}`
  })
  const joined = lines.join('\n')
  return joined.length <= maxChars ? joined : `${joined.slice(0, maxChars - 1).trimEnd()}…`
}
