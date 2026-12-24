/**
 * Recipe run provenance — durable log + prompt formatting for chat Em.
 */

import { getEmJob } from '../jobs/museJobStore.js'
import { getRecipe } from './_registry.js'
import { listRecipeJobsForSurface } from './recipeStore.js'

const RUN_LOG_TTL_SECONDS = 60 * 60 * 24 * 14
const MAX_RUN_LOG = 20

export function recipeRunLogKey(userId, surfaceId) {
  return `recipe-runs:${userId}:${surfaceId}`
}

/**
 * @param {object} entry
 * @param {string} entry.recipeId
 * @param {string} entry.recipeName
 * @param {string} entry.jobId
 * @param {string} entry.targetDate
 * @param {boolean} entry.preview
 * @param {string} [entry.query]
 * @param {string[]} [entry.sourceUrls]
 * @param {string} [entry.headline]
 * @param {string} [entry.intent]
 */
export async function appendRecipeRunLog(kv, userId, surfaceId, entry) {
  if (!kv || !userId || !surfaceId || !entry?.recipeId) return
  const key = recipeRunLogKey(userId, surfaceId)
  const payload = JSON.stringify({
    ...entry,
    completedAt: entry.completedAt || new Date().toISOString(),
  })
  await kv.lpush(key, payload).catch(() => {})
  await kv.ltrim(key, 0, MAX_RUN_LOG - 1).catch(() => {})
  await kv.expire(key, RUN_LOG_TTL_SECONDS).catch(() => {})
}

export async function listRecipeRunLog(kv, userId, surfaceId, limit = 5) {
  if (!kv || !userId || !surfaceId) return []
  const raw = await kv.lrange(recipeRunLogKey(userId, surfaceId), 0, limit - 1).catch(() => [])
  return (raw || [])
    .map((line) => {
      try {
        return typeof line === 'string' ? JSON.parse(line) : line
      } catch {
        return null
      }
    })
    .filter(Boolean)
}

export function buildRecipeEpisodeSummary({ recipeName, result, job, _recipeId }) {
  const sources = (result?.sourceUrls || []).slice(0, 4)
  const query = result?.query || job?.meta?.query || ''
  const headline = result?.summary || recipeName
  const parts = [
    job?.preview ? `Preview briefing "${recipeName}"` : `Scheduled briefing "${recipeName}"`,
    headline ? `Headline: ${headline}` : '',
    query ? `Search: ${query}` : '',
    sources.length ? `Sources: ${sources.join(' ')}` : 'Sources: (conceptual / no URLs captured)',
  ].filter(Boolean)
  return parts.join(' · ').slice(0, 900)
}

export function formatRecipeOriginLabel(origin) {
  if (!origin || typeof origin !== 'string') return ''
  if (origin.startsWith('recipe-preview:')) {
    return ` (preview briefing · ${origin.replace('recipe-preview:', '')})`
  }
  if (origin.startsWith('recipe:')) {
    return ` (scheduled briefing you ran · ${origin.replace('recipe:', '')})`
  }
  return ''
}

function humanRecipeName(recipeId, job) {
  if (job?.title && !job.title.startsWith('Preview:') && !job.title.startsWith('Layout:')) {
    return job.title
  }
  const registry = getRecipe(recipeId)
  if (registry?.name) return registry.name
  if (job?.userRecipeConfig?.name) return job.userRecipeConfig.name
  return recipeId
}

function formatRunEntry(entry) {
  const when = entry.completedAt
    ? new Date(entry.completedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : entry.targetDate || 'recently'
  const kind = entry.preview ? 'preview' : 'scheduled'
  const lines = [
    `- **${entry.recipeName || entry.recipeId}** (${kind}, ${when})`,
  ]
  if (entry.headline) lines.push(`  Headline: ${entry.headline.slice(0, 160)}`)
  if (entry.query) lines.push(`  Search query: ${entry.query.slice(0, 200)}`)
  if (entry.sourceUrls?.length) {
    lines.push(`  Sources: ${entry.sourceUrls.slice(0, 4).join(' ')}`)
  }
  if (entry.intent) lines.push(`  Intent: ${entry.intent.slice(0, 180)}`)
  lines.push('  Shapes on canvas are tagged `meta.source: recipe:<id>` — you placed this briefing; speak as I.')
  return lines.join('\n')
}

/**
 * Recent recipe runs for this surface (log + job index fallback).
 */
export async function buildRecentRecipeRunsBriefing(kv, userId, surfaceId, { limit = 3 } = {}) {
  if (!kv || !userId || !surfaceId) return ''

  const logEntries = await listRecipeRunLog(kv, userId, surfaceId, limit)
  let entries = logEntries

  if (!entries.length) {
    const jobIds = await listRecipeJobsForSurface(kv, userId, surfaceId)
    const jobs = (await Promise.all(jobIds.map((id) => getEmJob(kv, userId, id).catch(() => null))))
      .filter((job) => job && job.jobType === 'recipe' && job.status === 'done' && !job.layoutOnly)
      .sort((a, b) => Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0))
      .slice(0, limit)

    entries = jobs.map((job) => ({
      recipeId: job.userRecipeId || job.recipeId,
      recipeName: humanRecipeName(job.userRecipeId || job.recipeId, job),
      jobId: job.jobId,
      targetDate: job.targetDate,
      preview: job.preview === true,
      query: job.meta?.query || null,
      sourceUrls: job.meta?.sourceUrls || [],
      headline: job.meta?.summary || job.title,
      intent: job.userRecipeConfig?.intent || null,
      completedAt: job.updatedAt || job.createdAt,
    }))
  }

  if (!entries.length) return ''

  const parts = [
    '## Scheduled automations on this canvas',
    'These briefings were produced by your enrolled recipes (not user-drawn). When asked where content came from, cite this run — do not guess.',
    ...entries.slice(0, limit).map(formatRunEntry),
  ]
  return parts.join('\n')
}

export async function formatActiveJobBriefing(kv, userId, surfaceId, jobId) {
  if (!jobId) return ''

  const job = await getEmJob(kv, userId, jobId)
  if (!job) return ''
  if (surfaceId && job.surfaceId && job.surfaceId !== surfaceId) return ''

  if (job.jobType === 'recipe') {
    const recipeId = job.userRecipeId || job.recipeId
    const recipeName = humanRecipeName(recipeId, job)
    const queue = Array.isArray(job.canvasQueue) ? job.canvasQueue : []
    const pendingCanvasOps = queue.filter((op) => !op?.appliedAt).length
    const parts = ['## Active recipe job']
    parts.push(`Recipe: ${recipeName} (${recipeId})`)
    parts.push(`Status: ${job.status} · phase: ${job.phase}`)
    if (job.preview) parts.push('Kind: preview (does not replace the canonical scheduled run for the day).')
    if (job.meta?.query) parts.push(`Search query: ${job.meta.query}`)
    if (job.meta?.sourceUrls?.length) parts.push(`Sources so far: ${job.meta.sourceUrls.slice(0, 4).join(' ')}`)
    if (job.status === 'done' && pendingCanvasOps > 0) {
      parts.push(`Result ready; ${pendingCanvasOps} canvas op(s) still applying.`)
    } else if (job.status === 'done') {
      parts.push('Briefing placed on the canvas — speak as I placed it.')
    }
    parts.push('Do not describe this as mysterious or third-party content.')
    return parts.join('\n')
  }

  return ''
}

export async function buildAutomationBriefing({ kv, userId, surfaceId, jobId }) {
  const parts = []
  const active = await formatActiveJobBriefing(kv, userId, surfaceId, jobId)
  if (active) parts.push(active)
  const recent = await buildRecentRecipeRunsBriefing(kv, userId, surfaceId)
  if (recent) parts.push(recent)
  return parts.join('\n\n')
}
