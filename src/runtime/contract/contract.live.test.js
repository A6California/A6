import fs from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { boardShapes, createBoardHarness } from '../../../test/contract/boardHarness.js'
import { T7 } from './oracles/t7.js'
import { T8 } from './oracles/t8.js'
import { T10 } from './oracles/t10.js'
import { listMcpTools } from '../mcp.js'
import { loadMcpPolicy, resolveMcpPolicyVersion } from '../mcp-policy.js'

// A6-585 run 6, the model gate: a real model plays the follow-up turns of
// T7, T8 and T10 through the MCP tools and policy, on a fresh board each run.
// Turn 1 is the oracle's build, so every model starts from the same board
// and the score is about editing it. The oracle's own checks judge each turn.
//
// Skipped unless A6_LIVE_MODEL is set. It costs money (or GPU time) and
// varies run to run, so it is a report, not a CI gate.
//
//   A6_LIVE_MODEL=<openrouter model id> OPENROUTER_API_KEY=... npm run test:contract:live
//   A6_LIVE_MODEL=qwen3:14b A6_LIVE_BASE_URL=http://localhost:11434/v1 npm run test:contract:live
//
// Optional: A6_LIVE_RUNS (default 3), A6_LIVE_OUT (JSON report path),
// A6_LIVE_API_KEY (else A6_OPENROUTER_API_KEY, then OPENROUTER_API_KEY; a local server needs none).
//
// Done for A6-585: every follow-up turn passes in all runs (pass^3) and the
// median calls per turn is 3 or fewer.

const MODEL = process.env.A6_LIVE_MODEL
const BASE_URL = (process.env.A6_LIVE_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, '')
const API_KEY = process.env.A6_LIVE_API_KEY || process.env.A6_OPENROUTER_API_KEY || process.env.OPENROUTER_API_KEY || ''
const RUNS = Number(process.env.A6_LIVE_RUNS || 3)
const MAX_CALLS = 10
const TASKS = [T7, T8, T10]
const NOT_OFFERED = new Set(['list_boards', 'see_board']) // one board, and no renderer in a test

async function modelTools(policy) {
  return (await listMcpTools(policy))
    .filter(tool => !NOT_OFFERED.has(tool.name))
    .map(tool => {
      const { board: _board, ...properties } = tool.inputSchema?.properties || {}
      return {
        type: 'function',
        function: { name: tool.name, description: tool.description, parameters: { ...tool.inputSchema, properties } },
      }
    })
}

async function chat(messages, tools) {
  const res = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(API_KEY ? { Authorization: `Bearer ${API_KEY}` } : {}) },
    body: JSON.stringify({ model: MODEL, messages, tools, tool_choice: 'auto', temperature: 0 }),
  })
  if (!res.ok) throw new Error(`model ${res.status}: ${(await res.text()).slice(0, 300)}`)
  const body = await res.json()
  return { message: body.choices?.[0]?.message || {}, usage: body.usage || {} }
}

const short = value => {
  const text = JSON.stringify(value ?? null)
  return text.length > 6000 ? `${text.slice(0, 6000)}…(cut)` : text
}

/** One model turn: let it call tools until it answers in words or runs out of calls. */
async function modelTurn(h, policy, tools, messages, ask) {
  messages.push({ role: 'user', content: ask })
  const started = Date.now()
  let calls = 0
  let tokens = 0
  while (calls < MAX_CALLS) {
    const { message, usage } = await chat(messages, tools)
    tokens += usage.total_tokens || 0
    messages.push({ role: 'assistant', content: message.content || '', ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}) })
    if (!message.tool_calls?.length) break
    for (const tc of message.tool_calls) {
      calls += 1
      let args = {}
      try { args = JSON.parse(tc.function.arguments || '{}') } catch { /* sent as is */ }
      delete args.board
      let result
      if (tc.function.name === 'read_guide') {
        result = policy.guides?.[args.topic] || `No guide "${args.topic}".`
      } else {
        result = (await h.call(tc.function.name, args)).result
      }
      messages.push({ role: 'tool', tool_call_id: tc.id, content: typeof result === 'string' ? result : short(result) })
    }
  }
  return { calls, ms: Date.now() - started, tokens }
}

async function liveRun(policy, tools, task) {
  const h = createBoardHarness()
  h.reset()
  const ctx = {}
  const [first, ...rest] = task.turns
  await first.run(h, ctx)
  const build = h.calls[0]
  const messages = [
    { role: 'system', content: policy.instructions },
    { role: 'user', content: first.ask },
    { role: 'assistant', content: '', tool_calls: [{ id: 'build', type: 'function', function: { name: build.name, arguments: JSON.stringify(build.args) } }] },
    { role: 'tool', tool_call_id: 'build', content: short(build.result) },
    { role: 'assistant', content: 'Built it.' },
  ]
  const turns = []
  for (const [i, turn] of rest.entries()) {
    turn.prepare?.(boardShapes(), ctx)
    const startCall = h.calls.length
    let crash = null
    let stats = { calls: 0, ms: 0, tokens: 0 }
    try {
      stats = await modelTurn(h, policy, tools, messages, turn.ask)
    } catch (error) {
      crash = error.message
    }
    const problems = crash ? [`run crashed: ${crash}`] : turn.check(boardShapes(), ctx)
    const made = h.calls.slice(startCall)
    turns.push({
      turn: i + 2,
      ask: turn.ask,
      ...stats,
      tools: made.map(c => c.name),
      lies: made.filter(c => c.lie).length,
      landed: problems.length === 0,
      problems,
    })
  }
  return { task: task.id, turns }
}

const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : NaN
}

describe.skipIf(!MODEL)(`run 6 live: ${MODEL || 'no model'}`, () => {
  const runs = []
  let summary = []
  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const policy = loadMcpPolicy(resolveMcpPolicyVersion())
    const tools = await modelTools(policy)
    for (let run = 1; run <= RUNS; run += 1) {
      for (const task of TASKS) runs.push({ run, ...(await liveRun(policy, tools, task)) })
    }
    summary = TASKS.flatMap(task => task.turns.slice(1).map((turn, i) => {
      const plays = runs.filter(r => r.task === task.id).map(r => r.turns[i])
      return {
        task: task.id,
        turn: i + 2,
        ask: turn.ask,
        passAll: plays.every(p => p.landed),
        landed: `${plays.filter(p => p.landed).length}/${plays.length}`,
        medianCalls: median(plays.map(p => p.calls)),
        medianSeconds: Math.round(median(plays.map(p => p.ms)) / 1000),
        lies: plays.reduce((n, p) => n + p.lies, 0),
        problems: [...new Set(plays.flatMap(p => p.problems))],
      }
    }))
    const report = { model: MODEL, baseUrl: BASE_URL, policy: policy.version, runs: RUNS, at: new Date().toISOString(), summary, detail: runs }
    if (process.env.A6_LIVE_OUT) fs.writeFileSync(process.env.A6_LIVE_OUT, `${JSON.stringify(report, null, 2)}\n`)
    vi.restoreAllMocks()
    console.table(summary.map(({ problems, ...row }) => ({ ...row, problems: problems.join('; ') })))
  }, 60 * 60 * 1000)
  afterAll(() => vi.restoreAllMocks())

  it('no receipt says done for a change the board did not take', () => {
    expect(summary.filter(s => s.lies).map(s => `${s.task} turn ${s.turn}`)).toEqual([])
  })

  it('every follow-up turn lands in every run (pass^3)', () => {
    expect(summary.filter(s => !s.passAll).map(s => `${s.task} turn ${s.turn}: ${s.problems.join('; ')}`)).toEqual([])
  })

  it('median calls per follow-up turn is 3 or fewer', () => {
    expect(summary.filter(s => s.medianCalls > 3).map(s => `${s.task} turn ${s.turn}: ${s.medianCalls}`)).toEqual([])
  })
})
