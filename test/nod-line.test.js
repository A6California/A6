/** @vitest-environment node */
import { describe, expect, it, vi } from 'vitest'
import { composeNodLine, validateNodLine } from '../server/agent-v2/nodLine.js'

// Representative output for the founder's paper-search request; no paid model call.
const PAPER_ASK = 'Find 10 additional arXiv papers less than 6 months old that intersect with what A6 knows about my projects.'
const PAPER_UPDATE = "I'll look for 10 more arXiv papers from the last six months, using your current projects as the relevance filter. I'll compare against the earlier recommendations to avoid repeats."
const response = (content = PAPER_UPDATE, finish_reason = 'stop') => ({
  ok: true, json: async () => ({ choices: [{ finish_reason, message: { content } }] }),
})

describe('contextual wait line', () => {
  it('preserves useful request phrases and sends bounded context with no tools', async () => {
    const fetchImpl = vi.fn(async () => response())
    const signal = new AbortController().signal
    const history = [
      { role: 'system', content: 'Private system context' },
      ...Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `Message ${i}: ${'x'.repeat(500)}` })),
      { role: 'assistant', content: [{ type: 'image_url', image_url: { url: 'private image' } }] },
    ]
    const line = await composeNodLine({ text: PAPER_ASK, history, activity: 'Extended research.', apiKey: 'test-key', signal, fetchImpl })
    expect(line).toBe(PAPER_UPDATE)
    expect(fetchImpl).toHaveBeenCalledOnce()
    const [url, request] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions')
    expect(request.signal).toBe(signal)
    const body = JSON.parse(request.body)
    expect(body.tools).toBeUndefined()
    expect(body.stream).toBe(false)
    expect(body.max_tokens).toBeLessThanOrEqual(180)
    expect(body.messages[0].content).toContain('do not claim anything has been found')
    const input = JSON.parse(body.messages[1].content)
    expect(input.request).toBe(PAPER_ASK)
    expect(input.recent).toHaveLength(4)
    expect(input.recent.every(m => m.content.length <= 300)).toBe(true)
    expect(input.recent[0].content).toContain('Message 4:')
    expect(request.body).not.toContain('Private system context')
    expect(request.body).not.toContain('private image')
  })

  it('limits a long request and retains the recent conversation needed for follow-ups', async () => {
    const fetchImpl = vi.fn(async () => response())
    await composeNodLine({ text: 'x'.repeat(10_000), history: [{ role: 'assistant', content: 'The earlier ten papers.' }], apiKey: 'key', fetchImpl })
    const input = JSON.parse(JSON.parse(fetchImpl.mock.calls[0][1].body).messages[1].content)
    expect(input.request.length).toBeLessThanOrEqual(2000)
    expect(input.recent[0].content).toBe('The earlier ten papers.')
  })

  it.each(['missing key', 'aborted'])('makes no request when %s', async kind => {
    const controller = new AbortController()
    if (kind === 'aborted') controller.abort()
    const fetchImpl = vi.fn()
    expect(await composeNodLine({ text: PAPER_ASK, apiKey: kind === 'missing key' ? '' : 'key', signal: controller.signal, fetchImpl })).toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it.each(['http', 'json', 'network', 'truncated'])('fails quietly without retry on %s failure', async kind => {
    const fetchImpl = vi.fn(async () => {
      if (kind === 'network') throw new Error('offline')
      if (kind === 'http') return { ok: false }
      if (kind === 'json') return { ok: true, json: async () => { throw new Error('bad JSON') } }
      return response(PAPER_UPDATE, 'length')
    })
    expect(await composeNodLine({ text: PAPER_ASK, apiKey: 'key', fetchImpl })).toBeNull()
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it.each([null, '', 'Still working', 'A line.\nAnother line.', 'A question?', '**A line.**', 'See https://example.com.', `${'word '.repeat(61)}.`])('rejects malformed output: %s', raw => {
    expect(validateNodLine(raw)).toBeNull()
  })
})
