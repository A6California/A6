/**
 * Shared memory digest for recipe compose (cron) — same facts/episodes as chat Em.
 */

import { buildMemoryContext } from '../memory/contextBuilder.js'

function formatNonRecipeEpisodes(episodes = []) {
  return episodes
    .filter((ep) => ep.summary && !String(ep.origin || '').startsWith('recipe'))
    .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
    .slice(0, 4)
    .map((ep) => {
      const date = ep.startedAt ? new Date(ep.startedAt).toISOString().split('T')[0] : ''
      return `- ${date}: ${ep.summary.slice(0, 220)}`
    })
    .join('\n')
}

/**
 * @returns {Promise<{ digest: string, onSurfaceNotes: string, crossSurface: string | null }>}
 */
export async function loadRecipeComposeMemory({ surfaceStore, userId, surfaceId }) {
  if (!surfaceStore || !userId || !surfaceId) {
    return { digest: '', onSurfaceNotes: '', crossSurface: null }
  }

  const hasSurfaceContext = typeof surfaceStore.getSurfaceContext === 'function'
  const hasFacts = typeof surfaceStore.getFacts === 'function'

  let surfaceCtx = { episodes: [] }
  if (hasSurfaceContext) {
    surfaceCtx = await surfaceStore.getSurfaceContext(userId, surfaceId).catch(() => ({ episodes: [] }))
  }

  let memCtx = { identity: null, crossSurface: null, recentEpisodes: null, agentNotes: null }
  if (hasSurfaceContext && hasFacts) {
    const cachedSurfaceStore = {
      ...surfaceStore,
      getSurfaceContext: (uid, sid) => {
        if (uid === userId && sid === surfaceId) return Promise.resolve(surfaceCtx)
        return surfaceStore.getSurfaceContext(uid, sid)
      },
    }
    memCtx = await buildMemoryContext({
      surfaceStore: cachedSurfaceStore,
      userId,
      surfaceId,
      budget: 'standard',
      skipConversationSummary: true,
    })
  }

  const onSurfaceEpisodes = formatNonRecipeEpisodes(surfaceCtx.episodes)

  const blocks = []
  if (memCtx.identity) {
    blocks.push(`User context:\n${memCtx.identity.slice(0, 500)}`)
  }
  if (memCtx.agentNotes) {
    blocks.push(`Working notes:\n${memCtx.agentNotes.slice(0, 400)}`)
  }
  if (onSurfaceEpisodes) {
    blocks.push(`Recent work on this daily canvas:\n${onSurfaceEpisodes}`)
  }
  if (memCtx.crossSurface) {
    blocks.push(`Recent work on other canvases:\n${memCtx.crossSurface}`)
  } else if (!hasSurfaceContext && memCtx.recentEpisodes) {
    blocks.push(`Surface episodes:\n${memCtx.recentEpisodes}`)
  }

  const digest = blocks.join('\n\n').slice(0, 2400)
  return {
    digest,
    onSurfaceNotes: onSurfaceEpisodes,
    crossSurface: memCtx.crossSurface || null,
  }
}

/**
 * Merge memory digest into recipe "previous work" prose.
 */
export function previousWorkFromMemory({ digest, fallback = '' }) {
  const text = String(digest || fallback || '').trim()
  if (!text) {
    return 'No significant prior work detected yet. Treat today as a fresh brief.'
  }
  return text.slice(0, 900)
}
