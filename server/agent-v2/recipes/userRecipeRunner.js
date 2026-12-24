import { searchWeb } from '../fetchers/index.js'
import { buildDailyUpdateCard } from './cardTemplate.js'
import { normalizeUserRecipeConfig } from './userRecipeSchema.js'
import { deliveryDateLabel, loadExistingArtifact, placementForJob, resolveLayoutVariant } from './recipeRunnerCommon.js'
import { loadRecipeComposeMemory, previousWorkFromMemory } from './recipeMemoryContext.js'

export async function runUserRecipe({ job, apiKey, surfaceStore, kv }) {
  const normalized = normalizeUserRecipeConfig(job.userRecipeConfig || job.recipeConfig || {})
  if (!normalized.ok) {
    throw new Error(`Invalid user recipe: ${normalized.errors.join('; ')}`)
  }

  const config = normalized.recipe
  const memory = await loadRecipeComposeMemory({
    surfaceStore,
    userId: job?.userId,
    surfaceId: job?.surfaceId,
  })
  const previousWorkSummary = previousWorkFromMemory({
    digest: memory.digest,
    fallback: await resolvePreviousWorkSummary({ config, job, surfaceStore }),
  })
  const webInputs = config.inputs.filter((input) => input.type === 'web_search')
  const uploadedImage = config.inputs.find((input) => input.type === 'uploaded_image' && input.imageUrl)
  const query = buildQuery(config, webInputs)
  const wantsImages = config.output.imagePolicy !== 'none' && config.output.sections.includes('image')

  const results = query
    ? await searchWeb(query, {
      apiKey,
      maxResults: config.output.length === 'medium' ? 8 : 5,
      includeImages: wantsImages,
    })
    : { query: '', results: [], summary: '', keyPoints: [], sourceUrls: [], images: [] }

  const sourceUrls = [
    ...(results.sourceUrls || []),
    ...config.inputs.filter((input) => input.type === 'url').map((input) => input.url),
  ].slice(0, 6)
  const bullets = buildBullets(config, results)
  const imageUrl = resolveImageUrl({ config, results, uploadedImage })
  const imageCitation = uploadedImage?.citation || uploadedImage?.imageUrl || results.results?.[0]?.url || sourceUrls[0] || ''
  const headline = buildHeadline(config, results)
  const references = buildReferences({ results, sourceUrls })
  const question = buildQuestion({ config, headline, previousWorkSummary })

  const placement = placementForJob(job, config)
  const existingArtifact = await loadExistingArtifact(kv, job, config.id)
  const ops = buildDailyUpdateCard({
    recipeId: config.id,
    layoutVariant: resolveLayoutVariant(config, job),
    existingArtifact,
    title: config.name,
    subtitle: subtitleFor(job, config),
    headline,
    bullets: config.output.sections.includes('signals') || config.output.sections.includes('summary') ? bullets : [],
    workSummary: config.output.sections.includes('previous_work') ? previousWorkSummary : '',
    references: config.output.sections.includes('references') ? references : [],
    question: config.output.sections.includes('question') ? question : '',
    sourceUrls,
    imageUrl: config.output.sections.includes('image') ? imageUrl : '',
    imageCitation,
    createdAt: job.createdAt || new Date().toISOString(),
    x: placement.x,
    y: placement.y,
    appearance: config.output.appearance,
  })

  return {
    ops,
    summary: headline,
    sourceUrls,
    query,
    artifact: existingArtifact,
  }
}

function buildQuery(config, webInputs) {
  if (!webInputs.length) return ''
  return webInputs
    .map((input) => {
      const domains = input.preferredDomains?.length
        ? input.preferredDomains.map((domain) => `site:${domain.replace(/^https?:\/\//, '').replace(/\/$/, '')}`).join(' OR ')
        : ''
      return [input.query, config.task.lens, domains].filter(Boolean).join(' ')
    })
    .join(' ')
    .slice(0, 600)
}

function buildHeadline(config, results) {
  const resultTitle = results.results?.[0]?.title
  if (resultTitle && /^https?:\/\//.test(resultTitle) === false) return resultTitle.slice(0, 160)
  if (results.summary) return results.summary.slice(0, 160)
  const taskLabel = config.task.type.replace(/_/g, ' ')
  return `${config.name}: ${taskLabel} through ${config.task.lens || 'your current lens'}`.slice(0, 160)
}

function buildBullets(config, results) {
  const points = (results.keyPoints || [])
    .map((point) => String(point || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  if (points.length) return points.slice(0, config.output.length === 'medium' ? 5 : 3)

  if (config.task.type === 'critique') {
    return [
      'Describe what the input is trying to make someone notice.',
      'Name one visual or product decision that is doing useful work.',
      'Name one change that would sharpen the intent without adding noise.',
    ]
  }

  if (config.task.type === 'summary') {
    return ['Summarize the useful signal, skip filler, and preserve links back to sources.']
  }

  return [`A short ${config.task.type.replace(/_/g, ' ')} prepared through the ${config.task.lens || 'requested'} lens.`]
}

function resolveImageUrl({ config, results, uploadedImage }) {
  if (config.output.imagePolicy === 'none') return ''
  if (uploadedImage?.imageUrl) return uploadedImage.imageUrl
  const image = Array.isArray(results.images) ? results.images.find((item) => typeof item === 'string') : ''
  if (image) return image
  return config.output.imagePolicy === 'required' ? '' : ''
}

function buildReferences({ results, sourceUrls }) {
  const refs = (results.keyPoints || []).slice(0, 4)
  for (const url of sourceUrls.slice(0, 3)) {
    refs.push(`Source: ${url.replace(/^https?:\/\//, '').slice(0, 96)}`)
  }
  return refs.slice(0, 5)
}

function buildQuestion({ config, headline, previousWorkSummary }) {
  if (config.task.type === 'critique') {
    return 'What is the smallest change that would make the intent clearer to someone seeing this for the first time?'
  }
  const continuation = previousWorkSummary && !previousWorkSummary.startsWith('No significant')
    ? 'given the work already underway'
    : 'for today'
  return `What should this ${config.task.type.replace(/_/g, ' ')} help you decide ${continuation}? (${headline.slice(0, 90)})`
}

async function resolvePreviousWorkSummary({ config, job, surfaceStore }) {
  const requested = config.inputs.some((input) => input.type === 'recent_canvas_work')
  if (!requested) return ''
  if (!surfaceStore?.getRecentEpisodesAcrossSurfaces || !job?.userId) {
    return 'No significant prior work detected yet. Treat this as a fresh brief.'
  }

  const episodes = await surfaceStore.getRecentEpisodesAcrossSurfaces(job.userId, {
    limit: 4,
    excludeSurfaceId: job.surfaceId,
  }).catch(() => [])
  if (!episodes.length) return 'No significant prior work detected yet. Treat this as a fresh brief.'
  return episodes
    .map((episode) => `${episode.surfaceLabel || episode.surfaceId}: ${episode.summary || ''}`)
    .join(' ')
    .slice(0, 700)
}

function subtitleFor(job, config) {
  const date = deliveryDateLabel(job)
  const task = config.task.type.replace(/_/g, ' ')
  return `${date} - ${task} - Recipe by A6`
}
