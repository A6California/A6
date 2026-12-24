import { carryRowExtras, mergeConversationOnSave } from '../museConversationAppend.js'
import { isCanvasSyncSurfaceId } from '../../../shared/museSurfaceIdentity.js'
import {
  PORTRAIT_BODY_CHAR_CAP,
  PORTRAIT_TTL_SECONDS,
  normalizePortraitRecord,
  portraitKey,
} from './portrait.js'

/**
 * Unified Surface Store
 *
 * Single KV-backed store that joins conversation, episodes, and canvas
 * context under one surface key. Replaces 7 scattered subsystems with
 * one coherent read/write surface.
 *
 * Key pattern: surface:{userId}:{surfaceId}
 *
 * Under this key, a JSON object holds:
 *   - conversation: message history for this surface
 *   - episodes: session summaries scoped to this surface
 *   - canvasSnapshot: latest shape state (from native store)
 *   - meta: derived themes, clusters, spatial summaries
 *   - lastUpdated: ISO timestamp
 *
 * User facts (cross-surface identity) remain global at user-facts:{userId}.
 * Portrait blob (Option A always-on) lives at user-portrait:{userId}.
 *
 * Surface index: user-surfaces:{userId} → [{ surfaceId, surfaceLabel, lastUpdated }]
 * Updated on every saveSurface call (fire-and-forget). Powers cross-surface recall.
 */

/**
 * @param {Object} kv - Vercel KV client instance
 */
export function createSurfaceStore(kv) {
  const SURFACE_TTL = 60 * 60 * 24 * 365 // 1 year
  const FACTS_TTL = 60 * 60 * 24 * 365
  const INDEX_TTL = 60 * 60 * 24 * 365
  const MAX_FACTS = 100
  const MAX_MESSAGES = 100
  const MAX_EPISODES_PER_SURFACE = 50
  const MAX_SURFACES_IN_INDEX = 50

  function surfaceKey(userId, surfaceId) {
    return `surface:${userId}:${surfaceId}`
  }

  function factsKey(userId) {
    return `user-facts:${userId}`
  }

  function surfaceIndexKey(userId) {
    return `user-surfaces:${userId}`
  }

  // ── Surface CRUD ──────────────────────────────────────────────────────

  async function getSurface(userId, surfaceId) {
    const key = surfaceKey(userId, surfaceId)
    const data = await kv.get(key).catch(() => null)
    return data || createEmptySurface(surfaceId)
  }

  async function saveSurface(userId, surfaceId, surface) {
    const key = surfaceKey(userId, surfaceId)
    const toSave = {
      ...surface,
      lastUpdated: new Date().toISOString(),
    }
    await kv.set(key, toSave, { ex: SURFACE_TTL })

    // Await the index write so callers (and tests) can delete app-data immediately
    // after save. A late fire-and-forget write races `rm` with ENOTEMPTY on kv/.
    // Failure is still non-critical — the index can be slightly stale.
    try {
      await updateSurfaceIndex(userId, surfaceId, toSave)
    } catch {
      /* ignore */
    }

    return toSave
  }

  function createEmptySurface(surfaceId) {
    return {
      surfaceId,
      conversation: [],
      episodes: [],
      canvasSnapshot: null,
      meta: {},
      lastUpdated: null,
    }
  }

  // ── Conversation ──────────────────────────────────────────────────────

  async function saveConversation(userId, surfaceId, messages) {
    const surface = await getSurface(userId, surfaceId)
    const existing = surface.conversation || []
    const merged = carryRowExtras(existing, mergeConversationOnSave(existing, messages))
    surface.conversation = pruneMessages(merged, MAX_MESSAGES)
    return saveSurface(userId, surfaceId, surface)
  }

  async function getConversation(userId, surfaceId) {
    const surface = await getSurface(userId, surfaceId)
    return surface.conversation || []
  }

  // ── Episodes (surface-scoped) ─────────────────────────────────────────

  async function addEpisode(userId, surfaceId, episode) {
    const surface = await getSurface(userId, surfaceId)
    const existing = surface.episodes || []
    const merged = mergeEpisode(existing, episode)
    const cappedWatchers = capWatcherOriginEpisodes(merged, 8)
    surface.episodes = cappedWatchers.slice(0, MAX_EPISODES_PER_SURFACE)
    return saveSurface(userId, surfaceId, surface)
  }

  async function getEpisodes(userId, surfaceId) {
    const surface = await getSurface(userId, surfaceId)
    return surface.episodes || []
  }

  // ── Canvas Snapshot ───────────────────────────────────────────────────

  async function saveCanvasSnapshot(userId, surfaceId, snapshot) {
    const surface = await getSurface(userId, surfaceId)
    surface.canvasSnapshot = snapshot
    return saveSurface(userId, surfaceId, surface)
  }

  // ── Surface Meta (derived data: themes, clusters, spatial) ────────────

  async function updateSurfaceMeta(userId, surfaceId, metaUpdates) {
    const surface = await getSurface(userId, surfaceId)
    surface.meta = { ...(surface.meta || {}), ...metaUpdates }
    return saveSurface(userId, surfaceId, surface)
  }

  // ── Full Surface Context (one read for agent) ─────────────────────────

  async function getSurfaceContext(userId, surfaceId) {
    return getSurface(userId, surfaceId)
  }

  // ── User Facts (global, cross-surface) ────────────────────────────────

  async function getFacts(userId) {
    const key = factsKey(userId)
    const stored = await kv.get(key).catch(() => null)
    return Array.isArray(stored) ? stored : []
  }

  async function getPortrait(userId) {
    const raw = await kv.get(portraitKey(userId)).catch(() => null)
    return normalizePortraitRecord(raw)
  }

  async function savePortrait(userId, portrait) {
    const requestedGeneratedAt = portrait?.generatedAt
    const generatedAt = typeof requestedGeneratedAt === 'string' && Number.isFinite(Date.parse(requestedGeneratedAt))
      ? new Date(requestedGeneratedAt).toISOString()
      : new Date(Number.isFinite(Number(requestedGeneratedAt)) ? Number(requestedGeneratedAt) : Date.now()).toISOString()
    const sourceIds = Array.isArray(portrait?.sourceIds)
      ? [...new Set(portrait.sourceIds.map(String).filter(Boolean))].slice(0, 100)
      : []
    const diff = portrait?.diff && typeof portrait.diff === 'object'
      ? {
          addedIds: Array.isArray(portrait.diff.addedIds) ? portrait.diff.addedIds.map(String).slice(0, 100) : [],
          removedIds: Array.isArray(portrait.diff.removedIds) ? portrait.diff.removedIds.map(String).slice(0, 100) : [],
          retainedIds: Array.isArray(portrait.diff.retainedIds) ? portrait.diff.retainedIds.map(String).slice(0, 100) : [],
        }
      : null
    const record = {
      version: Math.max(1, Number(portrait?.version) || 1),
      text: String(portrait?.text || '').trim().slice(0, PORTRAIT_BODY_CHAR_CAP),
      updatedAt: Date.now(),
      generatedAt,
      source: typeof portrait?.source === 'string' && portrait.source ? portrait.source : 'dream',
      revision: Math.max(1, Number(portrait?.revision) || 1),
      sourceIds,
      sourceCount: sourceIds.length,
      reason: String(portrait?.reason || 'relationship_refresh').trim().slice(0, 240),
      diff,
    }
    if (!record.text) return null
    await kv.set(portraitKey(userId), record, { ex: PORTRAIT_TTL_SECONDS })
    return record
  }

  async function deletePortrait(userId) {
    await kv.del(portraitKey(userId))
  }

  async function saveFact(userId, fact) {
    const key = factsKey(userId)
    const existing = await getFacts(userId)
    const newFact = {
      id: `fact_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      ...fact,
      createdAt: new Date().toISOString(),
      source: fact.source || 'agent',
    }
    const updated = [...existing, newFact]
    const capped = capFacts(updated, MAX_FACTS)
    await kv.set(key, capped, { ex: FACTS_TTL })
    if (newFact.source === 'user' || newFact.source === 'explicit_tool' || newFact.status === 'approved') {
      await deletePortrait(userId).catch(() => {})
    }
    return newFact
  }

  /**
   * Change saved facts: `edits` maps a fact id to its new content, or to null to
   * remove it. Returns the facts as they were, for the ones it changed.
   */
  async function editFacts(userId, edits) {
    const existing = await getFacts(userId)
    const changed = existing.filter((fact) => edits.has(String(fact.id)))
    if (!changed.length) return []
    const next = existing
      .filter((fact) => edits.get(String(fact.id)) !== null)
      .map((fact) => (edits.has(String(fact.id)) ? { ...fact, content: edits.get(String(fact.id)) } : fact))
    await kv.set(factsKey(userId), next, { ex: FACTS_TTL })
    await deletePortrait(userId).catch(() => {})
    return changed
  }

  async function observeInferredFact(userId, factId, surfaceId, { confidence } = {}) {
    const key = factsKey(userId)
    const existing = await getFacts(userId)
    const surface = String(surfaceId || '').trim().slice(0, 240)
    if (!surface) return null
    let observed = null
    const updated = existing.map((fact) => {
      if (fact.id !== factId || !['agent', 'auto', 'consolidation', 'turn_processor'].includes(fact.source)) {
        return fact
      }
      const priorEvidenceIds = Array.isArray(fact.evidenceIds) ? fact.evidenceIds : []
      const priorEvidenceSurfaces = Array.isArray(fact.evidenceSurfaces) ? fact.evidenceSurfaces : []
      const evidenceIds = [...new Set([...priorEvidenceIds, `surface:${surface}`])].slice(-20)
      const evidenceSurfaces = [...new Set([...priorEvidenceSurfaces, surface])].slice(-20)
      const priorConfidence = Number(fact.confidence)
      const observedConfidence = Number(confidence)
      observed = {
        ...fact,
        status: fact.status || 'candidate',
        confidence: Math.max(
          Number.isFinite(priorConfidence) ? priorConfidence : 0,
          Number.isFinite(observedConfidence) ? observedConfidence : 0,
        ),
        evidenceIds,
        evidenceSurfaces,
        evidenceCount: evidenceSurfaces.length,
        lastSeenAt: new Date().toISOString(),
      }
      return observed
    })
    if (!observed) return null
    await kv.set(key, updated, { ex: FACTS_TTL })
    return observed
  }

  // ── Surface Index (cross-surface recall) ──────────────────────────────

  /**
   * Update the per-user surface index entry for one surface.
   * Called fire-and-forget from saveSurface.
   */
  async function updateSurfaceIndex(userId, surfaceId, surface) {
    const key = surfaceIndexKey(userId)
    const existing = (await kv.get(key).catch(() => null)) || []
    const now = surface.lastUpdated || new Date().toISOString()

    // Upsert this surface's entry
    const filtered = existing.filter(e => e.surfaceId !== surfaceId)
    const entry = {
      surfaceId,
      surfaceLabel: surface.meta?.label || surfaceId,
      lastUpdated: now,
    }
    const updated = [entry, ...filtered]
      .sort((a, b) => (b.lastUpdated || '') < (a.lastUpdated || '') ? -1 : 1)
      .slice(0, MAX_SURFACES_IN_INDEX)

    await kv.set(key, updated, { ex: INDEX_TTL })
  }

  /**
   * Return the N most recently active surfaces for a user, excluding the
   * current surface. Loads each surface in parallel, extracts its most
   * recent episode, returns a flat list suitable for the cross-surface digest.
   *
   * @param {string} userId
   * @param {Object} opts
   * @param {number} opts.limit - Max episodes to return (default 3)
   * @param {string} [opts.excludeSurfaceId] - Omit this surface (current canvas)
   * @returns {Promise<Array<{ surfaceId, surfaceLabel, startedAt, summary }>>}
   */
  async function getRecentEpisodesAcrossSurfaces(userId, { limit = 3, excludeSurfaceId } = {}) {
    const key = surfaceIndexKey(userId)
    const index = (await kv.get(key).catch(() => null)) || []

    const candidates = index
      .filter(e => e.surfaceId !== excludeSurfaceId)
      .slice(0, limit + 2) // load a few extra in case some have no episodes

    if (!candidates.length) return []

    // Parallel load — only the surfaces we need
    const surfaces = await Promise.all(
      candidates.map(entry =>
        getSurface(userId, entry.surfaceId)
          .then(s => ({ ...entry, episodes: s.episodes || [] }))
          .catch(() => null)
      )
    )

    const results = []
    for (const s of surfaces) {
      if (!s || !s.episodes.length) continue
      const latest = [...s.episodes]
        .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))[0]
      results.push({
        surfaceId: s.surfaceId,
        surfaceLabel: s.surfaceLabel || s.surfaceId,
        startedAt: latest.startedAt,
        summary: latest.summary || null,
      })
      if (results.length >= limit) break
    }

    return results
  }

  /**
   * Read a bounded archive of surface episodes for deliberate Connect queries.
   * Unlike getRecentEpisodesAcrossSurfaces, this returns multiple episodes per
   * indexed surface and always attaches provenance. It is never prompt-injected.
   */
  async function getEpisodesAcrossSurfaces(userId, {
    excludeSurfaceId,
    surfaceLimit = 20,
    episodeLimit = 200,
  } = {}) {
    const rawIndex = (await kv.get(surfaceIndexKey(userId)).catch(() => null)) || []
    const index = Array.isArray(rawIndex) ? rawIndex : []
    const boundedSurfaceLimit = Math.max(1, Math.min(MAX_SURFACES_IN_INDEX, Number(surfaceLimit) || 20))
    const boundedEpisodeLimit = Math.max(1, Math.min(500, Number(episodeLimit) || 200))
    const entries = index
      .filter((entry) => {
        if (typeof entry?.surfaceId !== 'string') return false
        const surfaceId = entry.surfaceId.trim()
        return surfaceId
          && surfaceId === entry.surfaceId
          && surfaceId.length <= 240
          && surfaceId !== excludeSurfaceId
          && !isCanvasSyncSurfaceId(surfaceId)
      })
      .slice(0, boundedSurfaceLimit)

    const surfaces = await Promise.all(entries.map(async (entry) => {
      const surface = await getSurface(userId, entry.surfaceId).catch(() => null)
      return surface?.surfaceId === entry.surfaceId ? { entry, surface } : null
    }))

    return surfaces
      .filter(Boolean)
      .flatMap(({ entry, surface }) => (Array.isArray(surface.episodes) ? surface.episodes : []).map((episode) => ({
        id: episode.id || null,
        surfaceId: entry.surfaceId,
        surfaceLabel: surface.meta?.label || entry.surfaceLabel || entry.surfaceId,
        summary: episode.summary || null,
        startedAt: episode.startedAt || null,
        origin: episode.origin || 'turn',
        evidence: Array.isArray(episode.evidence) ? episode.evidence.slice(0, 3) : [],
      })))
      .sort((a, b) => Number(b.startedAt || 0) - Number(a.startedAt || 0))
      .slice(0, boundedEpisodeLimit)
  }

  // ── Write-ahead: persist focus events ─────────────────────────────────

  async function persistFocusEvent(userId, surfaceId, event) {
    const surface = await getSurface(userId, surfaceId)
    const focusLog = surface.meta?.focusLog || []
    focusLog.push({ ...event, timestamp: Date.now() })
    // Keep last 30 events (same as in-memory focus kernel)
    if (focusLog.length > 30) focusLog.splice(0, focusLog.length - 30)
    surface.meta = { ...(surface.meta || {}), focusLog }
    return saveSurface(userId, surfaceId, surface)
  }

  // ── Helpers ───────────────────────────────────────────────────────────

  function pruneMessages(messages, max) {
    if (!Array.isArray(messages)) return []
    if (messages.length <= max) return messages
    const first = messages[0]
    const recent = messages.slice(-(max - 1))
    return [first, ...recent]
  }

  function mergeEpisode(existing, incoming) {
    const byId = new Map(existing.map(e => [e.id, e]))
    if (incoming.id) {
      const current = byId.get(incoming.id)
      if (current == null || (incoming.endedAt && (!current.endedAt || incoming.endedAt > current.endedAt))) {
        byId.set(incoming.id, incoming)
      }
    }
    return Array.from(byId.values()).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
  }

  /** Keep newest watcher-origin episodes so they do not crowd out turn-derived memory. */
  function capWatcherOriginEpisodes(episodes, maxWatcher = 8) {
    const watchers = episodes.filter((e) => e.origin === 'watcher')
    if (watchers.length <= maxWatcher) return episodes
    const others = episodes.filter((e) => e.origin !== 'watcher')
    const sorted = [...watchers].sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0))
    const trimmed = sorted.slice(-maxWatcher)
    return [...others, ...trimmed].sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
  }

  function capFacts(facts, max) {
    const pinned = facts.filter(f => f.pinned)
    const unpinned = facts.filter(f => !f.pinned)
    const slots = Math.max(0, max - pinned.length)
    return [...pinned, ...(slots === 0 ? [] : unpinned.slice(-slots))]
  }

  return {
    getSurface,
    saveSurface,
    saveConversation,
    getConversation,
    addEpisode,
    getEpisodes,
    saveCanvasSnapshot,
    updateSurfaceMeta,
    getSurfaceContext,
    getFacts,
    saveFact,
    editFacts,
    getPortrait,
    savePortrait,
    deletePortrait,
    observeInferredFact,
    persistFocusEvent,
    getRecentEpisodesAcrossSurfaces,
    getEpisodesAcrossSurfaces,
  }
}
