import { DEFAULT_OPENROUTER_MODEL } from './openaiCompatible.js'

/**
 * Local defaults for models the shared (hosted-origin) code reads from env.
 *
 * The research report writer defaults to a large model on hosted. Locally the
 * person pays per report with their own key, so local writes reports with the
 * same model Em talks with. Change it here, or set
 * MUSE_V2_RESEARCH_WRITE_MODEL in the environment (env always wins).
 *
 * The shared modules read these env vars once, when they load, so this file
 * must be imported before them: it is the first import of serve.js and muse.js.
 */
export const LOCAL_REPORT_WRITER_MODEL = DEFAULT_OPENROUTER_MODEL

export function applyLocalModelDefaults(env = process.env) {
  if (!String(env.MUSE_V2_RESEARCH_WRITE_MODEL || '').trim()) {
    env.MUSE_V2_RESEARCH_WRITE_MODEL = LOCAL_REPORT_WRITER_MODEL
  }
  return env
}

applyLocalModelDefaults()

/**
 * Local has no workflow host, so shared code that would start a job on one
 * (the recipe tools and the recipe scan) puts it on the queue instead, and the
 * local runner (src/runtime/job-runner.js) drains it. Env wins.
 */
export function applyLocalJobDefaults(env = process.env) {
  if (!String(env.MUSE_JOBS_WORKFLOW_DISABLED || '').trim()) {
    env.MUSE_JOBS_WORKFLOW_DISABLED = 'true'
  }
  return env
}

applyLocalJobDefaults()
