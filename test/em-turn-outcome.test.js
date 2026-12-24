import { describe, expect, it } from 'vitest'
import { turnOutcome } from '../src/runtime/muse.js'

describe('turn log outcome (A6-629)', () => {
  it('logs a turn whose model round failed as failed, with the round and status', () => {
    expect(turnOutcome({ roundError: { round: 5, status: 400, message: 'Provider returned error' } }))
      .toEqual({ ok: false, error: 'round 5 HTTP 400: Provider returned error' })
  })

  it('logs a timed-out round without a status', () => {
    expect(turnOutcome({ roundError: { round: 4, message: 'LLM round 4 timed out after 120000ms' } }))
      .toEqual({ ok: false, error: 'round 4: LLM round 4 timed out after 120000ms' })
  })

  it('logs a finished turn as ok', () => {
    expect(turnOutcome({ content: 'Done.' })).toEqual({ ok: true })
  })
})
