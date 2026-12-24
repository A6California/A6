import { describe, it, expect, vi } from 'vitest'
import { runAgentLoop } from './loop.js'

/** Tool work stays in activity; chat gets the useful answer and required boundaries. */

const createShapeTool = { type: 'function', function: { name: 'create_shape' } }
const observeTool = { type: 'function', function: { name: 'observe_canvas' } }

function collect() {
  const events = []
  return { events, sseWriter: { write: (e) => events.push(e) } }
}

describe('turn-start check-in', () => {
  it('holds all tool-capable rounds instead of streaming an opening', async () => {
    const seen = []
    const llm = vi.fn(async ({ holdContent }) => {
      seen.push(holdContent)
      if (seen.length === 1) {
        return { content: 'Let me scan the board.', toolCalls: [{ id: 't1', name: 'observe_canvas', arguments: {} }], streamed: true }
      }
      return { content: 'Here is what I see.', toolCalls: [], streamed: false }
    })
    const { sseWriter } = collect()
    await runAgentLoop({
      messages: [{ role: 'user', content: 'what patterns do you see in my interests?' }],
      tools: [observeTool, createShapeTool],
      llm,
      onToolCall: async () => ({ ok: true }),
      sseWriter,
      maxRounds: 4,
    })
    expect(seen).toEqual([true, true])
  })

  it('discards routine tool openings from chat and saved content', async () => {
    let round = 0
    const llm = async () => {
      round++
      if (round === 1) {
        return { content: 'On it — placing the notes now.', toolCalls: [{ id: 't1', name: 'create_shape', arguments: {} }], streamed: true }
      }
      return { content: 'Done — three notes placed.', toolCalls: [], streamed: false }
    }
    const { events, sseWriter } = collect()
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'add three notes about the demo to the board' }],
      tools: [createShapeTool],
      llm,
      onToolCall: async () => ({ confirmed: true }),
      sseWriter,
      maxRounds: 4,
    })
    const contentEvents = events.filter((e) => e.type === 'content').map((e) => e.content)
    // A custom wrapper may still stream; the loop never retains the opener.
    expect(contentEvents.some((c) => c.includes('placing the notes'))).toBe(false)
    expect(result.content).toBe('Done — three notes placed.')
    expect(result.content).toContain('Done — three notes placed.')
  })

  it('keeps live-streamed round-1 text in the final payload across a corrective retry', async () => {
    let round = 0
    const llm = async () => {
      round++
      if (round === 1) {
        // Phantom promise, no tools — arms the corrective retry. The user saw
        // this text live, so it must survive as the turn's preamble.
        return { content: "I'll add them to the board now.", toolCalls: [], streamed: true }
      }
      if (round === 2) {
        return { content: '', toolCalls: [{ id: 't1', name: 'create_shape', arguments: {} }], streamed: false }
      }
      return { content: 'Three notes added under the header.', toolCalls: [], streamed: false }
    }
    const { sseWriter } = collect()
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'add three notes about the demo to the board' }],
      tools: [createShapeTool],
      llm,
      onToolCall: async () => ({ confirmed: true }),
      sseWriter,
      maxRounds: 5,
    })
    expect(result.content.startsWith("I'll add them to the board now.")).toBe(true)
    expect(result.content).toContain('Three notes added under the header.')
  })

  it('treats whitespace-only opening text as missing and uses read activity', async () => {
    let round = 0
    const llm = async () => {
      round++
      if (round === 1) {
        return { content: '   \n\t  ', toolCalls: [{ id: 't1', name: 'observe_canvas', arguments: {} }], streamed: true }
      }
      return { content: 'Here is the pattern I see.', toolCalls: [], streamed: false }
    }
    const { events, sseWriter } = collect()
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'what patterns do you see?' }],
      tools: [observeTool],
      llm,
      onToolCall: async () => ({ ok: true }),
      sseWriter,
      maxRounds: 4,
    })
    const contentEvents = events.filter((e) => e.type === 'content').map((e) => e.content)
    expect(contentEvents).toEqual(['Here is the pattern I see.'])
    expect(events).toContainEqual({
      type: 'thinking',
      text: 'Checking the current board.',
      state: 'working',
      transient: true,
    })
    expect(result.content).toBe('Here is the pattern I see.')
  })
})
