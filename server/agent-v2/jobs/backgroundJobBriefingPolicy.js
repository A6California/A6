/**
 * Watcher state has its own chronicle, episodes, and presence UI. Feeding the
 * reused watcher job through the generic background-work prompt path labels it
 * as research and leaks internal pacing logs into Em context.
 */
export function shouldIncludeBackgroundJobBriefing(job) {
  return Boolean(job && job.jobType !== 'recipe' && job.jobType !== 'watcher')
}
