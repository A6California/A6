import { describe, expect, it, vi } from 'vitest'
import {
  APP_CONTEXT_PREFIX,
  PROMPT_CACHE_REFRESH_MS,
  PROMPT_CACHE_USABLE_MS,
  createPromptCache,
  foldLaterSystemMessages,
  supportsExplicitPromptCache,
  withPromptCacheBreakpoint,
} from './promptCache.js'

const GEMINI = 'google/gemini-3.8-flash'
const tools = [{ type: 'function', function: { name: 'create_shape', parameters: { type: 'object' } } }]
const messages = [
  { role: 'system', content: 'stable soul and policies' },
  { role: 'system', content: 'live scene' },
  { role: 'user', content: 'hi' },
]
const marked = { role: 'system', content: [{ type: 'text', text: 'stable soul and policies', cacheControl: { type: 'ephemeral' } }] }

describe('prompt cache breakpoint', () => {
  it('marks only the first system message for Gemini and Claude', () => {
    for (const model of [GEMINI, 'anthropic/claude-sonnet-5']) {
      const out = withPromptCacheBreakpoint(messages, model)
      expect(out[0]).toEqual(marked)
      expect(out.slice(1)).toEqual(messages.slice(1))
    }
  })

  it('does not change the input array', () => {
    const before = structuredClone(messages)
    withPromptCacheBreakpoint(messages, GEMINI)
    foldLaterSystemMessages(messages, GEMINI)
    expect(messages).toEqual(before)
  })

  it('leaves models that cache on their own untouched', () => {
    expect(supportsExplicitPromptCache('openai/gpt-5.6-terra')).toBe(false)
    expect(withPromptCacheBreakpoint(messages, 'openai/gpt-5.6-terra')).toBe(messages)
    expect(withPromptCacheBreakpoint(messages, 'llama3.2')).toBe(messages)
  })

  it('skips messages that are already list-shaped or empty', () => {
    const listed = [{ role: 'system', content: [{ type: 'text', text: 'x' }] }]
    expect(withPromptCacheBreakpoint(listed, GEMINI)).toBe(listed)
    const userOnly = [{ role: 'user', content: 'hi' }]
    expect(withPromptCacheBreakpoint(userOnly, GEMINI)).toBe(userOnly)
  })
})

describe('folding later system messages', () => {
  it('turns later system messages into labelled user notes in place, for Gemini only', () => {
    const out = foldLaterSystemMessages(messages, GEMINI)
    expect(out[0]).toBe(messages[0])
    expect(out[1]).toEqual({ role: 'user', content: `${APP_CONTEXT_PREFIX}\nlive scene` })
    expect(out[2]).toBe(messages[2])
    expect(foldLaterSystemMessages(messages, 'anthropic/claude-sonnet-5')).toBe(messages)
  })
})

describe('prompt cache warmth', () => {
  function setup() {
    let clock = 1_000_000
    const cache = createPromptCache({ now: () => clock })
    const warmUp = vi.fn(async () => ({}))
    return { cache, warmUp, tick: (ms) => { clock += ms } }
  }

  it('sends a cold turn without a breakpoint and warms the cache in the background', async () => {
    const { cache, warmUp } = setup()
    const out = cache.prepare({ model: GEMINI, tools, messages, warmUp })
    expect(out[0]).toBe(messages[0])
    expect(out[1].role).toBe('user')
    await vi.waitFor(() => expect(warmUp).toHaveBeenCalledTimes(1))
    expect(warmUp.mock.calls[0][0]).toEqual({ model: GEMINI, tools, messages: [marked, { role: 'user', content: '.' }] })
  })

  it('sends the breakpoint once the warm-up landed, even when the live part changes', async () => {
    const { cache, warmUp } = setup()
    cache.prepare({ model: GEMINI, tools, messages, warmUp })
    await vi.waitFor(() => expect(cache.warmCount()).toBe(1))
    const moved = [messages[0], { role: 'system', content: 'live scene, note moved' }, { role: 'user', content: 'and now?' }]
    const out = cache.prepare({ model: GEMINI, tools, messages: moved, warmUp })
    expect(out[0]).toEqual(marked)
    expect(warmUp).toHaveBeenCalledTimes(1)
  })

  it('starts one warm-up per prefix while it is in flight', async () => {
    const { cache } = setup()
    let release
    const warmUp = vi.fn(() => new Promise((resolve) => { release = resolve }))
    cache.prepare({ model: GEMINI, tools, messages, warmUp })
    cache.prepare({ model: GEMINI, tools, messages, warmUp })
    await vi.waitFor(() => expect(warmUp).toHaveBeenCalledTimes(1))
    expect(cache.prepare({ model: GEMINI, tools, messages, warmUp })[0]).toBe(messages[0])
    release()
    await vi.waitFor(() => expect(cache.warmCount()).toBe(1))
  })

  it('re-warms an ageing cache in the background and drops the breakpoint after it expires', async () => {
    const { cache, warmUp, tick } = setup()
    cache.prepare({ model: GEMINI, tools, messages, warmUp })
    await vi.waitFor(() => expect(cache.warmCount()).toBe(1))

    tick(PROMPT_CACHE_REFRESH_MS + 1)
    expect(cache.prepare({ model: GEMINI, tools, messages, warmUp })[0]).toEqual(marked)
    await vi.waitFor(() => expect(warmUp).toHaveBeenCalledTimes(2))

    tick(PROMPT_CACHE_USABLE_MS)
    expect(cache.warmCount()).toBe(0)
    expect(cache.prepare({ model: GEMINI, tools, messages, warmUp })[0]).toBe(messages[0])
  })

  it('stays cold when the warm-up fails', async () => {
    const { cache } = setup()
    const fails = vi.fn(async () => { throw new Error('offline') })
    cache.prepare({ model: GEMINI, tools, messages, warmUp: fails })
    await vi.waitFor(() => expect(fails).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(cache.warmCount()).toBe(0)
  })

  it('treats a different tool list as a different cached prefix', async () => {
    const { cache, warmUp } = setup()
    cache.prepare({ model: GEMINI, tools, messages, warmUp })
    await vi.waitFor(() => expect(cache.warmCount()).toBe(1))
    const fewer = [{ type: 'function', function: { name: 'memory', parameters: { type: 'object' } } }]
    expect(cache.prepare({ model: GEMINI, tools: fewer, messages, warmUp })[0]).toBe(messages[0])
  })

  it('does nothing for tool-less calls or providers without explicit caching', () => {
    const { cache, warmUp } = setup()
    expect(cache.prepare({ model: GEMINI, tools: [], messages, warmUp })[0]).toBe(messages[0])
    expect(cache.prepare({ model: 'openai/gpt-5.6-terra', tools, messages, warmUp })).toBe(messages)
    expect(warmUp).not.toHaveBeenCalled()
  })
})
