import { afterEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { APP_CONTEXT_PREFIX, createPromptCache } from '../src/runtime/promptCache.js'
import { appendMemory } from '../src/vault/memory.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const realFetch = globalThis.fetch
const MODEL = 'google/gemini-3.8-flash'

function sseChunk(delta, finishReason = null) {
  return `data: ${JSON.stringify({
    id: 'gen-test', object: 'chat.completion.chunk', created: 1, model: MODEL,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`
}

/** Fake OpenRouter: records Em's main chat bodies and warm-ups, streams a one-line reply. */
function stubOpenRouter() {
  const main = []
  const warm = []
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const target = String(url instanceof Request ? url.url : url)
    if (!target.startsWith('https://openrouter.ai/')) return realFetch(url, init)
    const raw = url instanceof Request ? await url.text() : String(init.body || '{}')
    const body = JSON.parse(raw || '{}')
    const hasTools = Array.isArray(body.tools) && body.tools.length > 0
    if (hasTools && body.stream) {
      main.push(body)
      const stream = sseChunk({ role: 'assistant', content: 'Hi.' }) + sseChunk({}, 'stop') + 'data: [DONE]\n\n'
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    if (hasTools && body.max_tokens === 1) warm.push(body)
    return new Response(JSON.stringify({
      id: 'gen-test', object: 'chat.completion', created: 1, model: MODEL, system_fingerprint: 'test',
      choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
  return { main, warm }
}

async function sendTurn(port, body) {
  const res = await realFetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  await res.text()
}

const note = (id, x) => ({ id, type: 'note', x, y: 200, w: 200, h: 120, props: { text: id } })

describe('Em prompt caching on OpenRouter', () => {
  const clean = []
  afterEach(async () => {
    vi.unstubAllGlobals()
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  it('warms the cache after a cold turn, then marks a stable prefix that board, memory and time never touch', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    t.env.A6_JEV_PREFLIGHT = '0'
    t.env.A6_NOD = '0'
    await initVault(t.vault, t.ctx)
    // The explicit cache breakpoint is a Google and Anthropic rule, so this test names its model.
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real', preferredModel: MODEL }, t.ctx)
    await appendMemory(t.vault, 'facts', { id: 'f-kiln', text: 'Kiln firing is on Tuesday' })
    const calls = stubOpenRouter()
    const promptCache = createPromptCache()
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0, promptCache })
    clean.push(() => started.close())

    await sendTurn(started.port, { userMessage: 'hi', surfaceId: 'board-a', canvasContext: { shapes: [note('note-glaze', 100)] } })
    await vi.waitFor(() => expect(calls.warm).toHaveLength(1))
    await vi.waitFor(() => expect(promptCache.warmCount()).toBe(1))
    await sendTurn(started.port, { userMessage: 'hi again', surfaceId: 'board-b', canvasContext: { shapes: [note('note-spring', 900)] } })

    expect(calls.main).toHaveLength(2)
    const [cold, warmTurn] = calls.main

    // Cold turn: plain system text, no breakpoint, so it is no slower than before.
    expect(cold.messages[0]).toEqual({ role: 'system', content: expect.any(String) })
    expect(JSON.stringify(cold)).not.toContain('cache_control')

    // The warm-up writes exactly what later turns read: tools + the stable system message.
    const [warmUp] = calls.warm
    expect(JSON.stringify(warmUp.tools)).toBe(JSON.stringify(cold.tools))
    expect(warmUp.messages[0]).toEqual({ role: 'system', content: [{ type: 'text', text: cold.messages[0].content, cache_control: { type: 'ephemeral' } }] })

    // Warm turn on another board: same cached prefix, one breakpoint, nothing else in a system role.
    expect(warmTurn.messages[0]).toEqual(warmUp.messages[0])
    expect(JSON.stringify(warmTurn.tools)).toBe(JSON.stringify(cold.tools))
    expect(JSON.stringify(warmTurn.messages).match(/cache_control/g)).toHaveLength(1)
    expect(warmTurn.messages.slice(1).every((message) => message.role !== 'system')).toBe(true)

    const stableText = cold.messages[0].content
    expect(stableText).toMatch(/You are Em/)
    expect(stableText).toContain('## How you change the board')
    for (const moving of ['note-glaze', 'Kiln firing', '## Current scene', 'Local time']) {
      expect(stableText).not.toContain(moving)
    }

    // The live half still reaches Em, labelled as app context, right after the stable message.
    const live = cold.messages[1]
    expect(live.role).toBe('user')
    expect(live.content.startsWith(APP_CONTEXT_PREFIX)).toBe(true)
    expect(live.content).toContain('note-glaze')
    expect(live.content).toContain('Kiln firing is on Tuesday')
    expect(warmTurn.messages[1].content).toContain('note-spring')
  }, 30_000)
})
