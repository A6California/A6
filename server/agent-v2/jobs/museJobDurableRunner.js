/**
 * Shared entry to run an Em durable job outside the cron queue (Workflow SDK or inline fallback).
 * Used by POST /api/muse/jobs-workflow-start and optional auto-start on job create (Phase 1).
 */

import process from 'node:process'
import { start } from '../../local-stubs/workflowApi.js'
import { getEmJob } from './museJobStore.js'
import { runEmDurableJobInline } from './museJobInlineRunner.js'
import { runEmDurableJobWorkflow } from '../../local-stubs/museDurableJob.workflow.js'

export function isWorkflowRunnerEnabled() {
  const vercelEnv = process.env.VERCEL_ENV
  if (vercelEnv === 'production') {
    return process.env.MUSE_JOBS_WORKFLOW_ENABLED === 'true'
  }
  return process.env.MUSE_JOBS_WORKFLOW_DISABLED !== 'true'
}

/**
 * @param {import('@vercel/kv').VercelKV} kv
 * @param {string} userId
 * @param {string} jobId
 * @param {{ logTag?: string, forceInline?: boolean }} [opts]
 * @returns {Promise<
 *   | { outcome: 'disabled' }
 *   | { outcome: 'not_found' }
 *   | { outcome: 'already_finished'; job: object }
 *   | { outcome: 'workflow_scheduled'; jobId: string }
 *   | { outcome: 'inline_complete'; jobId: string; job: object; iterations: number; truncated: boolean }
 * >}
 */
export async function executeEmDurableJobRunner(kv, userId, jobId, opts = {}) {
  const logTag = opts.logTag || 'em-durable-runner'
  const t0 = Date.now()

  if (!isWorkflowRunnerEnabled()) {
    return { outcome: 'disabled' }
  }

  const job = await getEmJob(kv, userId, jobId)
  if (!job) return { outcome: 'not_found' }
  if (job.status === 'done' || job.status === 'failed') {
    return { outcome: 'already_finished', job }
  }

  const forceInline = opts.forceInline === true || process.env.MUSE_JOBS_FORCE_INLINE_WORKFLOW === 'true'
  const hasWorkflowMeta = typeof runEmDurableJobWorkflow?.workflowId === 'string'
  if (hasWorkflowMeta && !forceInline) {
    await start(runEmDurableJobWorkflow, [userId, jobId])
    console.log(
      JSON.stringify({
        tag: logTag,
        emJobRunner: true,
        mode: 'workflow',
        jobId,
        userId,
        ms: Date.now() - t0,
      }),
    )
    return { outcome: 'workflow_scheduled', jobId }
  }

  console.warn(
    forceInline
      ? `[${logTag}] Inline workflow runner forced for local/dev request.`
      : `[${logTag}] No workflow metadata (vercel dev). Running inline job runner.`
  )
  const { job: finished, iterations, truncated } = await runEmDurableJobInline(kv, userId, jobId)
  console.log(
    JSON.stringify({
      tag: logTag,
      emJobRunner: true,
      mode: 'inline_dev_fallback',
      jobId,
      userId,
      iterations,
      truncated: Boolean(truncated),
      ms: Date.now() - t0,
    }),
  )
  return {
    outcome: 'inline_complete',
    jobId,
    job: finished,
    iterations,
    truncated: Boolean(truncated),
  }
}
