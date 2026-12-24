/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../local-stubs/feedbackLogStore.js', () => ({
  appendFeedbackLog: vi.fn(async (payload, { userId }) => ({
    id: 'fb-1',
    timestamp: '2026-08-06T00:00:00.000Z',
    userId,
    ...payload,
  })),
}))

import { appendFeedbackLog } from '../../local-stubs/feedbackLogStore.js'
import { handler, schema } from './logFeedback.js'

describe('log_feedback', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('exposes the core tool schema', () => {
    expect(schema.function.name).toBe('log_feedback')
    expect(schema.function.parameters.required).toContain('verdict')
  })

  it('logs up feedback without requiring a note', async () => {
    const events = []
    const result = await handler(
      { verdict: 'up', note: 'that was helpful' },
      {
        userId: 'user-1',
        feedbackSessionId: 'sess-1',
        promptVersion: 'em-v2.4.7',
        agentType: 'home',
        model: 'test-model',
        langsmithRunId: 'run-abc',
        sseWriter: { write: (e) => events.push(e) },
      },
    )

    expect(result).toMatchObject({ ok: true, logged: true, verdict: 'up', feedbackId: 'fb-1' })
    expect(result.userMessage).toMatch(/not a bug report/)
    expect(appendFeedbackLog).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-1',
        promptVersion: 'em-v2.4.7',
        verdict: 'up',
        agentType: 'home',
        model: 'test-model',
        langsmithRunId: 'run-abc',
        messageId: expect.stringMatching(/^verbal-/),
        outputPreview: expect.stringContaining('[via Em chat]'),
      }),
      { userId: 'user-1' },
    )
    expect(events).toEqual([
      expect.objectContaining({ type: 'feedback_logged', verdict: 'up', feedbackId: 'fb-1' }),
    ])
  })

  it('requires a note for down feedback', async () => {
    const result = await handler({ verdict: 'down' }, { userId: 'user-1' })
    expect(result.error).toMatch(/note is required/i)
    expect(appendFeedbackLog).not.toHaveBeenCalled()
  })

  it('rejects missing userId', async () => {
    const result = await handler({ verdict: 'up' }, {})
    expect(result.error).toMatch(/userId/i)
  })

  it('points at the prior assistant reply turn instead of the filing turn', async () => {
    const priorTurnId = '11111111-1111-4111-8111-111111111111'
    const filingTurnId = '22222222-2222-4222-8222-222222222222'
    const result = await handler(
      { verdict: 'down', note: 'that last reply was wrong' },
      {
        userId: 'user-1',
        surfaceId: 'home',
        turnId: filingTurnId,
        langsmithRunId: 'filing-run',
        model: 'test-model',
        conversation: [
          { role: 'user', content: 'do something' },
          { role: 'assistant', content: 'wrong reply', turnId: priorTurnId },
        ],
      },
    )

    expect(result).toMatchObject({ ok: true, logged: true, turnId: priorTurnId })
    const [payload] = appendFeedbackLog.mock.calls[0]
    expect(payload.turnId).toBe(priorTurnId)
    expect(payload.langsmithRunId).toBeUndefined()
  })
})
