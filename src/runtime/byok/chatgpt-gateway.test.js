import { afterEach, describe, expect, it, vi } from 'vitest'
import { helperKeyFor, isHelperStandInKey, planModelFor } from './chatgpt-gateway.js'
import { webSearchDetailed } from '../../../server/agent-v2/capabilities/research.js'
import { composeNodLine } from '../../../server/agent-v2/nodLine.js'

const planStream = (events) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), { status: 200 })
const signIn = { accessToken: 'at-plan', models: ['gpt-5.6-terra', 'gpt-9-mini'], mainModel: 'gpt-5.6-terra', smallModel: 'gpt-9-mini' }

/** Everything that leaves the machine lands here. Stubbed before the stand-in key is made. */
function outside(answer) {
  const calls = []
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const call = { url: String(url), auth: new Headers(init.headers || {}).get('authorization'), body: init.body ? JSON.parse(init.body) : null }
    calls.push(call)
    return answer(call)
  })
  return calls
}

describe('Em\'s helper jobs on a ChatGPT sign-in', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('maps a job\'s OpenRouter model to a model on the plan', () => {
    expect(planModelFor('google/gemini-3.8-flash', signIn)).toBe('gpt-5.6-terra')
    expect(planModelFor('google/gemini-2.5-flash-lite', signIn)).toBe('gpt-9-mini')
    expect(planModelFor('openai/gpt-oss-20b', signIn)).toBe('gpt-9-mini')
    expect(planModelFor('openai/gpt-5.6-terra', signIn)).toBe('gpt-5.6-terra')
    // A GPT the plan does not list falls back by size.
    expect(planModelFor('openai/gpt-4o-mini', signIn)).toBe('gpt-9-mini')
  })

  it('answers a chat completions job on the plan and never calls OpenRouter', async () => {
    const calls = outside(() => planStream([
      { type: 'response.output_text.delta', delta: 'On it — reading the board.' },
      { type: 'response.completed', response: { usage: { input_tokens: 9, output_tokens: 5, total_tokens: 14 } } },
    ]))
    const key = helperKeyFor('vault-a', async () => signIn)
    expect(isHelperStandInKey(key)).toBe(true)

    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: 'google/gemini-2.5-flash-lite', temperature: 0.4, max_tokens: 120, messages: [{ role: 'system', content: 'One line.' }, { role: 'user', content: 'tidy this' }] }),
    })
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data).toMatchObject({ object: 'chat.completion', model: 'gpt-9-mini', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'On it — reading the board.' } }], usage: { prompt_tokens: 9 } })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ url: 'https://api.openai.com/v1/responses', auth: 'Bearer at-plan', body: { model: 'gpt-9-mini', instructions: 'One line.', store: false, stream: true } })
    expect(calls[0].body).not.toHaveProperty('temperature')
    expect(JSON.stringify(calls)).not.toContain(key)
  })

  it('runs the real nod line job through the plan', async () => {
    const calls = outside(() => planStream([{ type: 'response.output_text.delta', delta: 'Got it, looking at your notes.' }, { type: 'response.completed', response: {} }]))
    const key = helperKeyFor('vault-a', async () => signIn)
    const line = await composeNodLine({ text: 'Can you group my notes by theme?', apiKey: key })
    expect(line).toBe('Got it, looking at your notes.')
    expect(calls.map((call) => call.url)).toEqual(['https://api.openai.com/v1/responses'])
  })

  it('runs the real web search job with OpenAI\'s search tool and keeps the sources', async () => {
    const calls = outside(() => planStream([
      { type: 'response.output_text.delta', delta: 'Kilns fire at 1000C.' },
      {
        type: 'response.completed',
        response: {
          output: [
            { type: 'web_search_call', status: 'completed' },
            { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Kilns fire at 1000C.', annotations: [{ type: 'url_citation', url: 'https://example.org/kilns', title: 'Kilns', start_index: 0, end_index: 20 }] }] },
          ],
        },
      },
    ]))
    const key = helperKeyFor('vault-a', async () => signIn)
    const found = await webSearchDetailed('how hot do kilns fire', key)
    expect(found.text).toBe('Kilns fire at 1000C.')
    expect(found.sources.map((source) => source.url)).toEqual(['https://example.org/kilns'])
    expect(calls).toHaveLength(1)
    expect(calls[0].body.tools).toEqual([{ type: 'web_search' }])
    // The plan route takes a list of messages, not the plain string the job sends.
    expect(calls[0].body.input).toEqual([{ role: 'user', content: [{ type: 'input_text', text: 'how hot do kilns fire' }] }])
    expect(calls[0].body).not.toHaveProperty('plugins')
    expect(calls[0].body).not.toHaveProperty('max_output_tokens')
    expect(calls[0].body.model).toMatch(/^gpt-/)
  })

  it('says plainly that a plan cannot make images, and what to do', async () => {
    const calls = outside(() => new Response('{}'))
    const key = helperKeyFor('vault-a', async () => signIn)
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', headers: { authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: 'google/gemini-3-pro-image', modalities: ['image', 'text'], messages: [] }),
    })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toMatch(/Making images is not available on a ChatGPT plan.*OpenRouter key/)
    expect(calls).toEqual([])
  })

  it('makes images with a saved OpenRouter key, since a plan cannot', async () => {
    const calls = outside(() => new Response('{"choices":[]}'))
    const key = helperKeyFor('vault-c', async () => ({ ...signIn, openRouterKey: 'sk-or-real' }))
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', headers: { Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: 'google/gemini-3-pro-image', modalities: ['image', 'text'], messages: [] }),
    })
    expect(res.status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ url: 'https://openrouter.ai/api/v1/chat/completions', auth: 'Bearer sk-or-real', body: { model: 'google/gemini-3-pro-image' } })
  })

  it('searches with a saved OpenRouter key when the plan does not allow web search', async () => {
    const calls = outside((call) => (call.url.startsWith('https://api.openai.com')
      ? new Response(JSON.stringify({ error: { code: 'subscription_sharing_unsupported_capability', message: 'web_search is not supported', param: 'tools' } }), { status: 400 })
      : new Response(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'From OpenRouter.', annotations: [] }] }] }), { status: 200 })))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const key = helperKeyFor('vault-d', async () => ({ ...signIn, openRouterKey: 'sk-or-real' }))
    const found = await webSearchDetailed('how hot do kilns fire', key)
    expect(found.text).toBe('From OpenRouter.')
    expect(calls.map((call) => call.url)).toEqual(['https://api.openai.com/v1/responses', 'https://openrouter.ai/api/v1/responses'])
    expect(calls[1]).toMatchObject({ auth: 'Bearer sk-or-real', body: { input: 'how hot do kilns fire' } })
    expect(calls[1].body.plugins[0].id).toBe('web')
    // The runtime log says why, without the question.
    expect(warn.mock.calls[0][0]).toMatch(/\[chatgpt-plan\] \/api\/v1\/responses .*sent to OpenRouter instead: 400 subscription_sharing_unsupported_capability/)
    expect(warn.mock.calls[0][0]).not.toContain('kilns')
    warn.mockRestore()
  })

  it('passes the plan\'s limit on in plain words', async () => {
    outside(() => new Response(JSON.stringify({ error: { code: 'subscription_sharing_usage_limit_exceeded' } }), { status: 429 }))
    const key = helperKeyFor('vault-a', async () => signIn)
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ model: 'x', messages: [] }) })
    expect(res.status).toBe(429)
    expect((await res.json()).error.message).toMatch(/reached its usage limit/)
  })

  it('asks for a new sign-in when the sign-in has ended', async () => {
    const calls = outside(() => new Response('{}'))
    const key = helperKeyFor('vault-b', async () => ({ accessToken: '' }))
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{}' })
    expect(res.status).toBe(401)
    expect(calls).toEqual([])
  })

  it('leaves a real OpenRouter key, and every other request, alone', async () => {
    const calls = outside(() => new Response('{"ok":true}'))
    helperKeyFor('vault-a', async () => signIn)
    await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer sk-or-real' }, body: '{"model":"m"}' })
    await fetch('https://example.org/page')
    expect(calls.map((call) => call.url)).toEqual(['https://openrouter.ai/api/v1/chat/completions', 'https://example.org/page'])
    expect(calls[0].auth).toBe('Bearer sk-or-real')
  })
})
