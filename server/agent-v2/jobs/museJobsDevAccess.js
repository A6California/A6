/**
 * Shared rules for Em durable jobs in local / preview / production.
 * vercel dev may set NODE_ENV=production and sometimes VERCEL_ENV=preview.
 */

/** True for common affirmative env values (avoids BOM / casing issues). */
export function isTruthyEnv(name) {
  const v = String(process.env[name] ?? '')
    .trim()
    .toLowerCase()
  return v === 'true' || v === '1' || v === 'yes'
}

/** Anonymous dev-user for /api/muse/jobs when there is no session. */
export function allowEmJobsAnonymousDevUser() {
  const v = process.env.VERCEL_ENV
  if (v === 'production') return false
  if (v === 'preview') return isTruthyEnv('ALLOW_JOBS_CRON_DEV')
  return true
}

/** Unauthenticated POST/GET to /api/muse/jobs-cron (manual “Tick worker”). */
export function allowEmJobsCronDevBypass() {
  const v = process.env.VERCEL_ENV
  if (v === 'production') return false
  if (v === 'preview') return isTruthyEnv('ALLOW_JOBS_CRON_DEV')
  return true
}

