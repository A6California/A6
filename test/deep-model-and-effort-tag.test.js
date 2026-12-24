import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appDataPaths } from '../src/lib/paths.js'
import { applyEffortOverride, parseEffortTag } from '../src/runtime/effort-tag.js'
import { loadModelKeys, publicKeyStatus, saveModelKeys } from '../src/runtime/keys.js'
import { resolveDeepModel, resolveModelForReasoning } from '../src/runtime/openaiCompatible.js'
import { createLocalLlm } from '../src/runtime/em-turn-llm.js'
import { probeModelKeys } from '../src/runtime/byok/model-probe.js'
import { formatTurnModelMeta } from '../src/services/museTraceSteps.js'
import { createTurnEventHandler } from '../src/services/emTurnEvents.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const KEY = 'sk-proj-deep-test'
const json = (payload, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
const sse = (events) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), { status: 200 })

describe('one-turn effort tags (#high / #deep / #fast)', () => {
  it('parses #high, #deep and #fast anywhere in the message and strips them cleanly', () => {
    expect(parseEffortTag('#high rethink this layout')).toEqual({
      tag: '#high', override: 'high', reasoningMode: 'deep_research', cleanedText: 'rethink this layout',
    })
    expect(parseEffortTag('compare these three options #high.')).toEqual({
      tag: '#high', override: 'high', reasoningMode: 'deep_research', cleanedText: 'compare these three options .',
    })
    expect(parseEffortTag('check my pricing #DEEP please')).toEqual({
      tag: '#deep', override: 'high', reasoningMode: 'deep_research', cleanedText: 'check my pricing please',
    })
    expect(parseEffortTag('compare these papers #fast')).toEqual({
      tag: '#fast', override: 'low', reasoningMode: 'fast', cleanedText: 'compare these papers',
    })
  })

  it('ignores tags inside code blocks, inline code, URLs and words, and never empties tag-only text', () => {
    expect(parseEffortTag('see https://example.com/docs#high for details')).toMatchObject({ override: null, cleanedText: 'see https://example.com/docs#high for details' })
    expect(parseEffortTag('color `#high` in code')).toMatchObject({ override: null })
    expect(parseEffortTag('```\n#high inside fence\n```')).toMatchObject({ override: null })
    expect(parseEffortTag('foo#high and #high2')).toMatchObject({ override: null })
    expect(parseEffortTag('#high')).toEqual({ tag: '#high', override: 'high', reasoningMode: 'deep_research', cleanedText: '#high' })
  })

  it('applies one-turn overrides cleanly and defaults back to loop mode when absent', () => {
    expect(applyEffortOverride('fast', 'high')).toBe('deep_research')
    expect(applyEffortOverride('deep_research', 'low')).toBe('fast')
    expect(applyEffortOverride('deliberate', null)).toBe('deliberate')
    expect(applyEffortOverride(undefined, null)).toBe('fast')
  })
})

describe('Deep / high-effort model setting and routing', () => {
  const clean = []
  afterEach(async () => {
    vi.unstubAllGlobals()
    while (clean.length) await clean.pop()()
  })

  it('defaults to the everyday conversation model when deepModel is blank, and uses deepModel for deep_research', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    const openAiFetch = async () => json({ data: [{ id: 'gpt-6.1-terra' }, { id: 'gpt-6.2-sol' }] })
    const saved = await saveModelKeys(t.vault, { openai: KEY, provider: 'openai' }, { ...t.ctx, openAiFetch })
    expect(resolveDeepModel(saved, t.env)).toBe('gpt-6.1-terra')
    expect(publicKeyStatus(saved, t.env)).toMatchObject({
      deepModel: '',
      resolvedConversationModel: 'gpt-6.1-terra',
      resolvedDeepModel: 'gpt-6.1-terra',
    })

    const withDeep = await saveModelKeys(t.vault, { deepModel: 'gpt-6.2-sol' }, { ...t.ctx, openAiFetch })
    expect(resolveDeepModel(withDeep, t.env)).toBe('gpt-6.2-sol')
    expect(resolveModelForReasoning(withDeep, t.env, 'fast')).toBe('gpt-6.1-terra')
    expect(resolveModelForReasoning(withDeep, t.env, 'deliberate')).toBe('gpt-6.1-terra')
    expect(resolveModelForReasoning(withDeep, t.env, 'deep_research')).toBe('gpt-6.2-sol')
    expect(publicKeyStatus(withDeep, t.env)).toMatchObject({
      deepModel: 'gpt-6.2-sol',
      resolvedConversationModel: 'gpt-6.1-terra',
      resolvedDeepModel: 'gpt-6.2-sol',
    })
  })

  it('routes both #high and automatic deep_research to the Deep model at high effort, then returns to Auto', async () => {
    const sent = []
    vi.stubGlobal('fetch', async (url, init = {}) => {
      sent.push({ url: String(url), body: JSON.parse(init.body) })
      return sse([
        { type: 'response.output_text.delta', delta: 'Done.' },
        { type: 'response.completed', response: { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.', annotations: [] }] }] } },
      ])
    })
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    const secrets = appDataPaths(t.vault, t.env, t.ctx.platform).secrets
    await mkdir(dirname(secrets), { recursive: true })
    await writeFile(secrets, [
      `openai_api_key = "${KEY}"`,
      'openai_models = "gpt-6.1-terra,gpt-6.2-sol"',
      'deep_model = "gpt-6.2-sol"',
      'provider = "openai"',
    ].join('\n'))
    const keys = await loadModelKeys(t.vault, { ...t.ctx, openAiFetch: async () => json({ error: { message: 'offline' } }, 503) })
    const noopSse = { write() {} }
    const observed = []

    // 1. Explicit #high turn -> gpt-6.2-sol + high effort
    const highLlm = await createLocalLlm(keys, noopSse, t.env, undefined, { effortOverride: 'high', onRoundTarget: (i) => observed.push(i) })
    await highLlm({ messages: [{ role: 'user', content: 'rethink layout' }], reasoningMode: 'fast' })

    // 2. Next turn without #high -> back to Auto (gpt-6.1-terra + low effort)
    const autoLlm = await createLocalLlm(keys, noopSse, t.env, undefined, { onRoundTarget: (i) => observed.push(i) })
    await autoLlm({ messages: [{ role: 'user', content: 'rename sticky' }], reasoningMode: 'fast' })

    // 3. Automatic deep_research turn (no tag) -> also uses gpt-6.2-sol + high effort
    await autoLlm({ messages: [{ role: 'user', content: 'compare papers' }], reasoningMode: 'deep_research' })

    // 4. Explicit #fast override on a deep_research turn -> stays on everyday model + low effort
    const fastLlm = await createLocalLlm(keys, noopSse, t.env, undefined, { effortOverride: 'low', onRoundTarget: (i) => observed.push(i) })
    await fastLlm({ messages: [{ role: 'user', content: 'compare papers' }], reasoningMode: 'deep_research' })

    expect(sent.map((call) => ({ model: call.body.model, effort: call.body.reasoning?.effort }))).toEqual([
      { model: 'gpt-6.2-sol', effort: 'high' },
      { model: 'gpt-6.1-terra', effort: 'low' },
      { model: 'gpt-6.2-sol', effort: 'high' },
      { model: 'gpt-6.1-terra', effort: 'low' },
    ])
    expect(observed).toEqual([
      { model: 'gpt-6.2-sol', effort: 'high', reasoningMode: 'deep_research' },
      { model: 'gpt-6.1-terra', effort: 'low', reasoningMode: 'fast' },
      { model: 'gpt-6.2-sol', effort: 'high', reasoningMode: 'deep_research' },
      { model: 'gpt-6.1-terra', effort: 'low', reasoningMode: 'fast' },
    ])
  })
})

describe('Settings model probe (POST /api/muse/test)', () => {
  it('probes conversation + deep model when distinct, and surfaces failures without leaking keys', async () => {
    const calls = []
    const fetchImpl = async (url, init = {}) => {
      const body = JSON.parse(init.body)
      calls.push({ url: String(url), model: body.model, effort: body.reasoning?.effort })
      if (body.model === 'gpt-6.2-sol') {
        return json({ error: { message: 'Model gpt-6.2-sol not enabled on this key' } }, 404)
      }
      return sse([
        { type: 'response.output_text.delta', delta: 'OK' },
        { type: 'response.completed', response: { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK', annotations: [] }] }] } },
      ])
    }
    const keys = {
      provider: 'openai',
      chatgpt: { accessToken: KEY, via: 'api-key', models: ['gpt-6.1-terra', 'gpt-6.2-sol'] },
      preferredModel: '',
      deepModel: 'gpt-6.2-sol',
      openrouter: '',
      baseUrl: '',
    }
    const result = await probeModelKeys(keys, { fetchImpl })
    expect(result.ok).toBe(false)
    expect(result.provider).toBe('openai')
    expect(result.checks).toHaveLength(2)
    expect(result.checks[0]).toMatchObject({ role: 'conversation', model: 'gpt-6.1-terra', effort: 'low', ok: true })
    expect(result.checks[1]).toMatchObject({ role: 'deep', model: 'gpt-6.2-sol', effort: 'high', ok: false })
    expect(result.checks[1].error).toContain('not enabled')
    expect(JSON.stringify(result)).not.toContain(KEY)
    expect(calls).toEqual([
      { url: 'https://api.openai.com/v1/responses', model: 'gpt-6.1-terra', effort: 'low' },
      { url: 'https://api.openai.com/v1/responses', model: 'gpt-6.2-sol', effort: 'high' },
    ])
  })

  it('probes only once when deep model matches the conversation model, and fails cleanly with no key', async () => {
    let count = 0
    const fetchImpl = async () => {
      count += 1
      return json({ choices: [{ message: { content: 'OK' } }] })
    }
    const ok = await probeModelKeys({ provider: 'openrouter', openrouter: 'sk-or-test', preferredModel: '', deepModel: '' }, { fetchImpl })
    expect(ok.ok).toBe(true)
    expect(ok.checks).toHaveLength(1)
    expect(count).toBe(1)

    const empty = await probeModelKeys({ provider: '', openrouter: '', baseUrl: '', chatgpt: {} }, { fetchImpl })
    expect(empty.ok).toBe(false)
    expect(empty.checks).toEqual([])
    expect(empty.error).toMatch(/Sign in|API key|local model/i)
  })
})

describe('trace model and effort display', () => {
  it('formats full and compact model labels and highlights high-effort turns', () => {
    expect(formatTurnModelMeta({ model: 'gpt-6.1-terra', effort: 'low' })).toEqual({
      full: 'gpt-6.1-terra · low effort',
      compact: 'gpt-6.1-terra · low',
      highlight: false,
    })
    expect(formatTurnModelMeta({ model: 'openai/gpt-6.2-sol', effort: 'high', effortOverride: 'high' })).toEqual({
      full: 'openai/gpt-6.2-sol · high effort (#high)',
      compact: 'gpt-6.2-sol · high',
      highlight: true,
    })
    expect(formatTurnModelMeta({})).toBeNull()
  })

  it('stores model, effort and effortOverride from the SSE done event onto the assistant row', () => {
    let assistant = { role: 'assistant', content: 'Hi' }
    const handler = createTurnEventHandler({
      rows: () => {},
      patchAssistant: (fn) => { assistant = fn(assistant) },
      pacer: { push() {}, set() {} },
      ui: { setTask() {}, setQueue() {}, setApproval() {}, clearApproval() {}, onDone() {} },
    })
    handler.onEvent({ type: 'done', model: 'gpt-6.2-sol', effort: 'high', effortOverride: 'high' })
    expect(assistant).toMatchObject({ model: 'gpt-6.2-sol', effort: 'high', effortOverride: 'high' })
  })
})
