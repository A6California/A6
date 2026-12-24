/**
 * @vitest-environment node
 *
 * The loop counts each correction it makes in a turn (server/agent-v2/loop.js,
 * noteCorrection) and returns the counts as `corrections`. The counters only
 * measure: every scripted turn here must end with the same reply and the same
 * conversation as it did before the loop counted anything
 * (test/fixtures/loop-corrections.json holds what the earlier loop returned).
 * No model, no network.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CORRECTION_NAMES, noteCorrection, runAgentLoop } from '../server/agent-v2/loop.js'

const { turns } = JSON.parse(readFileSync(new URL('./fixtures/loop-corrections.json', import.meta.url), 'utf8'))
const loopSource = readFileSync(new URL('../server/agent-v2/loop.js', import.meta.url), 'utf8')

const tool = (name) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } })

/** Play one scripted turn through the real loop: the model's replies and the tool results come from the script. */
async function playTurn(turn) {
  const messages = [{ role: 'user', content: turn.user }]
  const events = []
  let asked = 0
  const result = await runAgentLoop({
    messages,
    latestUserMessage: turn.user,
    tools: turn.tools.map(tool),
    llm: async () => structuredClone(turn.replies[Math.min(asked++, turn.replies.length - 1)]),
    onToolCall: async (toolCall) => structuredClone(turn.results?.[toolCall.name] ?? { success: true }),
    sseWriter: { write: (event) => events.push(event) },
    maxRounds: 6,
    ...(turn.critic ? { outcomeCritic: async () => structuredClone(turn.critic) } : {}),
    ...(turn.opts || {}),
  })
  return { result, messages, events }
}

describe('noteCorrection', () => {
  it('counts each name on the turn, starting from nothing', () => {
    const turn = { corrections: {} }
    noteCorrection(turn, 'board_check_line')
    noteCorrection(turn, 'board_check_line')
    noteCorrection(turn, 'round_limit_reached')
    expect(turn.corrections).toEqual({ board_check_line: 2, round_limit_reached: 1 })
  })

  it('changes nothing else on the turn', () => {
    const turn = { finalContent: 'Moved.', corrections: {}, noToolMutationRetries: 1 }
    noteCorrection(turn, 'board_change_round_forced')
    expect(turn).toEqual({ finalContent: 'Moved.', corrections: { board_change_round_forced: 1 }, noToolMutationRetries: 1 })
  })
})

describe('the names of the corrections', () => {
  // Every name passed to a counting call in loop.js, wherever the call is.
  const counted = [...loopSource.matchAll(/noteCorrection(?:IfNoteAdded)?\((?:ctx\.)?turn, '([^']+)'/g)].map((match) => match[1])

  it('are short, lower-case and each listed once', () => {
    expect(CORRECTION_NAMES.length).toBeGreaterThanOrEqual(20)
    expect(new Set(CORRECTION_NAMES).size).toBe(CORRECTION_NAMES.length)
    for (const name of CORRECTION_NAMES) expect(name).toMatch(/^[a-z][a-z0-9_]{1,47}$/)
  })

  it('are exactly the names the loop counts: each counted in one place, none counted that is not listed', () => {
    expect([...counted].sort()).toEqual([...CORRECTION_NAMES].sort())
  })

  it('never reach Em or the person: no name appears in any text the loop writes', async () => {
    for (const turn of turns) {
      const { result, messages, events } = await playTurn(turn)
      const seen = JSON.stringify([result.content, messages, events])
      for (const name of CORRECTION_NAMES) expect(seen, `${turn.name}: ${name}`).not.toContain(name)
    }
  })
})

describe('runAgentLoop counts its corrections', () => {
  it('has a scripted turn for at least six corrections', () => {
    const covered = new Set(turns.flatMap((turn) => Object.keys(turn.corrections)))
    expect(covered.size).toBeGreaterThanOrEqual(6)
    for (const name of covered) expect(CORRECTION_NAMES).toContain(name)
  })

  it.each(turns.map((turn) => [turn.name, turn]))('%s: the counts are right', async (_name, turn) => {
    const { result } = await playTurn(turn)
    expect(result.corrections).toEqual(turn.corrections)
  })

  it.each(turns.map((turn) => [turn.name, turn]))('%s: the reply and the conversation are what they were before the loop counted', async (_name, turn) => {
    const { result, messages } = await playTurn(turn)
    expect(result.content).toBe(turn.before.content)
    expect(result.rounds).toBe(turn.before.rounds)
    expect(result.toolsUsed).toEqual(turn.before.toolsUsed)
    expect(messages).toEqual(turn.before.messages)
  })

  it('returns an empty object, not nothing, when no correction fired', async () => {
    const { result } = await playTurn(turns.find((turn) => turn.name === 'a plain answer'))
    expect(result.corrections).toEqual({})
  })

  it('keeps the counts out of the routing telemetry the loop logs', async () => {
    const { result } = await playTurn(turns.find((turn) => Object.keys(turn.corrections).length > 1))
    expect(JSON.stringify(result.intentTelemetry)).not.toContain('corrections')
  })

  it('counts what thinHarness switches off only with thinHarness off', async () => {
    const byName = Object.fromEntries(turns.map((turn) => [turn.name, turn.corrections]))
    expect(byName['looking again and again at a board already in the prompt'].observe_spin_stop).toBe(1)
    expect(byName['the same looks on the thin harness (empowered)']).not.toHaveProperty('observe_spin_stop')
  })
})
