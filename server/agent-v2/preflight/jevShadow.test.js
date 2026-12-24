import { describe, expect, it, vi } from 'vitest'

import { runAgentLoop } from '../loop.js'
import {
  budgetWhatIf,
  considerEffortUpgrade,
  effortUpgradeInstruction,
  jevAllowsElsewhere,
  jevBoardQuiet,
  jevEffortArm,
  jevOutcomeIfOnTime,
  jevWaitBudgetMs,
  startJevShadow,
  waitForJevWithinBudget,
} from './jevShadow.js'

function settledShadow(prediction) {
  return {
    enabled: true,
    peek: () => prediction,
    promise: Promise.resolve(prediction),
  }
}

async function runTurn({ text, jevShadow, openRouterApiKey, jevFetch, jevArm, jevWaitBudgetMs: waitBudget }) {
  const seen = []
  const result = await runAgentLoop({
    messages: [{ role: 'user', content: text }],
    latestUserMessage: text,
    tools: [],
    jevShadow,
    openRouterApiKey,
    jevFetch,
    jevArm,
    jevWaitBudgetMs: waitBudget,
    maxRounds: 1,
    onToolCall: async () => ({}),
    sseWriter: { write: (event) => seen.push(event) },
    llm: async ({ messages, reasoningMode }) => {
      seen.push({ type: 'llm', reasoningMode, messages })
      return { content: 'ok', toolCalls: [] }
    },
  })
  return { result, seen }
}

describe('Jev effort shadow', () => {
  it('keeps the A/B arm and wait budget bounded', () => {
    expect(jevEffortArm({})).toBe('assist')
    expect(jevEffortArm({ A6_JEV_EFFORT_ARM: 'keyword' })).toBe('keyword')
    expect(jevWaitBudgetMs({})).toBe(300)
    expect(jevWaitBudgetMs({ A6_JEV_WAIT_BUDGET_MS: '999' })).toBe(800)
    expect(jevWaitBudgetMs({}, { defaultMs: 550 })).toBe(550)
    expect(jevWaitBudgetMs({ A6_JEV_WAIT_BUDGET_MS: '200' }, { defaultMs: 550 })).toBe(200)
    expect(jevWaitBudgetMs({ A6_JEV_WAIT_BUDGET_MS: '0' })).toBe(0)
  })

  it('stops waiting at the budget when Jev stays in flight', async () => {
    vi.useFakeTimers()
    try {
      const handle = {
        enabled: true, peek: () => null, elapsedMs: () => 0,
        promise: new Promise(() => {}),
      }
      const waiting = waitForJevWithinBudget(handle, 25)
      await vi.advanceTimersByTimeAsync(25)
      expect(await waiting).toBe(25)
    } finally {
      vi.useRealTimers()
    }
  })

  it('raises effort only when Jev is more sure and already finished', () => {
    expect(considerEffortUpgrade('fast', {
      effort: 'deep_research',
      confidence: { effort: 0.91 },
      intent: 'informational',
      skill: 'none',
    })).toMatchObject({ applied: true, effort: 'deep_research', reason: 'upgrade' })

    expect(considerEffortUpgrade('fast', {
      effort: 'deep_research',
      confidence: { effort: 0.4 },
    })).toMatchObject({ applied: false, effort: 'fast', reason: 'abstain' })

    expect(considerEffortUpgrade('deep_research', {
      effort: 'fast',
      confidence: { effort: 0.99 },
    })).toMatchObject({ applied: false, effort: 'deep_research', reason: 'keep' })
  })

  it('does not call Jev without a key or when the switch is off', async () => {
    const fetchImpl = async () => {
      throw new Error('should not be called')
    }
    expect(startJevShadow({ text: 'hello', fetchImpl }).enabled).toBe(false)
    expect(startJevShadow({
      text: 'hello',
      apiKey: 'test',
      fetchImpl,
      env: { A6_JEV_PREFLIGHT: '0' },
    }).enabled).toBe(false)
  })

  it('uses the runtime fetch when no test fetch is injected', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        answers: {
          intent: { choice: 'informational', confidence: 0.9 },
          skill: { choice: 'none', confidence: 0.9 },
          effort: { choice: 'deliberate', confidence: 0.9 },
        },
      }),
    })
    try {
      const shadow = startJevShadow({ text: 'Help me think this through.', apiKey: 'test-key' })
      expect(shadow.enabled).toBe(true)
      expect((await shadow.promise).effort).toBe('deliberate')
      expect(fetchSpy).toHaveBeenCalledOnce()
      expect(fetchSpy.mock.calls[0][0]).toContain('/api/alpha/decisions')
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('upgrades a fast turn when Jev has already returned deep research', async () => {
    const { result, seen } = await runTurn({
      text: 'Add a blue note below the header.',
      jevShadow: settledShadow({
        intent: 'mutation',
        skill: 'none',
        effort: 'deep_research',
        confidence: { intent: 0.4, skill: 0.9, effort: 0.93 },
      }),
    })
    expect(result.intentTelemetry.keywordReasoningMode).toBe('fast')
    expect(result.intentTelemetry.reasoningMode).toBe('deep_research')
    expect(result.intentTelemetry.classifiedIntent).toBe('unclassified')
    expect(result.intentTelemetry.jev).toMatchObject({ status: 'upgrade', applied: true, skill: 'none' })
    expect(seen.some((event) => event.type === 'thinking' && event.text === 'Switching to deeper research thinking.')).toBe(true)
    const llm = seen.find((event) => event.type === 'llm')
    expect(llm.reasoningMode).toBe('deep_research')
    expect(llm.messages.some((message) => String(message.content).includes(effortUpgradeInstruction('deep_research')))).toBe(true)
  })

  it('keeps the keyword arm unchanged even when Jev would upgrade it', async () => {
    const { result, seen } = await runTurn({
      text: 'Help me think this through.',
      jevArm: 'keyword',
      jevWaitBudgetMs: 300,
      jevShadow: settledShadow({
        effort: 'deliberate', confidence: { effort: 0.95 }, intent: 'informational', skill: 'none',
      }),
    })
    expect(seen.find((event) => event.type === 'llm').reasoningMode).toBe('fast')
    expect(result.intentTelemetry.jev).toMatchObject({
      arm: 'keyword', status: 'shadow', applied: false, jevEffort: 'deliberate', waitMs: 0,
    })
  })

  it('keeps the keyword gear when Jev is still in flight, then records the late answer', async () => {
    let finish
    const jevFetch = () => new Promise((resolve) => {
      finish = () => resolve({
        ok: true,
        json: async () => ({
          answers: {
            intent: { choice: 'informational', confidence: 0.9 },
            skill: { choice: 'none', confidence: 0.9 },
            effort: { choice: 'deep_research', confidence: 0.95 },
          },
        }),
      })
    })
    const seen = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Add a blue note below the header.' }],
      latestUserMessage: 'Add a blue note below the header.',
      tools: [],
      openRouterApiKey: 'test-key',
      jevFetch,
      maxRounds: 1,
      onToolCall: async () => ({}),
      sseWriter: { write: (event) => seen.push(event) },
      llm: async ({ reasoningMode }) => {
        expect(reasoningMode).toBe('fast')
        finish()
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
        return { content: 'ok', toolCalls: [] }
      },
    })
    expect(seen.find((event) => event.type === 'thinking').text).not.toBe('Switching to deeper research thinking.')
    expect(result.intentTelemetry.reasoningMode).toBe('fast')
    expect(result.intentTelemetry.jev).toMatchObject({
      status: 'late',
      applied: false,
      jevEffort: 'deep_research',
    })
  })

  it('marks an unfinished request late in the returned turn telemetry', async () => {
    const { result } = await runTurn({
      text: 'Could you help me compare these papers?',
      jevShadow: { enabled: true, peek: () => null, promise: new Promise(() => {}) },
    })
    expect(result.intentTelemetry.jev).toMatchObject({ status: 'late', applied: false })
  })

  it('records a failed Jev request as an error, not a late result', async () => {
    let reads = 0
    const { result } = await runTurn({
      text: 'Help me think this through.',
      jevShadow: {
        enabled: true,
        peek: () => (++reads === 1 ? null : { error: 'provider unavailable' }),
        promise: Promise.resolve({ error: 'provider unavailable' }),
      },
    })
    expect(result.intentTelemetry.jev).toMatchObject({ status: 'error', applied: false })
  })

  it('does not raise effort on an explicit canvas lock', async () => {
    const { result } = await runTurn({
      text: 'Before changing anything, inspect this layout and tell me whether it follows a column/grid. Do not modify the canvas.',
      jevShadow: settledShadow({
        intent: 'informational',
        skill: 'none',
        effort: 'deep_research',
        confidence: { effort: 0.99 },
      }),
    })
    expect(result.intentTelemetry.mode).toBe('hold_canvas')
    expect(result.intentTelemetry.reasoningMode).toBe('fast')
    expect(result.intentTelemetry.jev).toMatchObject({ status: 'hard-gate', applied: false })
  })
})

describe('journal replay', () => {
  // The five founder turns from 2026-09-24 after the bounded wait shipped.
  const founderTurns = [
    { status: 'late', keywordEffort: 'fast', jevEffort: 'fast', confidence: 0.92, jevMs: 380 },
    { status: 'upgrade', keywordEffort: 'fast', jevEffort: 'deep_research', confidence: 0.77, jevMs: 289 },
    { status: 'late', keywordEffort: 'fast', jevEffort: 'fast', confidence: 0.97, jevMs: 1723 },
    { status: 'upgrade', keywordEffort: 'fast', jevEffort: 'deliberate', confidence: 0.66, jevMs: 199 },
    { status: 'late', keywordEffort: 'fast', jevEffort: 'deliberate', confidence: 0.26, jevMs: 327 },
  ]

  it('says what a late answer would have done', () => {
    expect(founderTurns.map(jevOutcomeIfOnTime)).toEqual(['keep', 'upgrade', 'keep', 'upgrade', 'abstain'])
    expect(jevOutcomeIfOnTime({ status: 'late', keywordEffort: 'fast', jevEffort: 'deep_research', confidence: 0.9 })).toBe('upgrade')
    expect(jevOutcomeIfOnTime({ status: 'late', keywordEffort: 'fast' })).toBe('unknown')
    expect(jevOutcomeIfOnTime({ status: 'hard-gate', keywordEffort: 'fast', jevEffort: 'deep_research', confidence: 0.9 })).toBe('hard-gate')
  })

  it('replays timings against other budgets', () => {
    const [b200, b300, b450] = budgetWhatIf(founderTurns, [200, 300, 450])
    expect(b200).toMatchObject({ landed: 1, upgradesCaught: 1, upgradesMissed: 1 })
    expect(b300).toMatchObject({ landed: 2, upgradesCaught: 2, upgradesMissed: 0, meanWaitMs: 278 })
    expect(b450).toMatchObject({ landed: 4, upgradesCaught: 2, upgradesMissed: 0, meanWaitMs: 329 })
  })

  it('skips turns that never wait and treats unanswered turns as late', () => {
    const [row] = budgetWhatIf([
      { status: 'keep', keywordEffort: 'deep_research', jevEffort: 'deep_research', confidence: 1, jevMs: 100 },
      { status: 'late', keywordEffort: 'fast', jevMs: null },
    ], [300])
    expect(row).toMatchObject({ turns: 1, landed: 0, meanWaitMs: 300 })
  })
})

describe('board=none keeps personal turns in talk', () => {
  const PERSONAL = 'By the way, a bit about me: I lead Youth design at Meta, and A6 is my side project.'
  const PROMISE = "That's great to know. I'll add a note about your role at Meta."
  const tools = [
    { type: 'function', function: { name: 'create_shape', parameters: { type: 'object', properties: {} } } },
  ]

  async function run({ text = PERSONAL, board, boardConfidence = 1, jevArm = 'assist', reply = PROMISE }) {
    const choices = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: text }],
      latestUserMessage: text,
      tools,
      jevArm,
      jevShadow: settledShadow({
        intent: 'informational', skill: 'none', effort: 'fast', board,
        confidence: { intent: 1, skill: 1, effort: 1, board: boardConfidence },
      }),
      maxRounds: 3,
      onToolCall: async () => ({ ok: true }),
      sseWriter: { write: () => {} },
      llm: async ({ toolChoice }) => {
        choices.push(toolChoice || 'auto')
        if (toolChoice === 'required') {
          return { content: '', toolCalls: [{ id: 'c1', name: 'create_shape', arguments: {} }] }
        }
        return { content: choices.length === 1 ? reply : 'Noted.', toolCalls: [] }
      },
    })
    return { result, choices }
  }

  it('does not force board tools when Jev is sure the turn is not about the board', async () => {
    const { result, choices } = await run({ board: 'none' })
    expect(choices).toEqual(['auto'])
    expect(result.toolsUsed).toEqual([])
    expect(result.intentTelemetry.jev).toMatchObject({ board: 'none', boardConfidence: 1, boardHeld: 1 })
  })

  it('logs posture and movement without changing what the turn does', async () => {
    const withReads = await runAgentLoop({
      messages: [{ role: 'user', content: PERSONAL }],
      latestUserMessage: PERSONAL,
      tools,
      jevArm: 'assist',
      jevShadow: settledShadow({
        intent: 'informational', skill: 'none', effort: 'fast', board: 'none',
        posture: 'orienting', movement: 'light',
        confidence: { intent: 1, skill: 1, effort: 1, board: 1, posture: 0.7, movement: 0.8 },
      }),
      maxRounds: 3,
      onToolCall: async () => ({ ok: true }),
      sseWriter: { write: () => {} },
      llm: async () => ({ content: 'Noted.', toolCalls: [] }),
    })
    expect(withReads.intentTelemetry.jev).toMatchObject({
      intent: 'informational', skill: 'none',
      posture: 'orienting', postureConfidence: 0.7, movement: 'light', movementConfidence: 0.8,
    })
    const plain = await run({ board: 'none' })
    expect(withReads.toolsUsed).toEqual(plain.result.toolsUsed)
    expect(withReads.intentTelemetry.reasoningMode).toBe(plain.result.intentTelemetry.reasoningMode)
  })

  it('still forces tools when Jev is unsure, says change, or runs as the keyword arm', async () => {
    for (const opts of [
      { board: 'none', boardConfidence: 0.4 },
      { board: 'change' },
      { board: 'none', jevArm: 'keyword' },
    ]) {
      const { choices } = await run(opts)
      expect(choices).toContain('required')
    }
  })

  it('never overrides an explicit board request', async () => {
    const { choices } = await run({
      text: 'add a note that says I lead Youth design at Meta',
      board: 'none',
      reply: "I'll add that note now.",
    })
    expect(choices).toContain('required')
  })

  it('reads board=none as quiet only above the floor and without a keyword board request', () => {
    const quiet = { board: 'none', confidence: { board: 0.9 } }
    expect(jevBoardQuiet(quiet, 'unclassified')).toBe(true)
    expect(jevBoardQuiet(quiet, 'informational')).toBe(true)
    expect(jevBoardQuiet(quiet, 'mutation')).toBe(false)
    expect(jevBoardQuiet(quiet, 'confirmation')).toBe(false)
    expect(jevBoardQuiet({ board: 'none', confidence: { board: 0.59 } }, 'unclassified')).toBe(false)
    expect(jevBoardQuiet({ board: 'look', confidence: { board: 1 } }, 'unclassified')).toBe(false)
    expect(jevBoardQuiet({ error: 'down' }, 'unclassified')).toBe(false)
    expect(jevBoardQuiet(null, 'unclassified')).toBe(false)
  })

  it('holds the elsewhere note only on turns Jev confidently reads as a board change', () => {
    expect(jevAllowsElsewhere({ board: 'change', confidence: { board: 0.8 } })).toEqual({ share: false, reason: 'jev-doing' })
    expect(jevAllowsElsewhere({ board: 'change', confidence: { board: 0.4 } })).toEqual({ share: true, reason: 'jev-open' })
    expect(jevAllowsElsewhere({ board: 'none', confidence: { board: 0.9 } })).toEqual({ share: true, reason: 'jev-open' })
    expect(jevAllowsElsewhere({ error: 'down' })).toEqual({ share: true, reason: 'no-jev' })
    expect(jevAllowsElsewhere(null)).toEqual({ share: true, reason: 'no-jev' })
  })
})

describe('board=none and completion claims', () => {
  const PERSONAL = 'By the way, a bit about me: I lead Youth design at Meta.'
  const tools = [
    { type: 'function', function: { name: 'create_shape', parameters: { type: 'object', properties: {} } } },
    { type: 'function', function: { name: 'memory', parameters: { type: 'object', properties: {} } } },
  ]

  async function run({ board = 'none', firstToolCalls = [], reply }) {
    const choices = []
    const invoked = []
    let calls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: PERSONAL }],
      latestUserMessage: PERSONAL,
      tools,
      jevShadow: settledShadow({
        intent: 'informational', skill: 'none', effort: 'fast', board,
        confidence: { intent: 1, skill: 1, effort: 1, board: 1 },
      }),
      maxRounds: 4,
      onToolCall: async (tc) => { invoked.push(tc.name); return { ok: true } },
      sseWriter: { write: () => {} },
      llm: async ({ toolChoice }) => {
        calls += 1
        choices.push(toolChoice || 'auto')
        if (calls === 1 && firstToolCalls.length) return { content: '', toolCalls: firstToolCalls }
        if (toolChoice === 'required') {
          return { content: '', toolCalls: [{ id: 'c1', name: 'create_shape', arguments: {} }] }
        }
        return { content: choices.filter((c) => c === 'auto').length <= (firstToolCalls.length ? 2 : 1) ? reply : 'Glad to know that about you.', toolCalls: [] }
      },
    })
    return { result, choices, invoked }
  }

  it('keeps a true memory claim and never touches the board', async () => {
    const { result, choices, invoked } = await run({
      firstToolCalls: [{ id: 'm1', name: 'memory', arguments: { action: 'remember' } }],
      reply: "Got it. I've made a note of your role at Meta.",
    })
    expect(choices).not.toContain('required')
    expect(invoked).toEqual(['memory'])
    expect(result.content).toContain("I've made a note of your role")
    expect(result.intentTelemetry.jev.boardHeld).toBeGreaterThan(0)
  })

  it('rewrites a board claim with no memory write instead of forcing a board edit', async () => {
    const { result, choices, invoked } = await run({ reply: "Lovely. I've added a note about your role." })
    expect(choices).not.toContain('required')
    expect(invoked).toEqual([])
    expect(result.content).not.toMatch(/added a note/)
  })

  it('still forces the board tool on the same claim when Jev says change', async () => {
    const { choices } = await run({ board: 'change', reply: "Lovely. I've added a note about your role." })
    expect(choices).toContain('required')
  })
})
