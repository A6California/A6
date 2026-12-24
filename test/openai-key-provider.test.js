import { writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appDataPaths } from '../src/lib/paths.js'
import { loadModelKeys, publicKeyStatus, saveModelKeys } from '../src/runtime/keys.js'
import { resolveDecisionTarget, resolveLocalLlmTarget } from '../src/runtime/openaiCompatible.js'
import { createChatGptDecider } from '../src/runtime/byok/chatgpt-decisions.js'
import { imageSizeFor, looksLikeOpenAiKey } from '../src/runtime/byok/openai-key.js'
import { composeNodLine } from '../server/agent-v2/nodLine.js'
import { webSearchDetailed } from '../server/agent-v2/capabilities/research.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const KEY = 'sk-proj-test-not-real'
const stream = (events) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), { status: 200 })
const json = (payload, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
const PNG = Buffer.from('not really a png').toString('base64')

/** Every request that leaves the machine lands here, with which host and which key it carried. */
function outside() {
  const calls = []
  vi.stubGlobal('fetch', async (url, init = {}) => {
    const call = { url: String(url), auth: new Headers(init.headers || {}).get('authorization'), body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body }
    calls.push(call)
    if (call.url.endsWith('/v1/decisions')) {
      return json({ answers: [{ name: 'effort', choice: 'fast', confidence: 0.9 }, { name: 'board', choice: 'change', confidence: 0.8 }] })
    }
    if (call.url.includes('/v1/images/')) return json({ data: [{ b64_json: PNG }], output_format: 'png' })
    if (call.url.endsWith('/v1/responses')) {
      return stream([
        { type: 'response.output_text.delta', delta: 'On it.' },
        { type: 'response.completed', response: { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'On it.', annotations: [] }] }] } },
      ])
    }
    return json({ error: { message: `unexpected ${call.url}` } }, 404)
  })
  return calls
}

/** A vault whose Settings hold an OpenAI key, an OpenRouter key too, and "Em runs on: OpenAI key". */
async function vaultOnOpenAiKey(t) {
  const secrets = appDataPaths(t.vault, t.env, t.ctx.platform).secrets
  await mkdir(dirname(secrets), { recursive: true })
  await writeFile(secrets, [
    `openai_api_key = "${KEY}"`,
    'openai_models = "gpt-6.1-terra,gpt-6-nano"',
    'openrouter_api_key = "sk-or-should-never-be-used"',
    'provider = "openai"',
  ].join('\n'))
}

describe('Em on an OpenAI API key, with no OpenRouter', () => {
  const clean = []
  afterEach(async () => {
    vi.unstubAllGlobals()
    while (clean.length) await clean.pop()()
  })

  async function setup() {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await vaultOnOpenAiKey(t)
    // OpenAI cannot be reached for a fresh model list: the list saved with the key is used.
    t.ctx.openAiFetch = async () => json({ error: { message: 'offline' } }, 503)
    return { t, keys: await loadModelKeys(t.vault, t.ctx) }
  }

  it('picks the OpenAI key and hides the OpenRouter key from everything', async () => {
    const { keys } = await setup()
    expect(keys.provider).toBe('openai')
    expect(keys.openrouter).toBe('')
    expect(keys.openrouterSaved).toBe('')
    expect(keys.helper).toMatch(/^a6-chatgpt-plan\./)
    expect(resolveLocalLlmTarget(keys)).toMatchObject({ kind: 'chatgpt', url: 'https://api.openai.com/v1/responses', apiKey: KEY, model: 'gpt-6.1-terra' })
    const status = publicKeyStatus(keys)
    expect(status).toMatchObject({ muse: 'ready', provider: 'openai', hasOpenAi: true, openAiModels: ['gpt-6.1-terra', 'gpt-6-nano'] })
    expect(JSON.stringify(status)).not.toContain(KEY)
  })

  it('runs the turn decision (Jev\'s job) on OpenAI\'s Decisions API with the key', async () => {
    const { keys } = await setup()
    const calls = outside()
    const target = resolveDecisionTarget(keys)
    expect(target).toMatchObject({ kind: 'chatgpt', apiKey: KEY, model: 'gpt-6-nano' })
    const decided = await createChatGptDecider(target)({ text: 'add three stickies about kilns', selectionCount: 0, selectionTypes: [] })
    expect(decided.via).toBe('decisions')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ url: 'https://api.openai.com/v1/decisions', auth: `Bearer ${KEY}` })
  })

  it('runs the nod line, web search and image jobs on OpenAI, never OpenRouter', async () => {
    // Stubbed first: the key's helper road wraps whatever fetch is in place when it is made.
    const calls = outside()
    const { keys } = await setup()

    expect(await composeNodLine({ text: 'group my notes by theme', apiKey: keys.helper })).toBe('On it.')
    expect((await webSearchDetailed('how hot do kilns fire', keys.helper)).text).toBe('On it.')

    // An image job as imageGen.js writes it (chat route, Gemini/GPT image model on OpenRouter).
    const made = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', headers: { Authorization: `Bearer ${keys.helper}` },
      body: JSON.stringify({ model: 'openai/gpt-5.4-image-2', modalities: ['image', 'text'], image_config: { aspect_ratio: '16:9' }, messages: [{ role: 'user', content: 'a kiln at dusk' }] }),
    })
    expect(made.status).toBe(200)
    expect((await made.json()).choices[0].message.images[0].image_url.url).toBe(`data:image/png;base64,${PNG}`)

    // A compose job with a reference picture (images route) goes to OpenAI's edits endpoint as a file.
    const composed = await fetch('https://openrouter.ai/api/v1/images', {
      method: 'POST', headers: { Authorization: `Bearer ${keys.helper}` },
      body: JSON.stringify({ model: 'openai/gpt-5.4-image-2', prompt: 'same kiln, at night', aspect_ratio: '1:1', input_references: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` } }] }),
    })
    expect((await composed.json()).data[0].b64_json).toBe(PNG)

    expect(calls.map((call) => call.url)).toEqual([
      'https://api.openai.com/v1/responses',
      'https://api.openai.com/v1/responses',
      'https://api.openai.com/v1/images/generations',
      'https://api.openai.com/v1/images/edits',
    ])
    expect(calls.every((call) => call.auth === `Bearer ${KEY}`)).toBe(true)
    expect(calls[2].body).toMatchObject({ model: 'gpt-image-2', prompt: 'a kiln at dusk', size: '1536x1024' })
    expect(calls[3].body.getAll('image[]')).toHaveLength(1)
  })

  it('saves the key with its model list, and tells an OpenAI key from an OpenRouter one', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    const openAiFetch = async () => json({ data: [{ id: 'gpt-6.1-terra' }, { id: 'gpt-image-2' }, { id: 'whisper-2' }] })
    // Its own key: the model list this run of A6 already asked for is kept per key.
    const keys = await saveModelKeys(t.vault, { openai: 'sk-proj-save-test', provider: 'openai' }, { ...t.ctx, openAiFetch })
    expect(keys.provider).toBe('openai')
    expect(keys.chatgpt.models).toEqual(['gpt-6.1-terra', 'gpt-image-2'])
    expect(looksLikeOpenAiKey(KEY)).toBe(true)
    expect(looksLikeOpenAiKey('sk-or-v1-abc')).toBe(false)
    expect(imageSizeFor('1:1')).toBe('1024x1024')
    expect(imageSizeFor('9:16')).toBe('1024x1536')
  })

  it('keeps a signed-in ChatGPT account visible in status while running on an OpenAI key', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await vaultOnOpenAiKey(t)
    t.ctx.openAiFetch = async () => json({ error: { message: 'offline' } }, 503)
    const chatGptFile = join(dirname(appDataPaths(t.vault, t.env, t.ctx.platform).secrets), 'chatgpt.json')
    await mkdir(dirname(chatGptFile), { recursive: true })
    await writeFile(chatGptFile, JSON.stringify({
      accessToken: 'plan-token',
      refreshToken: 'plan-refresh',
      expiresAt: Date.now() + 3_600_000,
      account: { email: 'espen@example.com' },
      models: ['gpt-6.1-terra'],
    }))
    const keys = await loadModelKeys(t.vault, t.ctx)
    const status = publicKeyStatus(keys)
    expect(status.provider).toBe('openai')
    expect(status.providers).toMatchObject({ chatgpt: true, openai: true })
    expect(status.chatGpt).toMatchObject({ signedIn: true, email: 'espen@example.com' })
    expect(status.openAiModels).toEqual(['gpt-6.1-terra', 'gpt-6-nano'])
    expect(resolveLocalLlmTarget(keys)).toMatchObject({ apiKey: KEY })
  })
})
