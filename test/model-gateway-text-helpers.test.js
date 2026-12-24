/**
 * What the nod line and the outcome critic send and how they read what comes back.
 * It says nothing about how they send it, so it holds on both sides of the move to
 * server/agent/shared/modelGateway.js (it passed on the code before that move too).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { helperKeyFor } from '../src/runtime/byok/chatgpt-gateway.js'
import { resolveA6Model } from '../server/agent/shared/a6ModelRegistry.js'
import { buildCriticInput, buildCriticPrompt, critiqueOutcome } from '../server/agent-v2/critic/outcomeCritic.js'
import { composeNodLine } from '../server/agent-v2/nodLine.js'

const KEY = 'sk-test-secret'
const LINE = 'I will look for ten papers that match your projects.'
const VERDICT = '{"fits":true,"goal":"a poster","produced":"a poster","next":""}'

const HELPERS = [
  {
    name: 'nod line',
    run: (extra) => composeNodLine({ text: 'Find ten papers', activity: 'Research.', apiKey: KEY, ...extra }),
    model: resolveA6Model('budget'),
    settings: { max_tokens: 180, temperature: 0.3, stream: false },
    system: expect.stringContaining('Write a brief waiting update'),
    user: JSON.stringify({ request: 'Find ten papers', recent: [], activity: 'Research.' }),
    content: LINE,
    result: LINE,
  },
  {
    name: 'outcome critic',
    run: (extra) => critiqueOutcome({ userText: 'Make a poster', reply: 'Done.', apiKey: KEY, ...extra }),
    model: resolveA6Model('critic'),
    settings: { temperature: 0 },
    system: buildCriticPrompt(),
    user: buildCriticInput({ userText: 'Make a poster', selectedShapes: [], actions: [], reply: 'Done.' }),
    content: VERDICT,
    result: {
      fits: true, goal: 'a poster', produced: 'a poster', next: '', model: resolveA6Model('critic'),
      input: buildCriticInput({ userText: 'Make a poster', selectedShapes: [], actions: [], reply: 'Done.' }),
    },
  },
]

const answer = (content) => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }], usage: { total_tokens: 72, cost: 0.01 } }))
/** A request that never answers: it ends only when its signal does. */
const hanging = () => vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
  if (signal.aborted) reject(signal.reason)
  signal.addEventListener('abort', () => reject(signal.reason))
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe.each(HELPERS)('$name', ({ run, model, settings, system, user, content, result }) => {
  it('sends one request with the same address, headers, model, prompt and settings', async () => {
    const fetchImpl = vi.fn(async () => answer(content))
    expect(await run({ fetchImpl })).toEqual(result)

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions')
    expect(init.method).toBe('POST')
    // These two never named themselves to OpenRouter: no referer and no title.
    expect(Object.fromEntries(new Headers(init.headers))).toEqual({
      authorization: `Bearer ${KEY}`,
      'content-type': 'application/json',
    })
    expect(JSON.parse(init.body)).toEqual({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      ...settings,
    })
  })

  it('fails quietly, once, without retry or log', async () => {
    const log = ['log', 'warn', 'error'].map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
    const refused = vi.fn(async () => new Response('slow down', { status: 429 }))
    const broken = vi.fn(async () => { throw new Error('socket hang up') })
    const notJson = vi.fn(async () => new Response('<html>'))
    for (const fetchImpl of [refused, broken, notJson]) {
      expect(await run({ fetchImpl })).toBeNull()
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    }
    for (const spy of log) expect(spy).not.toHaveBeenCalled()
  })

  it('stops the request when the caller stops', async () => {
    const stop = new AbortController()
    const fetchImpl = hanging()
    const pending = run({ fetchImpl, signal: stop.signal })
    expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(false)
    stop.abort()
    expect(await pending).toBeNull()
    expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(true)
  })

  it('uses the fetch in place when it is called, so a ChatGPT sign-in still answers it', async () => {
    const calls = []
    vi.stubGlobal('fetch', async (url, init = {}) => {
      calls.push({ url: String(url), auth: new Headers(init.headers).get('authorization') })
      return new Response([
        { type: 'response.output_text.delta', delta: content },
        { type: 'response.completed', response: { usage: { input_tokens: 9, output_tokens: 5, total_tokens: 14 } } },
      ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''))
    })
    const apiKey = helperKeyFor('text-helpers', async () => ({ accessToken: 'at-plan', models: ['gpt-9'], mainModel: 'gpt-9', smallModel: 'gpt-9' }))
    expect(await run({ apiKey })).toEqual(result)
    expect(calls).toEqual([{ url: 'https://api.openai.com/v1/responses', auth: 'Bearer at-plan' }])
  })
})

describe('time limits', () => {
  it('the nod line has none of its own: it passes on the caller\'s signal as it is', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const { signal } = new AbortController()
    const fetchImpl = vi.fn(async () => answer(LINE))
    await HELPERS[0].run({ fetchImpl, signal })
    await HELPERS[0].run({ fetchImpl })
    expect(fetchImpl.mock.calls[0][1].signal).toBe(signal)
    expect(fetchImpl.mock.calls[1][1].signal).toBeUndefined()
    expect(timeout).not.toHaveBeenCalled()
  })

  it.each([['alone', undefined], ['next to the caller\'s signal', new AbortController().signal]])('the critic gives up after twelve seconds, %s', async (_name, signal) => {
    const limit = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal)
    const fetchImpl = hanging()
    const pending = HELPERS[1].run({ fetchImpl, signal })
    expect(timeout.mock.calls).toEqual([[12_000]])
    limit.abort()
    expect(await pending).toBeNull()
  })
})
