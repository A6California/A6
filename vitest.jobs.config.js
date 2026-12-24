import { defineConfig } from 'vitest/config'

/**
 * The background-jobs tests, on their own: `npm run test:jobs`.
 *
 * `npm test` and CI leave `server/agent-v2/jobs/**` out (see vitest.config.js).
 * Espen decided on 19 Nov 2026 (A6-617) to run these on their own first and
 * only later consider CI. No model is called; unset A6_OPENROUTER_API_KEY.
 */
export default defineConfig({
  test: {
    include: ['server/agent-v2/jobs/**/*.test.js'],
    exclude: [
      '**/node_modules/**',
      // Tests the hosted jobs routes (routes/api/muse/jobs.js, jobs-cron.js),
      // which are not in this repo, so the file cannot load here.
      'server/agent-v2/jobs/museJobsHttp.test.js',
    ],
    fileParallelism: false,
  },
})
