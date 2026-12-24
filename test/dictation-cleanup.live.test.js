import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { acceptCleanup, localCleanup, modelCleanup } from '../src/runtime/dictation/cleanup.js'

/**
 * Live eval: the real model cleans every fixture transcript and must pass the
 * same guard the app uses. Runs only with A6_LIVE_MUSE=1 and an OpenRouter
 * key in env, so it never gates CI. `A6_LIVE_MUSE=1 npm run eval`.
 */

const KEY = process.env.A6_OPENROUTER_API_KEY || process.env.OPENROUTER_API_KEY
const LIVE = Boolean(process.env.A6_LIVE_MUSE) && Boolean(KEY)
const CASES = JSON.parse(readFileSync(new URL('./fixtures/dictation/cleanup-cases.json', import.meta.url), 'utf8'))
const RAWS = [...new Set([...CASES.local, ...CASES.tooFar, ...CASES.acceptable].map((c) => c.raw))]
  .filter((raw) => localCleanup(raw).split(' ').length >= 4)

describe.skipIf(!LIVE)('dictation cleanup (live model)', () => {
  for (const raw of RAWS) {
    it(`cleans without going too far: ${JSON.stringify(raw)}`, async () => {
      const cleaned = await modelCleanup(raw, { keys: { openrouter: KEY }, env: {}, timeoutMs: 20_000 })
      expect(acceptCleanup(raw, cleaned), cleaned).toEqual({ ok: true })
    }, 30_000)
  }
})
