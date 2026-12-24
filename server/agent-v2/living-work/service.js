import { rankAndTake, scoreMemoryText } from '../memory/recallRank.js'
import {
  includesCurrentSurface,
  includesRelationship,
  includesWorkspace,
  normalizeConnectScope,
  requireSurfaceScope,
  requireUserScope,
  requireWorkEventOrigin,
} from './contracts.js'
import {
  buildRelationshipContextProjection,
  buildSessionBriefing,
  buildWorkContextProjection,
  formatAgentNotes,
  formatConversation,
  formatEpisodes,
  formatObserverReading,
  formatRelationshipFacts,
  formatReminders,
} from './projections.js'

export const CONNECT_TOP_N = 5

function factSearchText(fact) {
  return [fact?.type, fact?.content].filter(Boolean).join(' ')
}

function episodeSearchText(episode) {
  return [episode?.surfaceLabel, episode?.summary, ...(episode?.evidence || [])].filter(Boolean).join(' ')
}

function cleanEpisodeSummary(episode) {
  return String(episode?.summary || '').replace(/\s+/g, ' ').trim()
}

function factBoost(fact) {
  let score = fact?.pinned ? 1 : 0
  const importance = Number(fact?.importance)
  if (importance > 0) score += Math.min(1, importance > 1 ? importance / 100 : importance)
  return score
}

function factMatch(fact, score) {
  return {
    kind: 'relationship_fact',
    factId: fact.id || null,
    type: fact.type || 'unknown',
    content: String(fact.content || '').slice(0, 300),
    source: fact.source || 'legacy',
    score,
  }
}

function episodeMatch(episode, score) {
  return {
    kind: 'work_event',
    eventId: episode.id || null,
    surfaceId: episode.surfaceId,
    surfaceLabel: episode.surfaceLabel || episode.surfaceId,
    summary: String(episode.summary || '').slice(0, 500),
    occurredAt: Number(episode.startedAt || 0) || null,
    source: episode.origin || 'turn',
    score,
  }
}

export function createLivingWork({ surfaceStore }) {
  if (!surfaceStore) throw new TypeError('surfaceStore is required')

  async function recordWorkEvent({ userId, surfaceId, event, origin }) {
    const validScope = requireSurfaceScope({ userId, surfaceId })
    if (!event || typeof event !== 'object') throw new TypeError('event is required')
    if (event.surfaceId && event.surfaceId !== validScope.surfaceId) {
      throw new Error('work event surfaceId does not match its scope')
    }
    if (event.userId && event.userId !== validScope.userId) {
      throw new Error('work event userId does not match its scope')
    }
    const summary = cleanEpisodeSummary(event).slice(0, 500)
    if (!summary) throw new TypeError('work event summary is required')
    const validOrigin = requireWorkEventOrigin(origin || event.origin || 'turn')
    const requestedStartedAt = Number(event.startedAt)
    const normalized = {
      ...event,
      id: String(event.id || `ep_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`).slice(0, 200),
      summary,
      startedAt: Number.isFinite(requestedStartedAt) && requestedStartedAt > 0
        ? requestedStartedAt
        : Date.now(),
      origin: validOrigin,
    }
    delete normalized.surfaceId
    delete normalized.userId
    return surfaceStore.addEpisode(validScope.userId, validScope.surfaceId, normalized)
  }

  async function continueWork({
    userId,
    surfaceId,
    budget = 'standard',
    scope = 'standard',
    focusKernel = null,
    isNewSession = false,
    skipConversationSummary = false,
    includeCanvasEvolution = false,
  }) {
    const validScope = requireSurfaceScope({ userId, surfaceId })
    const surfaceOnly = scope === 'surface-only'
    const [surface, facts, storedPortrait] = await Promise.all([
      surfaceStore.getSurfaceContext(validScope.userId, validScope.surfaceId),
      surfaceOnly ? Promise.resolve([]) : surfaceStore.getFacts(validScope.userId),
      surfaceOnly
        ? Promise.resolve(null)
        : (surfaceStore.getPortrait?.(validScope.userId) ?? Promise.resolve(null)),
    ])

    const conversation = surface?.conversation || []
    const lastMessage = conversation[conversation.length - 1]
    const timeSinceLastMessage = lastMessage?.timestamp
      ? Date.now() - Number(lastMessage.timestamp)
      : Infinity
    const sessionIsNew = isNewSession || conversation.length === 0 || timeSinceLastMessage > 30 * 60 * 1000
    const workContext = buildWorkContextProjection({ surfaceId: validScope.surfaceId, surface, budget })
    const relationshipContext = surfaceOnly
      ? null
      : buildRelationshipContextProjection({ storedPortrait, facts, budget })
    const openThread = workContext?.text || null

    const context = {
      workContext,
      relationshipContext,
      // Compatibility aliases while older preview/research callers migrate.
      portrait: relationshipContext?.text || null,
      portraitSource: relationshipContext?.source || 'empty',
      storedPortrait,
      identity: surfaceOnly ? null : formatRelationshipFacts(facts, budget),
      openThread,
      reminders: surfaceOnly ? null : formatReminders(facts),
      agentNotes: surfaceOnly ? null : formatAgentNotes(facts, budget),
      sessionBriefing: sessionIsNew ? buildSessionBriefing(surface) : null,
      recentEpisodes: formatEpisodes(surface?.episodes || [], budget),
      // Deliberate Connect replaces automatic cross-surface injection.
      crossSurface: null,
      focus: focusKernel || null,
      canvasEvolution: formatObserverReading(surface, { includeCanvasEvolution, budget }),
      conversationSummary: skipConversationSummary
        ? null
        : formatConversation(conversation, budget),
      surfaceMeta: surface?.meta || {},
    }

    if (budget === 'minimal') {
      delete context.canvasEvolution
      delete context.recentEpisodes
      delete context.conversationSummary
      delete context.surfaceMeta
      delete context.sessionBriefing
    }
    return context
  }

  async function connectWork({ userId, surfaceId, query = '', scope = 'all', limit = CONNECT_TOP_N }) {
    const validScope = requireSurfaceScope({ userId, surfaceId })
    const normalizedScope = normalizeConnectScope(scope)
    const boundedQuery = typeof query === 'string' ? query.trim().slice(0, 200) : ''
    const boundedLimit = Math.max(1, Math.min(CONNECT_TOP_N, Number(limit) || CONNECT_TOP_N))

    if (!boundedQuery) {
      return {
        error: 'query is required for deliberate recall',
        query: null,
        scope: normalizedScope,
        topN: boundedLimit,
        matches: [],
        considered: 0,
        truncated: false,
        excludedSurfaceId: includesWorkspace(normalizedScope) ? validScope.surfaceId : null,
        facts: [],
        episodes: [],
      }
    }

    const [facts, currentSurface, workspaceEpisodes] = await Promise.all([
      includesRelationship(normalizedScope)
        ? surfaceStore.getFacts(validScope.userId).catch(() => [])
        : Promise.resolve([]),
      includesCurrentSurface(normalizedScope)
        ? surfaceStore.getSurfaceContext(validScope.userId, validScope.surfaceId).catch(() => null)
        : Promise.resolve(null),
      includesWorkspace(normalizedScope)
        ? (surfaceStore.getEpisodesAcrossSurfaces?.(validScope.userId, {
            excludeSurfaceId: validScope.surfaceId,
            surfaceLimit: 20,
            episodeLimit: 200,
          }) ?? Promise.resolve([])).catch(() => [])
        : Promise.resolve([]),
    ])

    const candidates = []
    for (const fact of facts || []) {
      candidates.push({
        raw: fact,
        text: factSearchText(fact),
        boost: factBoost(fact),
        toMatch: factMatch,
      })
    }
    for (const episode of currentSurface?.episodes || []) {
      if (!cleanEpisodeSummary(episode)) continue
      const raw = {
        ...episode,
        surfaceId: validScope.surfaceId,
        surfaceLabel: currentSurface?.meta?.label || validScope.surfaceId,
      }
      candidates.push({
        raw,
        text: episodeSearchText(raw),
        boost: 0,
        toMatch: episodeMatch,
      })
    }
    for (const episode of workspaceEpisodes || []) {
      if (!cleanEpisodeSummary(episode)) continue
      if (episode.surfaceId === validScope.surfaceId) continue
      candidates.push({ raw: episode, text: episodeSearchText(episode), boost: 0, toMatch: episodeMatch })
    }

    const ranked = rankAndTake(candidates, {
      query: boundedQuery,
      getText: (candidate) => candidate.text,
      boost: (candidate) => candidate.boost,
      topN: boundedLimit,
    })
    const matches = ranked.items.map((candidate) => candidate.toMatch(
      candidate.raw,
      boundedQuery ? scoreMemoryText(boundedQuery, candidate.text) + candidate.boost : null,
    ))

    return {
      query: boundedQuery || null,
      scope: normalizedScope,
      topN: boundedLimit,
      matches,
      considered: ranked.considered,
      truncated: ranked.truncated,
      excludedSurfaceId: includesWorkspace(normalizedScope) ? validScope.surfaceId : null,
      facts: matches.filter((match) => match.kind === 'relationship_fact'),
      episodes: matches.filter((match) => match.kind === 'work_event'),
    }
  }

  return {
    continueWork,
    connectWork,
    recordWorkEvent,
    recordTurn: ({ userId, surfaceId, episode }) => recordWorkEvent({
      userId,
      surfaceId,
      event: episode,
      origin: 'turn',
    }),
    recordObservation: ({ userId, surfaceId, episode }) => recordWorkEvent({
      userId,
      surfaceId,
      event: episode,
      origin: 'watcher',
    }),
    knowCollaborator: async ({ userId, budget = 'standard' }) => {
      const validScope = requireUserScope({ userId })
      const facts = await surfaceStore.getFacts(validScope.userId)
      const storedPortrait = await surfaceStore.getPortrait?.(validScope.userId)
      return buildRelationshipContextProjection({ storedPortrait, facts, budget })
    },
  }
}
