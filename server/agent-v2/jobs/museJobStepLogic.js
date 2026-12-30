/**
 * Shared single-tick advancement for Em durable jobs.
 * Used by the cron worker and by the Workflow SDK spike (`workflows/museDurableJob.workflow.js`).
 */

import { randomUUID } from 'crypto'
import {
  synthesizeResearchReportHtml,
  assembleResearchReportHtml,
  buildSourceList,
  extractUrlsFromText,
  resolveOpenRouterEmModel,
} from '../capabilities/research.js'
import { composeResearchReport, isComposerEnabled } from '../capabilities/researchComposer.js'
import { planResearchQueries } from '../capabilities/researchQueryPlanner.js'
import { searchWeb } from '../fetchers/index.js'
import { generateAndUploadImage, composeAndUploadImage, ASPECT_RATIO_MAP } from '../capabilities/imageGen.js'
import { createSurfaceStore } from '../memory/surfaceStore.js'
import { createLivingWork } from '../living-work/index.js'
import { getRecipe } from '../recipes/_registry.js'
import { markRecipeRun, recipeRunLockKey } from '../recipes/recipeStore.js'
import { runUserRecipe } from '../recipes/userRecipeRunner.js'
import { resolveExecutionMode } from '../recipes/recipeRunnerCommon.js'
import { runRecipeLayoutPass } from '../recipes/recipeLayoutPass.js'
import { appendRecipeRunLog, buildRecipeEpisodeSummary } from '../recipes/recipeProvenance.js'
import { buildResearchArtifact } from './buildResearchArtifact.js'
import { formatUserGroundingForPrompt } from './researchUserGrounding.js'
import { resolveA6Model } from '../../agent/shared/a6ModelRegistry.js'

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions'
const SYNTH_MODEL = resolveOpenRouterEmModel(
  ['MUSE_JOB_SYNTH_MODEL', 'MUSE_MEMORY_MODEL'],
  resolveA6Model('jobSynth'),
)

/**
 * Advance one logical tick (same semantics as legacy `runOneStep` in emJobWorker).
 * Mutates `job` in memory; caller must persist with `saveEmJob`.
 *
 * @param {object} job
 * @param {string} apiKey OpenRouter key (research/recipe jobs; image jobs read OPENROUTER_API_KEY in imageGen)
 */
export async function advanceEmJobOneStep(job, apiKey, deps = {}) {
  if (job.jobType === 'image') {
    return advanceImageJobOneStep(job)
  }
  if (job.jobType === 'edition' && typeof deps.runEditionJob === 'function') {
    return deps.runEditionJob(job, apiKey, deps)
  }
  if (job.jobType === 'recipe') {
    return advanceRecipeJobOneStep(job, apiKey, deps)
  }
  return advanceResearchJobOneStep(job, apiKey)
}

// ── Recipe job ────────────────────────────────────────────────────────────────

/** The recipe a job runs: the person's own (from its config), else a built-in one by id. */
function recipeForJob(job) {
  if (!job.userRecipeConfig) return getRecipe(job.recipeId)
  return {
    id: job.userRecipeId || job.userRecipeConfig.id,
    name: job.userRecipeConfig.name || 'Custom recipe',
    version: job.userRecipeConfig.schemaVersion || job.recipeVersion || 1,
    runner: runUserRecipe,
  }
}

const runDayOf = job => job.targetDate || new Date().toISOString().slice(0, 10)

async function advanceRecipeJobOneStep(job, apiKey, { kv, surfaceStore } = {}) {
  const recipe = recipeForJob(job)
  if (!recipe) {
    job.status = 'failed'
    job.phase = 'done'
    job.error = `Unknown recipe: ${job.recipeId || job.userRecipeId || 'missing'}`
    job.logs = [...(job.logs || []), `Failed: ${job.error}`]
    return
  }

  const executionMode = resolveExecutionMode(job.userRecipeConfig || {}, job)

  if (job.phase === 'queued') {
    job.status = 'running'
    job.phase = job.layoutOnly ? 'layout' : 'compose'
    job.logs = [...(job.logs || []), job.layoutOnly ? `Refreshing layout for ${recipe.name}` : `Starting ${recipe.name}`]
    return
  }
  if (job.phase === 'layout') return runRecipeLayoutPhase(job, recipe, kv, surfaceStore)
  if (job.phase === 'compose') return runRecipeComposePhase(job, recipe, { apiKey, kv, surfaceStore, executionMode })
}

async function runRecipeLayoutPhase(job, recipe, kv, surfaceStore) {
  const layoutOps = await runRecipeLayoutPass({
    kv,
    job,
    recipeId: recipe.id,
    artifactHint: job.meta?.artifact || null,
    composeOps: job.canvasQueue || [],
  })
  if (layoutOps.length) {
    job.canvasQueue = [...(job.canvasQueue || []), ...layoutOps]
  }
  await finishRecipeJob(job, recipe, kv, surfaceStore, {
    summary: job.meta?.summary || `${recipe.name} layout refreshed`,
    sourceUrls: job.meta?.sourceUrls || [],
    skipEpisode: job.layoutOnly,
  })
}

/** A run that threw: marked failed for its day, and its day lock released so it can run again. */
async function markRecipeRunFailed(job, recipe, kv, err) {
  if (!kv || job.preview) return
  const runDay = runDayOf(job)
  await markRecipeRun(kv, job.userId, `${recipe.id}:${runDay}`, {
    status: 'failed',
    jobId: job.jobId,
    surfaceId: job.surfaceId,
    failedAt: new Date().toISOString(),
    error: err?.message || String(err),
  }).catch(() => {})
  await kv.del(recipeRunLockKey(job.userId, recipe.id, runDay)).catch(() => {})
}

function recipeResultMeta(job, recipe, result) {
  return {
    ...(job.meta || {}),
    recipeId: recipe.id,
    recipeVersion: recipe.version || job.recipeVersion || 1,
    summary: result.summary || null,
    sourceUrls: result.sourceUrls || [],
    query: result.query || null,
    artifact: result.artifact || null,
  }
}

async function runRecipeComposePhase(job, recipe, { apiKey, kv, surfaceStore, executionMode }) {
  let result
  try {
    result = await recipe.runner({ job, apiKey, kv, surfaceStore })
  } catch (err) {
    await markRecipeRunFailed(job, recipe, kv, err)
    throw err
  }

  job.canvasQueue = Array.isArray(result.ops) ? result.ops : []
  job.meta = recipeResultMeta(job, recipe, result)

  const wantsLayout = executionMode === 'template_plus_layout' || executionMode === 'agent'
  if (wantsLayout && !job.layoutOnly) {
    job.phase = 'layout'
    job.logs = [...(job.logs || []), `${recipe.name} composed — tuning layout`].slice(-12)
    return
  }

  await finishRecipeJob(job, recipe, kv, surfaceStore, result)
}

async function finishRecipeJob(job, recipe, kv, surfaceStore, result) {
  job.phase = 'done'
  job.status = 'done'
  job.logs = [...(job.logs || []), `${recipe.name} ready — open today's canvas to see it`].slice(-12)

  if (kv) await recordRecipeRun(job, recipe, kv, result)
  if (result.skipEpisode) return
  await recordRecipeEpisode(job, recipe, surfaceStore || (kv ? createSurfaceStore(kv) : null), result)
}

/** The day's run marked done (not for previews) and, unless skipped, its entry in the run log. */
async function recordRecipeRun(job, recipe, kv, result) {
  const runDay = runDayOf(job)
  if (!job.preview) {
    await markRecipeRun(kv, job.userId, `${recipe.id}:${runDay}`, {
      status: 'done',
      jobId: job.jobId,
      surfaceId: job.surfaceId,
      completedAt: new Date().toISOString(),
    }).catch(() => {})
  }
  if (result.skipEpisode) return
  await appendRecipeRunLog(kv, job.userId, job.surfaceId, {
    recipeId: recipe.id,
    recipeName: recipe.name,
    jobId: job.jobId,
    targetDate: runDay,
    preview: job.preview === true,
    query: result.query || job.meta?.query || null,
    sourceUrls: result.sourceUrls || job.meta?.sourceUrls || [],
    headline: result.summary || job.meta?.summary || null,
    intent: job.userRecipeConfig?.intent || null,
    completedAt: new Date().toISOString(),
  }).catch(() => {})
}

async function recordRecipeEpisode(job, recipe, store, result) {
  if (!store?.addEpisode) return
  const livingWork = createLivingWork({ surfaceStore: store })
  await livingWork.recordWorkEvent({
    userId: job.userId,
    surfaceId: job.surfaceId,
    event: {
      id: `recipe_${job.jobId}`,
      origin: job.preview ? `recipe-preview:${recipe.id}` : `recipe:${recipe.id}`,
      summary: buildRecipeEpisodeSummary({
        recipeName: recipe.name,
        recipeId: recipe.id,
        result,
        job,
      }),
      startedAt: Date.parse(job.createdAt || '') || Date.now(),
      endedAt: Date.now(),
      signalLevel: 'medium',
      confidence: 0.85,
      evidence: (result.sourceUrls || []).slice(0, 6),
      shapesTouched: [],
    },
  }).catch(() => {})
}

// ── Image job ─────────────────────────────────────────────────────────────────

const isComposeJob = job => job.mode === 'compose' || (Array.isArray(job.sourceImageUrls) && job.sourceImageUrls.length > 0)

/** Compose from the job's source images, or generate from the prompt alone. */
async function makeJobImage(job, isCompose) {
  if (!isCompose) {
    const result = await generateAndUploadImage({
      prompt: job.prompt,
      aspectRatio: job.aspectRatio || 'square',
      referenceImageDataUrl: job.referenceImageDataUrl || null,
      userId: job.userId,
      surfaceId: job.surfaceId,
    })
    return { url: result.url, modelUsed: result.modelUsed, composeMeta: { mode: 'generate' } }
  }
  const result = await composeAndUploadImage({
    prompt: job.prompt,
    aspectRatio: job.aspectRatio || 'square',
    sourceImageUrls: Array.isArray(job.sourceImageUrls) ? job.sourceImageUrls : [],
    styleImageUrl: job.referenceImageDataUrl || null,
    maskImageUrl: job.maskImageUrl || null,
    preserveSubjects: job.preserveSubjects !== false,
    userId: job.userId,
    surfaceId: job.surfaceId,
  })
  return {
    url: result.url,
    modelUsed: result.modelUsed,
    composeMeta: {
      mode: 'compose',
      maskApplied: result.maskApplied === true,
      identityCount: result.identityCount,
      hasStyleReference: result.hasStyleReference === true,
      transport: result.transport,
      inputReferenceCount: result.inputReferenceCount,
      warnings: result.warnings || [],
    },
  }
}

async function advanceImageJobOneStep(job) {
  if (job.phase === 'queued') {
    job.status = 'running'
    job.phase = 'generate'
    job.logs.push('Generating the image')
    return
  }
  if (job.phase !== 'generate') return

  const isCompose = isComposeJob(job)
  console.log(JSON.stringify({
    tag: 'emJobStepLogic.image',
    jobId: job.jobId,
    mode: job.mode || 'generate',
    isCompose,
    sourceCount: Array.isArray(job.sourceImageUrls) ? job.sourceImageUrls.length : 0,
    hasStyleReference: Boolean(job.referenceImageDataUrl),
    hasMask: Boolean(job.maskImageUrl),
  }))

  const { url, modelUsed, composeMeta } = await makeJobImage(job, isCompose)
  const ar = ASPECT_RATIO_MAP[job.aspectRatio] ?? ASPECT_RATIO_MAP.square
  const resolvedPlacement = resolveImagePlacement(job, ar)

  job.canvasQueue = [{
    opId: randomUUID(),
    actionType: 'create',
    params: {
      type: 'image',
      config: {
        x: resolvedPlacement.x,
        y: resolvedPlacement.y,
        w: resolvedPlacement.w,
        h: resolvedPlacement.h,
        src: url,
      },
    },
  }]

  job.phase = 'done'
  job.status = 'done'
  job.meta = { ...(job.meta || {}), modelUsed, ...composeMeta }
  job.logs.push(isCompose ? 'Composed image ready' : 'Image ready')
}

const finiteOr = (value, fallback) => (Number.isFinite(value) ? value : fallback)

/** Where an image of this size is centred on the viewport along one axis, else 100. */
function centredOn(job, axis, size) {
  return job.viewportCenter ? Math.round(job.viewportCenter[axis] - size / 2) : 100
}

/** The nth cell of a grid that starts at the placement's origin (or around the viewport centre). */
function gridPlacement(job, pl, width, height) {
  const gridCols = Number.isFinite(pl.gridCols) ? Math.max(1, Math.round(pl.gridCols)) : 3
  const gap = Number.isFinite(pl.gap) ? Math.max(0, pl.gap) : 40
  const gridIndex = Number.isFinite(pl.gridIndex) ? Math.max(0, Math.floor(pl.gridIndex)) : 0
  const col = gridIndex % gridCols
  const row = Math.floor(gridIndex / gridCols)
  const originX = Number.isFinite(pl.originX) ? pl.originX : centredOn(job, 'x', width)
  const originY = Number.isFinite(pl.originY) ? pl.originY : centredOn(job, 'y', height)
  return {
    x: Math.round(originX + col * (width + gap)),
    y: Math.round(originY + row * (height + gap)),
    w: width,
    h: height,
  }
}

function resolveImagePlacement(job, ar) {
  const pl = job.placement || {}
  const width = finiteOr(pl.w, ar.w)
  const height = finiteOr(pl.h, ar.h)
  const hasExplicitXY = Number.isFinite(pl.x) || Number.isFinite(pl.y)
  const placementMode = hasExplicitXY ? 'absolute' : (pl.placementMode || 'grid')
  if (placementMode === 'grid') return gridPlacement(job, pl, width, height)
  return {
    x: Number.isFinite(pl.x) ? pl.x : centredOn(job, 'x', width),
    y: Number.isFinite(pl.y) ? pl.y : centredOn(job, 'y', height),
    w: width,
    h: height,
  }
}

// ── Research job ──────────────────────────────────────────────────────────────

/**
 * Queries fanned out per tick. Searches are independent, so running them serially spent
 * roughly 40% of a job's wall-clock waiting in sequence. Batching keeps each durable step
 * about as long as a single search while cutting a 6-query job from 6 steps to 2.
 */
const RESEARCH_BATCH_SIZE = 4

/**
 * Per-search deadline. `Promise.allSettled` waits for the slowest member of the batch, so
 * without this one straggler sets the tick duration — the OpenRouter web plugin alone allows
 * itself 90s. A search that has not answered in 45s is not going to improve the report enough
 * to justify holding the other three.
 */
const SEARCH_DEADLINE_MS = 45_000

function withSearchDeadline(promise, query) {
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`search timed out after ${SEARCH_DEADLINE_MS / 1000}s`)),
      SEARCH_DEADLINE_MS
    )
  })
  return Promise.race([promise, deadline])
    .finally(() => clearTimeout(timer))
    .catch((err) => {
      throw new Error(`${err.message} (query: ${String(query).slice(0, 60)})`)
    })
}

async function advanceResearchJobOneStep(job, apiKey) {
  if (job.phase === 'queued') {
    job.status = 'running'
    job.phase = 'research'
    job.researchIdx = 0
    job.logs.push('Starting research')
    return
  }
  if (job.phase === 'research') return runResearchBatch(job, apiKey)
  if (job.phase === 'synthesize') return writeResearchReport(job, apiKey)
}

function batchLogLine(batch, from, total) {
  const to = from + batch.length - 1
  if (batch.length > 1) return `Reading sources for ${batch.length} questions (${from}–${to} of ${total})`
  return `Searching: "${batch[0].slice(0, 80)}${batch[0].length > 80 ? '…' : ''}" (${from} of ${total})`
}

/** What one search left behind: its text and sources, or the error that stopped it. */
function findingFrom(q, outcome) {
  if (outcome.status !== 'fulfilled') {
    return {
      query: q,
      oneLiner: q,
      keyPoints: [],
      sources: [],
      rawExcerpt: '',
      error: outcome.reason?.message || 'search failed',
      at: new Date().toISOString(),
    }
  }
  const r = outcome.value || {}
  return {
    query: q,
    oneLiner: r.summary || q,
    keyPoints: r.keyPoints || [],
    // Structured references (title + url) when the provider supplies them. The report's
    // Sources list is built from these rather than regex-scraped out of prose.
    sources: (r.results || [])
      .filter((s) => s?.url)
      .map((s) => ({ title: s.title || '', url: s.url, content: String(s.content || '').slice(0, 1_500) })),
    provider: r.provider || 'openrouter',
    engine: r.engine || '',
    providerError: r.providerError || null,
    rawExcerpt: (r.rawExcerpt || '').slice(0, 20_000),
    at: new Date().toISOString(),
  }
}

async function maybePlanResearchQueries(job, apiKey) {
  if (job.researchIdx !== 0 || job.researchPlanState !== 'pending' || !apiKey) return
  const planned = await planResearchQueries({
    topic: job.topic,
    title: job.title,
    outputStyle: job.outputStyle,
    focusAreas: job.focusAreas,
    userGrounding: job.userGrounding || null,
    boardSources: job.boardSources || [],
    apiKey,
  })
  if (planned?.queries?.length >= 2) {
    job.researchQueries = planned.queries
    job.researchPlanState = 'planned'
    job.meta = {
      ...(job.meta || {}),
      queryPlan: {
        source: 'planner',
        model: planned.model,
        queries: planned.entries,
        assumptions: planned.assumptions,
      },
    }
    job.logs.push(`Planned ${planned.queries.length} targeted research queries`)
    return
  }
  job.researchPlanState = 'fallback'
}

async function runResearchBatch(job, apiKey) {
  await maybePlanResearchQueries(job, apiKey)
  const queries = job.researchQueries || []
  if (job.researchIdx >= queries.length) {
    job.phase = 'synthesize'
    job.logs.push('Writing the report')
    return
  }

  const batch = queries.slice(job.researchIdx, job.researchIdx + RESEARCH_BATCH_SIZE)
  job.logs.push(batchLogLine(batch, job.researchIdx + 1, queries.length))

  // Report synthesis grounds on rawExcerpt, so skip the key-point extraction round-trip.
  // Quick mode still needs it.
  const wantsKeyPoints = job.outputStyle === 'quick'

  const settled = await Promise.allSettled(
    batch.map((q) =>
      withSearchDeadline(
        searchWeb(q, {
          apiKey,
          maxResults: job.sourceCount || 10,
          extractPoints: wantsKeyPoints,
        }),
        q
      )
    )
  )

  settled.forEach((outcome, i) => {
    const q = batch[i]
    if (outcome.status !== 'fulfilled') job.logs.push(`Search failed for "${q.slice(0, 60)}" — continuing with the rest`)
    job.findings.push(findingFrom(q, outcome))
  })

  job.researchIdx += batch.length
}

/** Stop the job as failed, with nothing to place and the grounding kept for traces. */
function failResearchJob(job, error, grounding) {
  job.status = 'failed'
  job.phase = 'done'
  job.canvasQueue = []
  job.error = error
  job.meta = { ...(job.meta || {}), grounding }
  job.logs.push(`Failed: ${job.error}`)
}

function noGroundingError(grounding) {
  return grounding.searchErrors.length
    ? `Search failed for this topic (${grounding.searchErrors[0]}). Nothing was retrieved, so there is no report to write.`
    : 'Web search returned nothing usable for this topic — try a narrower or more specific one.'
}

/** Visible in traces rather than silently degrading the report. */
function logCitationChecks(job, citations) {
  if (citations?.dropped) {
    job.logs.push(`Dropped ${citations.dropped} citation marker(s) with no matching source`)
  }
  const attribution = citations?.attribution
  if (attribution?.reassigned || attribution?.dropped) {
    job.logs.push(
      `Checked citations against source text: moved ${attribution.reassigned}, removed ${attribution.dropped}` +
        (attribution.conflicts?.length ? `, ${attribution.conflicts.length} date conflict(s)` : '')
    )
  }
}

async function writeResearchReport(job, apiKey) {
  // A report with no retrieved text is not a report. Placing one anyway — and saying
  // "Done" — is the worst outcome available: the user gets a confident, authoritative-looking
  // document with nothing behind it. Fail loudly instead.
  const grounding = measureGrounding(job)
  if (grounding.chars < MIN_GROUNDING_CHARS) {
    failResearchJob(job, noGroundingError(grounding), grounding)
    return
  }

  let plan
  try {
    plan = await synthesizeCanvasPlan(job, apiKey)
  } catch (err) {
    // Both the report writer and the fallback planner failed. Surface it as a failed job
    // the user can retry, not as an empty document on their canvas.
    failResearchJob(job, `Could not write the report: ${err?.message || 'synthesis failed'}`, grounding)
    return
  }
  const { sections, citations, style, composition } = plan

  const structuredSources = collectStructuredSources(job)
  const allowedUrls = [
    ...structuredSources.map((s) => s.url),
    ...extractUrlsFromText(JSON.stringify(job.findings || []), 80),
  ]
  job.canvasQueue = buildResearchArtifact(sections, {
    jobId: job.jobId,
    title: job.title,
    topic: job.topic,
    allowedUrls,
    viewportCenter: job.viewportCenter || null,
    placementContext: job.placementContext || null,
  })
  job.meta = {
    ...(job.meta || {}),
    citations: citations || null,
    style: style || null,
    composition: composition || null,
    grounding,
  }
  job.phase = 'done'
  job.status = 'done'
  logCitationChecks(job, citations)
  job.logs.push('Report ready — placing on your canvas')
}

/**
 * Below this much retrieved text there is nothing to synthesise from. Tuned to sit above the
 * "one search returned a stub" case and well below a single healthy result.
 */
const MIN_GROUNDING_CHARS = 600

/** How much real search text the job actually gathered, and what went wrong if little. */
function measureGrounding(job) {
  const findings = job.findings || []
  const chars = findings.reduce((n, f) => n + (f.rawExcerpt || '').length, 0)
  const searchErrors = findings.map((f) => f.error).filter(Boolean)
  const providerErrors = [...new Set(findings.map((f) => f.providerError).filter(Boolean))]
  return {
    chars,
    queries: findings.length,
    withText: findings.filter((f) => (f.rawExcerpt || '').length > 100).length,
    searchErrors,
    providerErrors,
    providers: [...new Set(findings.map((f) => f.provider).filter(Boolean))],
  }
}

/** Flatten per-finding structured sources, then earlier board sources, into one list. */
function collectStructuredSources(job) {
  const seen = new Set()
  const out = []
  const groups = [...(job.findings || []).map((f) => f.sources || []), job.boardSources || []]
  for (const sources of groups) {
    for (const s of sources) {
      if (!s?.url || seen.has(s.url)) continue
      seen.add(s.url)
      out.push({ title: s.title || '', url: s.url, content: s.content || '' })
    }
  }
  return out
}

/** Sectioned composition: plan once, write sections in parallel. Null when it failed. */
async function tryComposedReport(job, writerInput, docTitle) {
  try {
    const { html, citations, style, composition } = await composeResearchReport(writerInput)
    job.logs.push(
      `Wrote ${composition.sectionsWritten} sections in parallel (${Math.round(composition.writeMs / 1000)}s)`
    )
    for (const f of composition.sectionFailures) {
      job.logs.push(`Section "${f.heading.slice(0, 40)}" failed: ${f.error}`)
    }
    return {
      sections: [{ kind: 'document', title: docTitle, html }],
      citations,
      style,
      composition,
    }
  } catch (err) {
    console.error('[emJobStepLogic] sectioned composition failed, falling back to single-pass:', err)
    job.logs.push('Sectioned write failed — writing in one pass instead')
    return null
  }
}

/** The whole report in one pass. Null when it failed. */
async function trySinglePassReport(job, writerInput, docTitle) {
  try {
    const { html, citations, style } = await synthesizeResearchReportHtml(writerInput)
    return {
      sections: [{ kind: 'document', title: docTitle, html }],
      citations,
      style,
      composition: { mode: 'single_pass' },
    }
  } catch (err) {
    console.error('[emJobStepLogic] full report synthesis failed, falling back to section planner:', err)
    job.logs.push('Had to fall back to a shorter report format')
    return null
  }
}

async function synthesizeCanvasPlan(job, apiKey) {
  const combinedRaw = (job.findings || [])
    .map((f) => `### ${f.query}\n${f.rawExcerpt || f.oneLiner || ''}`)
    .join('\n\n')
    .slice(0, 64_000)

  const docTitle = job.title || job.topic || 'Research report'
  // userGrounding is optional on legacy jobs enqueued before A6-371 — treat absence as empty.
  const userGrounding = job.userGrounding || null
  const writerInput = {
    title: docTitle,
    query: job.topic || job.title || 'Research topic',
    rawText: combinedRaw,
    outputStyle: job.outputStyle || 'deep_dive',
    apiKey,
    structuredSources: collectStructuredSources(job),
    timestamp: job.createdAt || Date.now(),
    userGrounding,
  }

  if (combinedRaw.length > 200) {
    // Deep dives only for the sectioned writer — it is a latency fix for the long format,
    // and the short formats are already fast single-pass.
    const composed = isComposerEnabled() && writerInput.outputStyle === 'deep_dive'
      ? await tryComposedReport(job, writerInput, docTitle)
      : null
    if (composed) return composed
    const single = await trySinglePassReport(job, writerInput, docTitle)
    if (single) return single
  }

  return planReportWithFallback(job, apiKey, userGrounding)
}

const FALLBACK_PLANNER_SYSTEM = `You are structuring research for a visual canvas app (A6).
Given research findings, output ONLY valid JSON (no markdown fences):
{
  "sections": [
    { "kind": "document", "title": "string", "html": "string — use simple tags h1 h2 h3 p ul li strong em blockquote br" }
  ]
}
Rules:
- Exactly one "document" section. It must be a substantive report: target 3000–12000 characters of HTML (multiple h2/h3 sections, paragraphs, optional lists).
- Start with exactly one <h1> holding the report title, then the body. Do not repeat the title anywhere else.
- The "html" field must be real HTML only — never # Markdown headings or **bold**; use <h2>, <p>, <strong>.
- Do not write <a> tags and do not write a Sources section — both are added automatically afterwards.
- In prose use a literal & for "and" (e.g. R&D) — avoid spelling entities in body text so readers do not see "&amp;".
- No markdown fences. English.
- Where the user's own material defines a term or system, that definition wins over web sources; if they conflict, say so explicitly. The thesis must follow the user's description of their own system.`

function fallbackPlannerUserPrompt(job, userGrounding) {
  const findingsText = (job.findings || [])
    .map((f, i) => `### ${i + 1}. ${f.query}\n${f.oneLiner}\n- ${(f.keyPoints || []).join('\n- ')}`)
    .join('\n\n')
  const groundingBlock = formatUserGroundingForPrompt(userGrounding)
  const groundingPrompt = groundingBlock ? `\n\n${groundingBlock}\n` : ''
  return `Topic: ${job.topic}${groundingPrompt}\n\nFindings:\n${findingsText.slice(0, 16000)}`
}

/** The planner's reply as JSON: the whole text, else the first {...} in it, else no sections. */
function parsePlannerReply(data) {
  const raw = data?.choices?.[0]?.message?.content?.trim() || '{}'
  try {
    return JSON.parse(raw)
  } catch {
    const m = raw.match(/\{[\s\S]*\}/)
    return m ? JSON.parse(m[0]) : { sections: [] }
  }
}

async function requestFallbackPlan(job, apiKey, userGrounding) {
  const res = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://a6.inc',
      'X-Title': 'A6 em-job-synth',
    },
    body: JSON.stringify({
      model: SYNTH_MODEL,
      messages: [
        { role: 'system', content: FALLBACK_PLANNER_SYSTEM },
        { role: 'user', content: fallbackPlannerUserPrompt(job, userGrounding) },
      ],
      max_tokens: 8000,
      temperature: 0.4,
      response_format: { type: 'json_object' },
    }),
  })

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`Synth LLM ${res.status}: ${errText.slice(0, 200)}`)
  }
  return parsePlannerReply(await res.json())
}

async function planReportWithFallback(job, apiKey, userGrounding) {
  const parsed = await requestFallbackPlan(job, apiKey, userGrounding)
  const parsedSections = Array.isArray(parsed.sections) ? parsed.sections : []
  const title = job.title || job.topic || 'Research summary'
  const doc = parsedSections.find((s) => s?.kind === 'document')

  // If even the fallback planner produced nothing, fail rather than papering over it. This
  // used to emit `findings[0].oneLiner`, which falls back to the *search query* — that is how
  // a report shipped whose entire body was "…under complexity. overview key facts and trends".
  if (!doc?.html || String(doc.html).trim().length < 200) {
    throw new Error('Synthesis produced no usable report body')
  }

  const rawHtml = String(doc.html)

  // The fallback planner never sees the numbered source list, so it writes no [[n]] tokens.
  // Running it through the same assembler still gives the report its dateline and a
  // deterministic Sources section built from whatever structured sources we gathered.
  const { html, citations } = assembleResearchReportHtml({
    html: rawHtml,
    sources: buildSourceList({
      structured: collectStructuredSources(job),
      text: JSON.stringify(job.findings || []),
      max: 24,
    }),
    topic: job.topic || title,
    outputStyle: job.outputStyle || 'deep_dive',
    timestamp: job.createdAt || Date.now(),
  })

  return {
    sections: [{ kind: 'document', title: doc?.title || title, html }],
    citations: { ...citations, fallbackPlanner: true },
  }
}
