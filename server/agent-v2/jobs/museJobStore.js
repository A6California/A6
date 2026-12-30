/**
 * KV persistence for durable Em canvas jobs (research + synthesis + queued client actions).
 *
 * Keys:
 *   muse-job:{userId}:{jobId}  — full job document
 *   muse-jobs-pending          — Redis list of JSON { userId, jobId } for cron processing
 */

import { randomBytes } from 'crypto'

export const JOB_KEY_PREFIX = 'muse-job:'
export const PENDING_QUEUE_KEY = 'muse-jobs-pending'
const IMAGE_GRID_SLOT_PREFIX = 'muse-image-grid-slot:'
export const JOB_TTL_SECONDS = 60 * 60 * 24 * 7 // 7 days

export function jobKey(userId, jobId) {
  return `${JOB_KEY_PREFIX}${userId}:${jobId}`
}

export function newJobId() {
  return `mj_${Date.now()}_${randomBytes(4).toString('hex')}`
}

function imageGridSlotKey(userId, surfaceId) {
  return `${IMAGE_GRID_SLOT_PREFIX}${userId}:${surfaceId}`
}

function normalizeImagePlacement(placement = {}) {
  const next = { ...(placement || {}) }
  const hasExplicitXY = Number.isFinite(next.x) || Number.isFinite(next.y)
  if (!next.placementMode && !hasExplicitXY) {
    next.placementMode = 'grid'
  }
  return next
}

/**
 * @param {import('@vercel/kv').VercelKV} kv
 * @param {{
 *   userId: string, surfaceId: string, title?: string,
 *   jobType?: 'research' | 'image' | 'recipe',
 *   // Research fields
 *   topic?: string, outputStyle?: string, sourceCount?: number, focusAreas?: string[], queries?: string[],
 *   // Frozen user board/memory brief for synthesis fidelity (A6-371). Never used as a search query.
 *   userGrounding?: { text: string, included?: string[], dropped?: string[], chars?: number, charBudget?: number, capturedAt?: string } | null,
 *   // Sources earlier searches on this board found ({ title, url, content }), for the writer only.
 *   boardSources?: Array<{ title?: string, url: string, content?: string }>,
 *   // Image fields
 *   prompt?: string, aspectRatio?: string, referenceImageDataUrl?: string,
 *   mode?: 'generate' | 'compose',
 *   sourceImageUrls?: string[], maskImageUrl?: string|null, preserveSubjects?: boolean,
 *   placement?: { x?: number, y?: number, w?: number, h?: number, placementMode?: 'absolute'|'grid', gridIndex?: number, gridCols?: number, gap?: number, originX?: number, originY?: number },
 *   // Recipe fields
 *   recipeId?: string, userRecipeId?: string, recipeVersion?: number, params?: object, userRecipeConfig?: object, targetDate?: string, timezone?: string, schedule?: string, preview?: boolean, layoutOnly?: boolean,
 *   taskId?: string|null, continuation?: object|null,
 *   skipWorkerQueue?: boolean, viewportCenter?: object, placementContext?: object
 * }} input
 */
export async function createEmJob(kv, {
  userId, surfaceId, title,
  jobType = 'research',
  // Research
  topic, outputStyle = 'deep_dive', sourceCount = 10, focusAreas = [], queries,
  userGrounding = null,
  boardSources = [],
  // Image
  prompt, aspectRatio = 'square', referenceImageDataUrl = null, placement = {},
  mode = 'generate', sourceImageUrls = null, maskImageUrl = null, preserveSubjects = true,
  taskId = null, continuation = null,
  // Recipe
  recipeId, userRecipeId = null, recipeVersion = 1, params = {}, userRecipeConfig = null, targetDate = null, timezone = 'UTC', schedule = null, preview = false, layoutOnly = false,
  skipWorkerQueue = false, viewportCenter = null, placementContext = null,
}) {
  const jobId = newJobId()
  const now = new Date().toISOString()

  let job
  if (jobType === 'image') {
    const normalizedPlacement = normalizeImagePlacement(placement)
    if (
      normalizedPlacement.placementMode === 'grid'
      && !Number.isFinite(normalizedPlacement.gridIndex)
      && typeof kv?.incr === 'function'
    ) {
      try {
        // Use a monotonic slot so concurrent image jobs can land in deterministic grid cells.
        const nextSlot = await kv.incr(imageGridSlotKey(userId, surfaceId))
        normalizedPlacement.gridIndex = Math.max(0, Number(nextSlot || 1) - 1)
      } catch {
        // Non-fatal: step logic falls back to index 0 when counter is unavailable.
      }
    }

    const imageMode = mode === 'compose' ? 'compose' : 'generate'
    const sources = Array.isArray(sourceImageUrls)
      ? sourceImageUrls.filter((u) => typeof u === 'string' && u.trim()).slice(0, 16)
      : []
    job = {
      jobId,
      userId,
      surfaceId,
      jobType: 'image',
      title: title || `Image: ${(prompt || '').slice(0, 50)}${(prompt || '').length > 50 ? '…' : ''}`,
      prompt,
      aspectRatio,
      referenceImageDataUrl,
      mode: imageMode,
      sourceImageUrls: sources,
      maskImageUrl: typeof maskImageUrl === 'string' && maskImageUrl.trim() ? maskImageUrl.trim() : null,
      preserveSubjects: preserveSubjects !== false,
      placement: normalizedPlacement,
      taskId: typeof taskId === 'string' && taskId.trim() ? taskId.trim() : null,
      continuation: continuation && typeof continuation === 'object' ? continuation : null,
      status: 'queued',
      phase: 'queued',
      logs: [imageMode === 'compose' ? 'Compose image job created' : 'Image job created'],
      canvasQueue: [],
      viewportCenter: viewportCenter || null,
      error: null,
      lockUntil: 0,
      createdAt: now,
      updatedAt: now,
    }
  } else if (jobType === 'recipe') {
    job = {
      jobId,
      userId,
      surfaceId,
      jobType: 'recipe',
      title: title || 'Daily update',
      recipeId,
      userRecipeId,
      recipeVersion,
      params: params && typeof params === 'object' ? params : {},
      userRecipeConfig: userRecipeConfig && typeof userRecipeConfig === 'object' ? userRecipeConfig : null,
      targetDate,
      timezone,
      schedule,
      preview: preview === true,
      layoutOnly: layoutOnly === true,
      status: 'queued',
      phase: 'queued',
      logs: [layoutOnly ? 'Recipe layout refresh queued' : 'Recipe job created'],
      canvasQueue: [],
      viewportCenter: viewportCenter || null,
      placement: normalizeImagePlacement(placement),
      error: null,
      lockUntil: 0,
      createdAt: now,
      updatedAt: now,
    }
  } else {
    const { researchQueries, researchPlanState } = resolveInitialResearchQueries({ topic, outputStyle, focusAreas, title, queries })
    const searchSubject = deriveSearchSubject(topic, title)
    // userGrounding is fidelity context for the writer only — never folded into
    // researchQueries / searchSubject (see deriveSearchSubject trap in A6-371).
    const frozenGrounding =
      userGrounding && typeof userGrounding === 'object' && typeof userGrounding.text === 'string'
        ? {
            text: userGrounding.text,
            included: Array.isArray(userGrounding.included) ? userGrounding.included : [],
            dropped: Array.isArray(userGrounding.dropped) ? userGrounding.dropped : [],
            chars: Number(userGrounding.chars) || userGrounding.text.length,
            charBudget: Number(userGrounding.charBudget) || userGrounding.text.length,
            capturedAt: userGrounding.capturedAt || now,
          }
        : null
    job = {
      jobId,
      userId,
      surfaceId,
      jobType: 'research',
      title: title || deriveSearchSubject(topic, '') || topic.slice(0, 60),
      topic,
      searchSubject,
      outputStyle,
      sourceCount,
      boardSources: (Array.isArray(boardSources) ? boardSources : [])
        .filter((s) => s?.url)
        .slice(0, 8)
        .map((s) => ({ title: String(s.title || ''), url: s.url, content: String(s.content || '').slice(0, 1_500) })),
      focusAreas,
      // Optional: legacy in-flight jobs omit this field; step logic treats absence as empty.
      ...(frozenGrounding ? { userGrounding: frozenGrounding } : {}),
      status: 'queued',
      phase: 'queued',
      researchQueries,
      researchPlanState,
      researchIdx: 0,
      findings: [],
      logs: [`Queued up ${researchQueries.length} research steps`],
      canvasQueue: [],
      viewportCenter: viewportCenter || placementContext?.viewportCenter || null,
      // Frozen at enqueue so synthesis can place near the user's focus without
      // covering photos/notes that were already on the board.
      placementContext: placementContext && typeof placementContext === 'object'
        ? placementContext
        : null,
      error: null,
      lockUntil: 0,
      createdAt: now,
      updatedAt: now,
    }
  }

  if (skipWorkerQueue && process.env.NODE_ENV !== 'production') {
    // Dev-only hint; we don't want to leak internal runner details into user-visible traces.
    console.log('[emJobStore] skipWorkerQueue — start runner: POST /api/muse/jobs-workflow-start')
  }
  await kv.set(jobKey(userId, jobId), job, { ex: JOB_TTL_SECONDS })
  if (!skipWorkerQueue) {
    await kv.rpush(PENDING_QUEUE_KEY, JSON.stringify({ userId, jobId }))
  }
  return job
}

/**
 * Tavily rejects any query over 400 characters with a hard 400 error. Search engines also
 * degrade badly long before that — a paragraph is not a query. Stay well under.
 */
export const MAX_SEARCH_QUERY_CHARS = 320

/** Length beyond which a topic is treated as a brief to be summarised, not a search subject. */
const LONG_TOPIC_CHARS = 140

export function truncateQueryAtWord(text, max = MAX_SEARCH_QUERY_CHARS) {
  const s = String(text || '').trim().replace(/\s+/g, ' ')
  if (s.length <= max) return s
  const cut = s.slice(0, max)
  const lastSpace = cut.lastIndexOf(' ')
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:.—-]+$/, '')
}

function cleanProvidedQueries(queries) {
  if (!Array.isArray(queries)) return []
  const seen = new Set()
  const out = []
  for (const item of queries) {
    if (out.length >= 6 || typeof item !== 'string') continue
    const collapsed = item.trim().replace(/\s+/g, ' ')
    if (!collapsed || /https?:\/\//i.test(collapsed)) continue
    const clamped = truncateQueryAtWord(collapsed, MAX_SEARCH_QUERY_CHARS)
    const key = clamped.toLowerCase()
    if (!clamped || seen.has(key)) continue
    seen.add(key)
    out.push(clamped)
  }
  return out
}

/**
 * Use caller-supplied targeted queries directly when valid, otherwise fall back
 * to template queries marked `'pending'` so the server planner can upgrade them.
 */
export function resolveInitialResearchQueries({ topic, outputStyle = 'deep_dive', focusAreas = [], title = '', queries = [] } = {}) {
  const provided = cleanProvidedQueries(queries)
  if (provided.length > 0) {
    return { researchQueries: provided, researchPlanState: 'provided' }
  }
  return {
    researchQueries: buildResearchQueries(topic, { outputStyle, focusAreas, title }),
    researchPlanState: 'pending',
  }
}

/**
 * Reduce a research brief to something worth typing into a search box.
 *
 * Agents routinely pass a whole multi-sentence brief as `topic` ("Develop a rigorous argument
 * that… Examine how… End with practical design principles…"). Concatenating template suffixes
 * onto that produced 700+ character queries: Tavily 400-errored on every one, the fallback web
 * plugin returned nothing usable, and the report came out empty.
 *
 * Preference order:
 *   1. An explicit `title` — the agent already wrote a noun-phrase headline for the report.
 *   2. The leading clause of the topic, up to the first sentence or colon break.
 *   3. The topic as-is when it is already short.
 */
export function deriveSearchSubject(topic, title) {
  const cleanTitle = String(title || '').trim().replace(/^research:\s*/i, '')
  const cleanTopic = String(topic || '').trim().replace(/\s+/g, ' ')

  if (cleanTopic.length <= LONG_TOPIC_CHARS && cleanTopic) return cleanTopic
  if (cleanTitle) return truncateQueryAtWord(cleanTitle, 160)
  if (!cleanTopic) return ''

  // No title to lean on: take the opening clause, which is nearly always the actual subject.
  const firstBreak = cleanTopic.search(/(?<=[a-z0-9])[.:;—](?:\s|$)/i)
  const lead = firstBreak > 20 ? cleanTopic.slice(0, firstBreak) : cleanTopic
  return truncateQueryAtWord(lead, 160)
}

export function buildResearchQueries(topic, { outputStyle = 'deep_dive', focusAreas = [], title = '' } = {}) {
  const subject = deriveSearchSubject(topic, title) || String(topic || '').trim()
  const suffixes =
    outputStyle === 'executive_summary'
      ? ['overview key facts and trends', 'key implications and outlook']
      : ['overview key facts and trends', 'evidence data statistics recent', 'implications outlook synthesis']

  const base = suffixes.map((suffix) => truncateQueryAtWord(`${subject} ${suffix}`))
  const focusQueries = (focusAreas || [])
    .slice(0, 3)
    .map((area) => truncateQueryAtWord(`${subject} ${String(area || '').trim()}`))
    .filter((q) => q && q !== subject)

  return [...base, ...focusQueries]
}

export async function getEmJob(kv, userId, jobId) {
  return kv.get(jobKey(userId, jobId)).catch(() => null)
}

export async function saveEmJob(kv, job) {
  job.updatedAt = new Date().toISOString()
  await kv.set(jobKey(job.userId, job.jobId), job, { ex: JOB_TTL_SECONDS })
}

/**
 * Push an existing job back onto the worker list (e.g. lost from queue after a bad pop, or worker never ran).
 * Does not reset job fields — safe when status/phase are still early.
 */
export async function requeueEmJobForWorker(kv, job) {
  await kv.rpush(PENDING_QUEUE_KEY, JSON.stringify({ userId: job.userId, jobId: job.jobId }))
  job.logs = job.logs || []
  job.logs.push(`Picking this back up where we left off…`)
  await saveEmJob(kv, job)
  return job
}

/**
 * Mark canvas ops as applied by the client (idempotent per opId).
 */
export async function ackEmJobCanvasOps(kv, userId, jobId, appliedOpIds = []) {
  const job = await getEmJob(kv, userId, jobId)
  if (!job) return { error: 'Job not found' }
  const set = new Set(appliedOpIds.map(String))
  const now = new Date().toISOString()
  for (const op of job.canvasQueue || []) {
    if (set.has(op.opId)) op.appliedAt = now
  }
  await saveEmJob(kv, job)
  return { ok: true, job }
}
