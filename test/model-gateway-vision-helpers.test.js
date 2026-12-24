/**
 * What the four "look at a picture" helpers send and how they read what comes back:
 * the focused check, the diagnosis, the layout review and the style read.
 * It says nothing about how they send it, so it holds on both sides of the move to
 * server/agent/shared/modelGateway.js (it passed on the code before that move too).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { helperKeyFor } from '../src/runtime/byok/chatgpt-gateway.js'
import { runVisualLayoutReview } from '../server/agent-v2/layout/visualReview.js'
import { readStyleFromImages } from '../server/agent-v2/style/readStyle.js'
import { runFastVisualVerification, runVisualDiagnostic } from '../server/agent-v2/verification/fastVisualVerification.js'

const IMG = 'data:image/png;base64,AAAA'
const KEY = 'sk-test-secret'

const HELPERS = [
  {
    name: 'focused check',
    title: 'A6 fast visual confirmation',
    run: (extra) => runFastVisualVerification({ dataUrl: IMG, expectation: 'the node is green', apiKey: KEY, ...extra }),
    settings: { max_tokens: 320, temperature: 0 },
    timeoutMs: 6_000,
    failed: (result) => result.observed,
    http: 'Fast visual confirmation failed (429).',
    threw: 'Visual confirmation failed: ',
  },
  {
    name: 'diagnosis',
    title: 'A6 visual diagnosis',
    run: (extra) => runVisualDiagnostic({ focusedDataUrl: IMG, expectation: 'the node is green', apiKey: KEY, ...extra }),
    settings: { max_tokens: 520, temperature: 0 },
    timeoutMs: 10_000,
    failed: (result) => result.observed,
    http: 'Visual diagnosis failed (429).',
    threw: 'Visual diagnosis failed: ',
  },
  {
    name: 'layout review',
    title: 'A6 visual layout review',
    run: (extra) => runVisualLayoutReview({ dataUrl: IMG, apiKey: KEY, ...extra }),
    settings: { max_tokens: 900, temperature: 0.1 },
    timeoutMs: null,
    failed: (result) => result.error,
    http: 'Vision review failed (429): slow down',
    threw: 'Vision review failed: ',
  },
  {
    name: 'style read',
    title: 'A6 style reading',
    run: (extra) => readStyleFromImages({ imageUrls: [IMG], apiKey: KEY, ...extra }),
    settings: { max_tokens: 2400, temperature: 0.1 },
    timeoutMs: null,
    failed: (result) => result.error,
    http: 'Style reading failed (429): slow down',
    threw: 'Style reading failed: ',
  },
]

const answer = (content = '{}', usage = { total_tokens: 72 }) => new Response(JSON.stringify({ choices: [{ message: { content } }], usage }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe.each(HELPERS)('$name', ({ title, run, settings, timeoutMs, failed, http, threw }) => {
  it('sends one request with the same address, headers and settings', async () => {
    const fetchImpl = vi.fn(async () => answer())
    const result = await run({ fetchImpl })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://a6.inc',
      'X-Title': title,
    })
    const { model, messages, ...rest } = JSON.parse(init.body)
    expect(rest).toEqual(settings)
    expect(model).toBe(result.model)
    expect(messages.map((message) => message.role)).toEqual(['system', 'user'])
    expect(messages[1].content.at(-1)).toEqual({ type: 'image_url', image_url: { url: IMG } })
    expect(result.tokens).toBe(72)
  })

  it('keeps its own time limit, or none', async () => {
    const limit = new AbortController().signal
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit)
    const fetchImpl = vi.fn(async () => answer())
    await run({ fetchImpl })
    const [, init] = fetchImpl.mock.calls[0]
    expect(timeout.mock.calls).toEqual(timeoutMs ? [[timeoutMs]] : [])
    if (timeoutMs) expect(init.signal).toBe(limit)
    else expect(init).not.toHaveProperty('signal')
  })

  it('reports a refused or broken request in its own words, once, without the key', async () => {
    const log = ['log', 'warn', 'error'].map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
    const refused = vi.fn(async () => new Response('slow down', { status: 429 }))
    const broken = vi.fn(async () => { throw new Error('socket hang up') })
    const notJson = vi.fn(async () => new Response('<html>'))
    const results = [await run({ fetchImpl: refused }), await run({ fetchImpl: broken }), await run({ fetchImpl: notJson })]

    expect(failed(results[0])).toBe(http)
    expect(failed(results[1])).toBe(`${threw}socket hang up`)
    expect(failed(results[2])).toContain(threw)
    for (const send of [refused, broken, notJson]) expect(send).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(results)).not.toContain(KEY)
    for (const spy of log) expect(spy).not.toHaveBeenCalled()
  })

  it('uses the fetch in place when it is called, so a ChatGPT sign-in still answers it', async () => {
    const calls = []
    vi.stubGlobal('fetch', async (url, init = {}) => {
      calls.push({ url: String(url), auth: new Headers(init.headers).get('authorization') })
      return new Response([
        { type: 'response.output_text.delta', delta: '{}' },
        { type: 'response.completed', response: { usage: { input_tokens: 9, output_tokens: 5, total_tokens: 14 } } },
      ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''))
    })
    const apiKey = helperKeyFor('vision-helpers', async () => ({ accessToken: 'at-plan', models: ['gpt-9'], mainModel: 'gpt-9', smallModel: 'gpt-9' }))
    const result = await run({ apiKey })
    expect(calls).toEqual([{ url: 'https://api.openai.com/v1/responses', auth: 'Bearer at-plan' }])
    expect(result.tokens).toBe(14)
  })
})

describe('a check that runs out of time', () => {
  it.each([
    ['focused check', HELPERS[0], 'Visual confirmation exceeded 5ms.'],
    ['diagnosis', HELPERS[1], 'Visual diagnosis exceeded 5ms.'],
  ])('%s stops the request and says so', async (_name, helper, message) => {
    let stopped = false
    const fetchImpl = (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { stopped = true; reject(signal.reason) })
    })
    const result = await helper.run({ fetchImpl, timeoutMs: 5 })
    expect(stopped).toBe(true)
    expect(result).toMatchObject({ status: 'uncertain', observed: message, tokens: null })
  })
})
