/**
 * Run a durable Em job to completion in-process (no Workflow SDK).
 * Used when `vercel dev` serves API without Vite's workflow transform (`workflowId` missing).
 */

import { getEmJob, saveEmJob } from './museJobStore.js'
import { advanceEmJobOneStep } from './museJobStepLogic.js'
import { resolveOpenRouterApiKeyForUser } from '../../account/openRouterKeyHelpers.js'
import { jobNeedsOpenRouterKey } from './museJobOpenRouterPolicy.js'

/**
 * @param {import('@vercel/kv').VercelKV} kv
 * @param {string} userId
 * @param {string} jobId
 * @param {{ maxIterations?: number }} [opts]
 */
export async function runEmDurableJobInline(kv, userId, jobId, opts = {}) {
  const maxIterations = opts.maxIterations ?? 24

  // Fetch the job first so we can check its type before requiring OpenRouter
  const firstJob = await getEmJob(kv, userId, jobId)
  if (!firstJob) throw new Error('Job not found')

  const apiKey = await resolveOpenRouterApiKeyForUser(kv, userId)
  if (!apiKey && jobNeedsOpenRouterKey(firstJob)) {
    throw new Error('No OpenRouter API key (user Settings or OPENROUTER_API_KEY)')
  }

  let last = null
  for (let i = 0; i < maxIterations; i += 1) {
    const job = await getEmJob(kv, userId, jobId)
    if (!job) throw new Error('Job not found')
    last = job
    if (job.status === 'done' || job.status === 'failed') {
      return { job, iterations: i }
    }
    await advanceEmJobOneStep(job, apiKey)
    await saveEmJob(kv, job)
  }

  return { job: last, iterations: maxIterations, truncated: true }
}
