import { searchWeb } from '../fetchers/index.js'
import { buildDailyUpdateCard } from './cardTemplate.js'
import { deliveryDateLabel, loadExistingArtifact, placementForJob, resolveLayoutVariant } from './recipeRunnerCommon.js'
import { loadRecipeComposeMemory, previousWorkFromMemory } from './recipeMemoryContext.js'
import { normalizeRecipeAppearance } from './recipeAppearance.js'

export const MORNING_BRIEFING_RECIPE_ID = 'morning-briefing'
export const MORNING_BRIEFING_VERSION = 1

export const morningBriefingRecipe = {
  id: MORNING_BRIEFING_RECIPE_ID,
  name: 'Morning Briefing',
  description: 'A concise daily update card for the daily canvas, grounded in current web results.',
  defaultSchedule: '0 7 * * 1-5',
  version: MORNING_BRIEFING_VERSION,
  defaultParams: {
    topic: 'design founder briefing',
    sourceHint: 'monocle.com',
    lens: 'design founder',
    previousWorkSummary: '',
  },
  async runner({ job, apiKey, surfaceStore, kv }) {
    const params = { ...this.defaultParams, ...(job.params || {}) }
    const topic = String(params.topic || 'design founder briefing').trim()
    const sourceHint = String(params.sourceHint || '').trim()
    const lens = String(params.lens || 'design founder').trim()
    const memory = await loadRecipeComposeMemory({
      surfaceStore,
      userId: job?.userId,
      surfaceId: job?.surfaceId,
    })
    const previousWorkSummary = previousWorkFromMemory({
      digest: memory.digest,
      fallback: await resolvePreviousWorkSummary({ params, job, surfaceStore }),
    })
    const query = sourceHint
      ? `${topic} ${lens} culture product craft site:${sourceHint.replace(/^https?:\/\//, '').replace(/\/$/, '')}`
      : `${topic} ${lens} product design culture craft research papers historical references`

    const results = await searchWeb(query, {
      apiKey,
      maxResults: 8,
      includeImages: true,
    })

    const keyPoints = (results.keyPoints || [])
      .map((point) => String(point || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
    const firstResult = results.results?.[0] || null
    const headline = params.headline || firstResult?.title || results.summary || `A design founder briefing for ${topic}`
    const subtitle = `${deliveryDateLabel(job)} - Design Founder - Daily briefing`

    const imageUrl = Array.isArray(results.images) && typeof results.images[0] === 'string'
      ? results.images[0]
      : ''
    const imageCitation = firstResult?.url || results.sourceUrls?.[0] || ''
    const references = buildReferenceSuggestions({
      keyPoints,
      sourceUrls: results.sourceUrls || [],
    })
    const question = params.question || buildQuestion({ topic, previousWorkSummary, headline })

    const placement = placementForJob(job, { slot: params.slot || 'morning' })
    const existingArtifact = await loadExistingArtifact(kv, job, MORNING_BRIEFING_RECIPE_ID)
    const ops = buildDailyUpdateCard({
      recipeId: MORNING_BRIEFING_RECIPE_ID,
      layoutVariant: resolveLayoutVariant(params, job),
      existingArtifact,
      title: `Design Founder Briefing: ${topic}`.slice(0, 90),
      subtitle,
      headline,
      bullets: keyPoints.length ? keyPoints : [results.summary || `A quick scan of ${topic} through a design founder lens.`],
      workSummary: previousWorkSummary,
      references,
      question,
      sourceUrls: results.sourceUrls || [],
      imageUrl,
      imageCitation,
      createdAt: job.createdAt || new Date().toISOString(),
      x: placement.x,
      y: placement.y,
      appearance: normalizeRecipeAppearance(params.appearance),
    })

    return {
      ops,
      summary: headline,
      sourceUrls: results.sourceUrls || [],
      query,
      artifact: existingArtifact,
    }
  },
}

async function resolvePreviousWorkSummary({ params, job, surfaceStore }) {
  if (params.previousWorkSummary) return String(params.previousWorkSummary).trim()
  const fake = params.fakePreviousWork || params.previousWork
  if (fake) return Array.isArray(fake) ? fake.join(' ') : String(fake).trim()
  if (!surfaceStore?.getRecentEpisodesAcrossSurfaces || !job?.userId) {
    return 'No significant prior work detected yet. Treat today as a clean brief rather than a continuation.'
  }

  const episodes = await surfaceStore.getRecentEpisodesAcrossSurfaces(job.userId, {
    limit: 4,
    excludeSurfaceId: job.surfaceId,
  }).catch(() => [])
  if (!episodes.length) {
    return 'No significant prior work detected yet. Treat today as a clean brief rather than a continuation.'
  }
  return episodes
    .map((episode) => `${episode.surfaceLabel || episode.surfaceId}: ${episode.summary || ''}`)
    .join(' ')
    .slice(0, 700)
}

function buildReferenceSuggestions({ keyPoints, sourceUrls = [] }) {
  const base = keyPoints.slice(0, 4)
  if (sourceUrls.length) return base.slice(0, 5)
  return base.slice(0, 3)
}

function buildQuestion({ topic, previousWorkSummary, headline }) {
  const continuation = previousWorkSummary && !previousWorkSummary.startsWith('No significant')
    ? 'given what mattered yesterday'
    : 'as the day begins'
  return `What is the one design decision about ${topic} that would most improve the product ${continuation}? (${headline.slice(0, 90)})`
}
