/**
 * Whether a durable job tick needs an OpenRouter key before advancing.
 * Matches emJobWorker cron behavior (image → Gemini; watcher → optional LLM).
 *
 * @param {{ jobType?: string } | null | undefined} job
 */
export function jobNeedsOpenRouterKey(job) {
  const type = job?.jobType
  return type !== 'image' && type !== 'watcher' && type !== 'edition'
}
