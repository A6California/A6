import { createEmJob, requeueEmJobForWorker } from '../jobs/museJobStore.js'
import { executeEmDurableJobRunner, isWorkflowRunnerEnabled } from '../jobs/museJobDurableRunner.js'
import { getRecipe, normalizeRecipeEnrollment } from './_registry.js'
import {
  RECIPES_USER_INDEX_KEY,
  acquireRecipeRunLock,
  getRecipeState,
  indexRecipeJobForSurface,
  markRecipeRun,
  recipeEnrollmentId,
  shouldRunEnrollment,
} from './recipeStore.js'
import { isRecipeBetaFeatureEnabled } from './recipeBetaAccess.js'
import { isProductionApiRuntime } from '../../../routes/api/utils/resolveRequestUserId.js'

export function dailySurfaceIdForDay(dayKey) {
  return `daily-${dayKey}`
}

export async function scanDueRecipes(kv, now = new Date(), { maxUsers = 50 } = {}) {
  if (isProductionApiRuntime() && !isRecipeBetaFeatureEnabled()) {
    return []
  }

  const userIds = ((await kv.smembers(RECIPES_USER_INDEX_KEY).catch(() => [])) || [])
    .map(String)
    .filter(Boolean)
    .slice(0, maxUsers)
  const results = []

  for (const userId of userIds) {
    const state = await getRecipeState(kv, userId)
    for (const rawEnrollment of state.enrollments || []) {
      if (!rawEnrollment?.enabled) continue
      const userRecipeId = rawEnrollment.userRecipeId || null
      const userDefinition = userRecipeId
        ? state.userRecipes?.find((item) => item.id === userRecipeId)
        : null
      const recipe = userRecipeId ? null : getRecipe(rawEnrollment.recipeId)
      if (!recipe && !userDefinition) {
        results.push({ userId, recipeId: recipeEnrollmentId(rawEnrollment), skipped: 'unknown_recipe' })
        continue
      }

      const enrollment = userDefinition
        ? {
          ...rawEnrollment,
          recipeId: userRecipeId,
          recipeKind: 'user',
          recipeConfig: userDefinition.recipeConfig,
          version: userDefinition.version || rawEnrollment.version || 1,
        }
        : normalizeRecipeEnrollment(rawEnrollment.recipeId, rawEnrollment)
      const due = shouldRunEnrollment({ ...enrollment, runs: state.runs }, now)
      if (!due.due) {
        results.push({ userId, recipeId: recipeEnrollmentId(enrollment), skipped: due.reason })
        continue
      }

      const locked = await acquireRecipeRunLock(kv, userId, enrollment.recipeId, due.dayKey)
      if (!locked) {
        results.push({ userId, recipeId: enrollment.recipeId, skipped: 'locked' })
        continue
      }

      const surfaceId = dailySurfaceIdForDay(due.dayKey)
      const workflowEnabled = isWorkflowRunnerEnabled()
      const job = await createEmJob(kv, {
        userId,
        surfaceId,
        title: recipe?.name || userDefinition.recipeConfig.name,
        jobType: 'recipe',
        recipeId: userDefinition ? null : enrollment.recipeId,
        userRecipeId: userDefinition ? userRecipeId : null,
        recipeVersion: enrollment.version,
        params: enrollment.params,
        userRecipeConfig: userDefinition?.recipeConfig || null,
        targetDate: due.dayKey,
        timezone: enrollment.timezone,
        schedule: enrollment.schedule,
        skipWorkerQueue: workflowEnabled,
      })
      await indexRecipeJobForSurface(kv, userId, surfaceId, job.jobId)
      await markRecipeRun(kv, userId, due.runKey, {
        status: 'enqueued',
        jobId: job.jobId,
        surfaceId,
        enqueuedAt: new Date().toISOString(),
      })

      let runner = null
      if (workflowEnabled) {
        runner = await executeEmDurableJobRunner(kv, userId, job.jobId, {
          logTag: 'recipe-scan-auto-start',
        }).catch((error) => ({ outcome: 'error', error: error?.message || String(error) }))
        if (!['workflow_scheduled', 'inline_complete', 'already_finished'].includes(runner?.outcome)) {
          await requeueEmJobForWorker(kv, job)
          await markRecipeRun(kv, userId, due.runKey, {
            status: 'enqueued',
            jobId: job.jobId,
            surfaceId,
            fallback: 'cron_queue',
            fallbackReason: runner?.outcome || 'workflow_start_failed',
          })
        }
      }

      results.push({
        userId,
        recipeId: recipeEnrollmentId(enrollment),
        jobId: job.jobId,
        surfaceId,
        runner: runner?.outcome || (workflowEnabled ? 'workflow_requested' : 'cron_queue'),
      })
    }
  }

  return results
}
