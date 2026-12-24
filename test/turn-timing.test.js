import { describe, expect, it } from 'vitest'
import { compactTiming, createTurnTiming } from '../src/runtime/turn-timing.js'
import { buildTurnRecord } from '../src/runtime/turn-journal.js'

function clock() {
  let t = 1000
  return { now: () => t, advance: (ms) => { t += ms } }
}

describe('turn timing', () => {
  it('splits a turn into model calls, tools and the answer check', async () => {
    const c = clock()
    const timing = createTurnTiming({ now: c.now, model: 'test/model' })
    const llm = timing.wrapModel(async () => { c.advance(12_000); return { content: '' } })
    const tool = timing.wrapTool(async (call) => { c.advance(call.name === 'canvas_bash' ? 300 : 50); return {} })
    const critic = timing.wrapCritic(async () => { c.advance(2_000); return null })

    c.advance(900) // memory, prompt, Jev before the first model call
    await llm({})
    await tool({ name: 'canvas_bash' })
    await tool({ name: 'canvas_bash' })
    await tool({ name: 'search_workspace' })
    await llm({})
    await critic({})

    expect(timing.summary()).toEqual({
      model: 'test/model',
      totalMs: 900 + 12_000 + 300 + 300 + 50 + 12_000 + 2_000,
      beforeModelMs: 900,
      modelMs: 24_000,
      modelCalls: [12_000, 12_000],
      toolMs: 650,
      tools: { canvas_bash: { n: 2, ms: 600 }, search_workspace: { n: 1, ms: 50 } },
      criticMs: 2_000,
      criticCalls: 1,
    })
  })

  it('times a call that throws too', async () => {
    const c = clock()
    const timing = createTurnTiming({ now: c.now })
    const llm = timing.wrapModel(async () => { c.advance(500); throw new Error('rate limited') })
    await expect(llm({})).rejects.toThrow('rate limited')
    expect(timing.summary().modelCalls).toEqual([500])
  })

  it('lands in the turn journal row as whole numbers', () => {
    const row = buildTurnRecord({ ok: true, timing: { totalMs: 72_000.4, modelMs: 60_000, modelCalls: [30_000.6, 29_999.4], toolMs: 1200, tools: { search_workspace: { n: 3, ms: 1200 } } } })
    expect(row.timing).toEqual({ totalMs: 72_000, modelMs: 60_000, modelCalls: [30_001, 29_999], toolMs: 1200, tools: { search_workspace: { n: 3, ms: 1200 } } })
    expect(compactTiming(null)).toBe(null)
    expect(buildTurnRecord({ ok: true }).timing).toBeUndefined()
  })
})

describe('turn timing tokens', () => {
  it('sums what the model reported over the turn, and leaves it out when nothing was reported', async () => {
    const timing = createTurnTiming({ model: 'test/model' })
    const usages = [
      { prompt_tokens: 20_000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 18_000 } },
      { promptTokens: 21_000, completionTokens: 30 },
    ]
    const llm = timing.wrapModel(async () => ({ content: '', usage: usages.shift() }))
    await llm({})
    await llm({})
    expect(timing.summary().tokens).toEqual({ input: 41_000, output: 80, cached: 18_000 })
    expect(buildTurnRecord({ ok: true, timing: timing.summary() }).timing.tokens).toEqual({ input: 41_000, output: 80, cached: 18_000 })

    const silent = createTurnTiming({})
    await silent.wrapModel(async () => ({ content: '' }))({})
    expect(silent.summary().tokens).toBeUndefined()
    expect(compactTiming(silent.summary()).tokens).toBeUndefined()
  })
})
