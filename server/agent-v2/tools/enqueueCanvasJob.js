/**
 * enqueue_research_report_job — Start a durable research + synthesis job (KV + cron worker).
 * Client polls /api/muse/jobs and applies canvasQueue when ready.
 */

import { createEmJob, requeueEmJobForWorker } from '../jobs/museJobStore.js'
import { executeEmDurableJobRunner, isWorkflowRunnerEnabled } from '../jobs/museJobDurableRunner.js'
import { captureResearchUserGrounding } from '../jobs/researchUserGrounding.js'
import { snapshotDocumentPlacementContext } from './placement/resolveDocumentPlacement.js'

/** Runner outcomes that mean the job is genuinely being worked on. */
const WORKFLOW_ACCEPTED_OUTCOMES = new Set([
  'workflow_scheduled',
  'inline_complete',
  'already_finished',
])

/**
 * Should this job skip the cron queue and start a workflow immediately?
 *
 * Workflow-first by default: the cron queue costs 0–120s of dead time before the first search
 * and shares an 8-tick budget across every queued job, while the workflow runner starts
 * immediately and owns its own steps.
 *
 * Gated on `isWorkflowRunnerEnabled()` — skipping the queue means nothing else will pick the
 * job up, so we only do it when the runner can actually take it. Same guard recipes use
 * (`recipes.js`, `recipeScheduler.js`).
 *
 * Overrides: `MUSE_JOBS_DEFAULT_RUNNER=cron` forces the queue for the whole deployment;
 * the per-session `workflowJobsBeta` flag opts one browser in.
 */
export function resolveWorkflowFirst(ctx = {}, { workflowEnabled = isWorkflowRunnerEnabled() } = {}) {
  // A host whose own runner drains the queue (local A6's in-process ticker)
  // must not run the job inline inside this tool call: that blocks the turn.
  if (ctx.jobQueueOnly === true) return false
  if (!workflowEnabled) return false
  if (ctx.workflowJobsBeta === true) return true
  const runner = String(process.env.MUSE_JOBS_DEFAULT_RUNNER || '').trim().toLowerCase()
  if (runner === 'cron' || runner === 'queue') return false
  return true
}

export const schema = {
  type: 'function',
  function: {
    name: 'enqueue_research_report_job',
    description:
      'Start a durable background research report job. It runs across multiple server invocations and synthesizes findings into a canvas document when complete. Use for explicit deep research, full report, retry/re-run, or navigate-away research requests.',
    parameters: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description:
            'The searchable subject, 3-12 words — this becomes a web search query. NOT the brief or framing. Good: "organizational information overload and coordination failure". Bad: a paragraph describing the argument you want made. Queries over 400 characters are rejected by the search provider and the report comes back empty.',
        },
        title: {
          type: 'string',
          description:
            'Report headline as a noun phrase, e.g. "Organizations Under Information Overload". Used as the document title and as the search subject when topic is long.',
        },
        outputStyle: {
          type: 'string',
          enum: ['executive_summary', 'deep_dive', 'annotated_bibliography'],
          description:
            'executive_summary: concise 400-600 word brief (fast, 2 queries). deep_dive: long-form 1000+ word analysis with subsections (thorough, 3 base + focus queries). annotated_bibliography: source-heavy report linking each finding to its reference (3 queries). Defaults to deep_dive.',
        },
        sourceCount: {
          type: 'number',
          description:
            'Number of web sources to fetch per research query (3–12). Higher = richer grounding, slower. Defaults to 10.',
        },
        focusAreas: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Up to 3 short angles, each a few words, each used as its own search query (e.g. ["market size", "regulatory risks", "key players"]). Keep them terse — these are search terms, not instructions.',
        },
        queries: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional: 1–6 targeted, domain-anchored web search queries (6–11 content words each, distinct angles, no URLs or generic filler like "overview key facts and trends"). Include a critic-worded disconfirming query when an assumption is untested. When omitted, the server plans queries from topic, focusAreas, and board context.',
        },
      },
      required: ['topic'],
    },
  },
}

function extractPlannedQueries(args) {
  return Array.isArray(args.queries) ? args.queries.slice(0, 6) : []
}

export const legacySchema = {
  ...schema,
  function: {
    ...schema.function,
    name: 'enqueue_canvas_job',
    description:
      'Deprecated alias for enqueue_research_report_job. Use enqueue_research_report_job for new durable research report jobs.',
  },
}

export async function handler(args, ctx) {
  if (!ctx.kv) return { error: 'Job system unavailable' }
  const topic = args.topic?.trim()
  if (!topic || topic.length < 3) return { error: 'topic is required (min 3 characters)' }

  const surfaceId = ctx.surfaceId || 'default'
  // Workflow-first. The cron queue costs 0–120s of dead time before the first search and
  // shares an 8-tick budget across every queued job; the workflow runner starts immediately
  // and owns its own steps. Set MUSE_JOBS_DEFAULT_RUNNER=cron to go back.
  const skipWorkerQueue = resolveWorkflowFirst(ctx)
  const outputStyle = args.outputStyle || 'deep_dive'
  const sourceCount = Math.min(12, Math.max(3, Number(args.sourceCount) || 10))
  const focusAreas = Array.isArray(args.focusAreas) ? args.focusAreas.slice(0, 3) : []

  const placementContext = snapshotDocumentPlacementContext(ctx)
  // Freeze board + memory definitions at enqueue so the durable writer can respect
  // the user's private meanings (A6-371). Kept off the search-query path.
  const userGrounding = await captureResearchUserGrounding(ctx)
  // What earlier searches on this board found (local vault record), frozen for the writer.
  const boardSources = typeof ctx.recallResearch === 'function'
    ? await ctx.recallResearch(topic).catch(() => [])
    : []
  const job = await createEmJob(ctx.kv, {
    userId: ctx.userId,
    surfaceId,
    title: args.title?.trim(),
    topic,
    outputStyle,
    sourceCount,
    focusAreas,
    queries: extractPlannedQueries(args),
    userGrounding,
    boardSources,
    skipWorkerQueue,
    viewportCenter: ctx.viewportCenter || null,
    placementContext,
  })

  // Fire the workflow (or inline dev fallback) immediately — don't wait for cron.
  let runnerOutcome = null
  if (skipWorkerQueue && ctx.kv) {
    try {
      const result = await executeEmDurableJobRunner(ctx.kv, ctx.userId, job.jobId, {
        logTag: 'enqueue-research-report-job',
        forceInline: ctx.forceInlineWorkflow === true,
      })
      runnerOutcome = result.outcome
    } catch (err) {
      console.error('[enqueueResearchReportJob] runner start failed:', err?.message)
      runnerOutcome = 'error'
    }

    // Skipping the queue means nothing else will ever pick this job up. If the workflow
    // runner did not actually take it, hand the job back to cron rather than stranding it.
    if (!WORKFLOW_ACCEPTED_OUTCOMES.has(runnerOutcome)) {
      console.warn(
        `[enqueueResearchReportJob] workflow runner did not take job (${runnerOutcome}) — falling back to cron queue`
      )
      try {
        await requeueEmJobForWorker(ctx.kv, job)
      } catch (err) {
        console.error('[enqueueResearchReportJob] cron fallback requeue failed:', err?.message)
      }
      runnerOutcome = `${runnerOutcome}_requeued_to_cron`
    }
  }

  ctx.sseWriter?.write({
    type: 'job_created',
    jobId: job.jobId,
    jobType: job.jobType,
    title: job.title,
    surfaceId: job.surfaceId,
  })

  ctx.sseWriter?.write({
    type: 'progress',
    text: `I've started this in the background — you can keep working. (${job.title})`,
  })

  return {
    jobId: job.jobId,
    status: job.status,
    runnerOutcome,
    message:
      `Started background research job "${job.title}". Keep this board open — the app will track progress and place the result on the canvas when it is ready.`,
  }
}
