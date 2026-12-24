import { describe, expect, it, vi } from 'vitest'
import {
  CHATGPT_RESPONSES_URL, DEFAULT_CHATGPT_MODEL, chatFetchForTarget, pickChatGptDecisionModel, pickChatGptModel, takesReasoningEffort,
  quietTimeout, runPlanResponse, streamChatGptResponse, toResponsesInput, toResponsesTools,
} from './chatgpt-responses.js'
import { resolveDecisionTarget, resolveLocalLlmTarget, resolveVisionLlmTarget } from '../openaiCompatible.js'
import { emStatus, publicKeyStatus } from '../keys.js'

function sse(events) {
  const text = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
  // Split mid-line: a chunk boundary can fall anywhere.
  const cut = Math.floor(text.length / 2)
  const parts = [text.slice(0, cut), text.slice(cut)].map((part) => new TextEncoder().encode(part))
  return new Response(new ReadableStream({
    start(controller) { parts.forEach((part) => controller.enqueue(part)); controller.close() },
  }), { status: 200 })
}

const done = { type: 'response.completed', response: { usage: { input_tokens: 12, output_tokens: 3, total_tokens: 15, input_tokens_details: { cached_tokens: 8 } } } }

describe('Em on a ChatGPT sign-in', () => {
  const chatgpt = { signedIn: true, accessToken: 'at-plan', models: ['gpt-9-big', 'gpt-9-mini'], email: 'p@example.com' }

  it('wins over an OpenRouter key and a local URL', () => {
    const keys = { chatgpt, openrouter: 'sk-or', baseUrl: 'http://127.0.0.1:11434/v1' }
    expect(emStatus({ chatgpt })).toBe('ready')
    expect(resolveLocalLlmTarget(keys, {})).toEqual({ kind: 'chatgpt', url: CHATGPT_RESPONSES_URL, apiKey: 'at-plan', model: 'gpt-9-big' })
    expect(resolveVisionLlmTarget(keys, {})).toMatchObject({ kind: 'chatgpt', model: 'gpt-9-big' })
    expect(resolveDecisionTarget(keys)).toMatchObject({ kind: 'chatgpt', model: 'gpt-9-mini' })
    // A plan with only full-size models has no fast decision model of its own.
    expect(resolveDecisionTarget({ chatgpt: { ...chatgpt, models: ['gpt-6.1-terra'] } })).toMatchObject({ kind: 'chatgpt', model: '' })
    // A saved OpenRouter key gives the plan Jev, the fast decision model.
    expect(resolveDecisionTarget({ ...keys, openrouterSaved: 'sk-or' })).toEqual({ kind: 'openrouter', apiKey: 'sk-or' })
    expect(resolveDecisionTarget({ openrouter: 'sk-or' }, {})).toEqual({ kind: 'openrouter', apiKey: 'sk-or' })
    // Signed out, or a token that could not be renewed: the other keys take over.
    expect(resolveLocalLlmTarget({ chatgpt: { signedIn: true, accessToken: '' }, openrouter: 'sk-or' }, {}).kind).toBe('openrouter')
    expect(emStatus({ chatgpt: { signedIn: false, accessToken: '' } })).toBe('needs-key')
  })

  it('picks a GPT model the plan covers', () => {
    expect(pickChatGptModel('openai/gpt-4o', ['gpt-9-big'])).toBe('gpt-4o')
    expect(pickChatGptModel('google/gemini-3.8-flash', ['gpt-9-big'])).toBe('gpt-9-big')
    expect(pickChatGptModel('', [DEFAULT_CHATGPT_MODEL, 'gpt-9-big'])).toBe(DEFAULT_CHATGPT_MODEL)
    expect(pickChatGptModel('', [])).toBe(DEFAULT_CHATGPT_MODEL)
    // No default on the account: its Terra model, the quick everyday tier.
    expect(pickChatGptModel('', ['gpt-9-sol', 'gpt-9-terra', 'gpt-9-luna'])).toBe('gpt-9-terra')
    expect(pickChatGptDecisionModel(['gpt-9-big', 'gpt-9-mini', 'gpt-9-nano'], 'gpt-9-big')).toBe('gpt-9-nano')
    expect(pickChatGptDecisionModel(['gpt-9-big'], 'gpt-9-big')).toBe('gpt-9-big')
  })

  it('picks the newest model of each tier, so a new release is used without a code change', () => {
    const models = ['gpt-6.1-terra', 'gpt-6.2-terra', 'gpt-6.2-terra-2026-11-20', 'gpt-6.10-terra-preview-image', 'gpt-6-nano', 'gpt-6.2-nano', 'gpt-6.2-mini', 'gpt-image-2', 'gpt-6.2-sol']
    expect(pickChatGptModel('', models)).toBe('gpt-6.2-terra')
    expect(pickChatGptDecisionModel(models, '')).toBe('gpt-6.2-nano')
    // 6.10 is newer than 6.9, not older.
    expect(pickChatGptModel('', ['gpt-6.9-terra', 'gpt-6.10-terra'])).toBe('gpt-6.10-terra')
    // The person's choice in Settings still wins.
    expect(pickChatGptModel('gpt-6.1-terra', models)).toBe('gpt-6.1-terra')
    // No Terra on the account: the newest chat model, never an image model.
    expect(pickChatGptModel('', ['gpt-image-2', 'gpt-5.4', 'gpt-6'])).toBe('gpt-6')
  })

  it('knows which GPT models take a thinking effort', () => {
    expect(takesReasoningEffort('gpt-6.2-sol')).toBe(true)
    expect(takesReasoningEffort('gpt-5.4-mini')).toBe(true)
    expect(takesReasoningEffort('o4-mini')).toBe(true)
    expect(takesReasoningEffort('gpt-4o')).toBe(false)
    expect(takesReasoningEffort('chatgpt-4o-latest')).toBe(false)
  })

  it('reports who is signed in without leaking tokens', () => {
    const status = publicKeyStatus({ chatgpt, openrouter: '', baseUrl: '' }, {})
    expect(status).toMatchObject({ muse: 'ready', provider: 'chatgpt', chatGpt: { signedIn: true, email: 'p@example.com' }, resolvedConversationModel: 'gpt-9-big' })
    expect(JSON.stringify(status)).not.toContain('at-plan')
    expect(publicKeyStatus({ openrouter: 'k' }, {})).toMatchObject({ provider: 'openrouter', chatGpt: { signedIn: false } })
  })

  it('turns the loop\'s messages into instructions and input items', () => {
    expect(toResponsesInput([
      { role: 'system', content: 'You are Em.' },
      { role: 'user', content: 'look' },
      { role: 'system', content: 'Board changed.' },
      { role: 'assistant', content: null, toolCalls: [{ id: 'c1', type: 'function', function: { name: 'glance', arguments: '{"a":1}' } }] },
      { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'seen' }, { type: 'image_url', imageUrl: { url: 'data:x' }, image_url: { url: 'data:x' }, glanceKey: 'k' }] },
      { role: 'assistant', content: 'Done.' },
    ])).toEqual({
      instructions: 'You are Em.',
      input: [
        { role: 'user', content: [{ type: 'input_text', text: 'look' }] },
        { role: 'developer', content: [{ type: 'input_text', text: 'Board changed.' }] },
        { type: 'function_call', call_id: 'c1', name: 'glance', arguments: '{"a":1}' },
        { type: 'function_call_output', call_id: 'c1', output: [{ type: 'input_text', text: 'seen' }, { type: 'input_image', image_url: 'data:x' }] },
        { role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] },
      ],
    })
    expect(toResponsesTools([{ type: 'function', function: { name: 'glance', description: 'Look', parameters: { type: 'object' } } }]))
      .toEqual([{ type: 'function', name: 'glance', description: 'Look', parameters: { type: 'object' }, strict: false }])
  })

  it('streams the answer, tool calls and token counts on the plan\'s rules', async () => {
    let sent = null
    const fetchImpl = async (url, init) => {
      sent = { url, headers: init.headers, body: JSON.parse(init.body) }
      return sse([
        { type: 'response.output_text.delta', delta: 'Hel' },
        { type: 'response.output_text.delta', delta: 'lo' },
        { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call_1', name: 'change_board', arguments: '{"title":"A"}' } },
        done,
      ])
    }
    const pieces = []
    const result = await streamChatGptResponse({
      accessToken: 'at-plan', model: 'gpt-9-big',
      messages: [{ role: 'system', content: 'You are Em.' }, { role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'change_board', parameters: {} } }],
      toolChoice: 'required', reasoningEffort: 'low',
      onContent: (piece) => pieces.push(piece), fetchImpl,
    })
    expect(pieces.join('')).toBe('Hello')
    expect(result).toEqual({
      content: 'Hello',
      toolCalls: [{ id: 'call_1', name: 'change_board', arguments: { title: 'A' } }],
      usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15, prompt_tokens_details: { cached_tokens: 8 } },
    })
    expect(sent.url).toBe(CHATGPT_RESPONSES_URL)
    expect(sent.headers.authorization).toBe('Bearer at-plan')
    expect(sent.body).toMatchObject({ model: 'gpt-9-big', instructions: 'You are Em.', store: false, stream: true, tool_choice: 'required', reasoning: { effort: 'low' } })
    for (const refused of ['temperature', 'top_p', 'max_output_tokens', 'metadata', 'user', 'previous_response_id']) {
      expect(sent.body).not.toHaveProperty(refused)
    }
  })

  it('says so in plain words when the plan limit ends the answer midway', async () => {
    const fetchImpl = async () => sse([
      { type: 'response.output_text.delta', delta: 'Hel' },
      { type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } } },
    ])
    await expect(streamChatGptResponse({ accessToken: 'at', model: 'm', messages: [], fetchImpl }))
      .rejects.toMatchObject({ code: 'subscription_sharing_usage_limit_exceeded', message: expect.stringMatching(/reached its usage limit/) })
  })

  it('tries again quietly when OpenAI is busy for a moment', async () => {
    let tries = 0
    const fetchImpl = async () => {
      tries += 1
      if (tries === 1) return new Response(JSON.stringify({ error: { message: 'The ChatGPT user is temporarily unavailable. Please try again later.' } }), { status: 503 })
      if (tries === 2) return sse([{ type: 'response.failed', response: { error: { message: 'The ChatGPT user is temporarily unavailable. Please try again later.' } } }])
      return sse([{ type: 'response.output_text.delta', delta: 'Here.' }, done])
    }
    const result = await runPlanResponse({ accessToken: 'at', body: { model: 'm', input: [] }, fetchImpl, retryWaitsMs: [1, 1] })
    expect(result.content).toBe('Here.')
    expect(tries).toBe(3)
  })

  it('gives up in plain words when OpenAI stays busy, and never retries a limit or a half-shown answer', async () => {
    let tries = 0
    const busy = async () => { tries += 1; return new Response(JSON.stringify({ error: { message: 'The ChatGPT user is temporarily unavailable. Please try again later.' } }), { status: 503 }) }
    await expect(runPlanResponse({ accessToken: 'at', body: { model: 'm', input: [] }, fetchImpl: busy, retryWaitsMs: [1, 1] }))
      .rejects.toThrow('OpenAI could not take the request on your ChatGPT plan just now. Send it again in a moment.')
    expect(tries).toBe(3)

    tries = 0
    const limit = async () => { tries += 1; return new Response(JSON.stringify({ error: { code: 'subscription_sharing_usage_limit_exceeded' } }), { status: 429 }) }
    await expect(runPlanResponse({ accessToken: 'at', body: { model: 'm', input: [] }, fetchImpl: limit, retryWaitsMs: [1, 1] })).rejects.toThrow(/usage limit/)
    expect(tries).toBe(1)

    tries = 0
    const midway = async () => { tries += 1; return sse([{ type: 'response.output_text.delta', delta: 'Half' }, { type: 'response.failed', response: { error: { message: 'temporarily unavailable' } } }]) }
    await expect(runPlanResponse({ accessToken: 'at', body: { model: 'm', input: [] }, fetchImpl: midway, onContent: () => {}, retryWaitsMs: [1, 1] })).rejects.toThrow()
    expect(tries).toBe(1)
  })

  it('does not count a stream that never completed', async () => {
    const fetchImpl = async () => sse([{ type: 'response.output_text.delta', delta: 'Hel' }])
    await expect(streamChatGptResponse({ accessToken: 'at', model: 'm', messages: [], fetchImpl })).rejects.toThrow(/cut short/)
  })

  it('names an account that cannot share its plan', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ error: { code: 'subscription_sharing_user_not_eligible', message: 'no' } }), { status: 403 })
    await expect(streamChatGptResponse({ accessToken: 'at', model: 'm', messages: [], fetchImpl }))
      .rejects.toMatchObject({ status: 403, message: expect.stringMatching(/cannot share its plan/) })
  })

  it('answers a chat completions helper in the shape it expects', async () => {
    const target = { kind: 'chatgpt', url: CHATGPT_RESPONSES_URL, apiKey: 'at-plan', model: 'gpt-9-big' }
    let sent = null
    const send = chatFetchForTarget(target, async (url, init) => {
      sent = { url, body: JSON.parse(init.body) }
      return sse([{ type: 'response.output_text.delta', delta: '{"ok":true}' }, done])
    })
    const res = await send(target.url, {
      method: 'POST',
      body: JSON.stringify({ model: 'gpt-9-big', temperature: 0.2, max_tokens: 250, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: 'Reply in JSON.' }, { role: 'user', content: 'go' }] }),
    })
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe('{"ok":true}')
    expect(sent.body).toMatchObject({ instructions: 'Reply in JSON.', text: { format: { type: 'json_object' } }, store: false, stream: true })
    expect(sent.body).not.toHaveProperty('temperature')
    expect(sent.body).not.toHaveProperty('max_tokens')

    const failing = chatFetchForTarget(target, async () => new Response(JSON.stringify({ error: { code: 'x', message: 'bad setting' } }), { status: 400 }))
    expect((await failing(target.url, { body: '{}' })).status).toBe(400)
    // Any other target keeps the plain transport.
    const plain = async () => new Response('{}')
    expect(chatFetchForTarget({ kind: 'openrouter' }, plain)).toBe(plain)
  })
})

describe('a model call that is long but not stuck', () => {
  it('stops only when the stream goes quiet, or at the far ceiling', () => {
    vi.useFakeTimers()
    try {
      const timer = quietTimeout(1000, 10_000)
      // Something arrives every 900 ms: well past the old fixed limit, still running.
      for (let i = 0; i < 8; i += 1) { vi.advanceTimersByTime(900); timer.heard() }
      expect(timer.signal.aborted).toBe(false)
      vi.advanceTimersByTime(1001)
      expect(timer.signal.aborted).toBe(true)
      expect(timer.signal.reason.name).toBe('TimeoutError')
      expect(timer.signal.reason.message).toMatch(/timed out \(nothing for 1 s\)/)
      timer.done()
      const endless = quietTimeout(1000, 3000)
      for (let i = 0; i < 4; i += 1) { vi.advanceTimersByTime(800); endless.heard() }
      expect(endless.signal.reason.message).toMatch(/over 3 s in all/)
      endless.done()
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets a stream that keeps sending finish, and hands the whole answer back', async () => {
    const fetchImpl = async () => sse([{ type: 'response.output_text.delta', delta: 'all ' }, { type: 'response.output_text.delta', delta: 'of it' }, done])
    const result = await streamChatGptResponse({ accessToken: 't', model: 'gpt-6.2-sol', messages: [{ role: 'user', content: 'hi' }], reasoningEffort: 'high', fetchImpl })
    expect(result.content).toBe('all of it')
  })
})
