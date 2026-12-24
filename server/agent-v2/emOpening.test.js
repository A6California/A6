import { describe, it, expect } from 'vitest'
import { runAgentLoop, usableOpening, userFacingToneInstruction } from './loop.js'

// Em's opening: her own words beside the first tool call, shown once tool work
// outlasts a short grace. A quick turn shows only its answer.

const searchTool = { type: 'function', function: { name: 'web_search' } }
const createShapeTool = { type: 'function', function: { name: 'create_shape' } }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function collect() {
  const events = []
  return { events, sseWriter: { write: (e) => events.push(e) } }
}
const chatText = (events) => events.filter((e) => e.type === 'content').map((e) => e.content).join('')

const OPENING = 'You want twenty of today’s AI updates, each summarised on its own note. I’ll start with research papers and lab blogs.'

describe('Em opening', () => {
  it('shows her opening while slow tool work runs, before any result', async () => {
    const { events, sseWriter } = collect()
    let chatWhileSearching = null
    let round = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Can you help me triage latest news today, 20 updates each on their own note' }],
      tools: [searchTool, createShapeTool],
      llm: async () => {
        round++
        if (round === 1) return { content: OPENING, toolCalls: [{ id: 's1', name: 'web_search', arguments: { query: 'AI news' } }] }
        return { content: 'Twenty notes are on the board.', toolCalls: [] }
      },
      onToolCall: async () => {
        await wait(60)
        chatWhileSearching = chatText(events)
        return { results: [] }
      },
      sseWriter,
      openingGraceMs: 10,
      maxRounds: 4,
    })
    expect(chatWhileSearching).toBe(OPENING)
    expect(result.content).toBe(`${OPENING}\n\nTwenty notes are on the board.`)
    expect(chatText(events)).toBe(result.content)
  })

  it('keeps the opening internal when the answer is ready inside the grace', async () => {
    const { events, sseWriter } = collect()
    let round = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'add a note that says hello' }],
      tools: [createShapeTool],
      llm: async () => {
        round++
        if (round === 1) return { content: 'I will add one note that says hello near the centre.', toolCalls: [{ id: 'c1', name: 'create_shape', arguments: {} }] }
        return { content: 'Added it.', toolCalls: [] }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter,
      openingGraceMs: 5000,
      maxRounds: 4,
    })
    expect(result.content).toBe('Added it.')
    expect(chatText(events)).toBe('Added it.')
  })

  it('keeps the opening internal when quick tools finish inside the grace, even if the answer is slow', async () => {
    const { events, sseWriter } = collect()
    let round = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'add a note that says hello' }],
      tools: [createShapeTool],
      llm: async () => {
        round++
        if (round === 1) return { content: 'I will add one note that says hello near the centre.', toolCalls: [{ id: 'c1', name: 'create_shape', arguments: {} }] }
        await wait(80)
        return { content: 'Added it.', toolCalls: [] }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter,
      openingGraceMs: 30,
      maxRounds: 4,
    })
    expect(result.content).toBe('Added it.')
    expect(chatText(events)).toBe('Added it.')
  })

  it('never shows the opening after a tool throws', async () => {
    const { events, sseWriter } = collect()
    await expect(runAgentLoop({
      messages: [{ role: 'user', content: 'search the web for AI news' }],
      tools: [searchTool],
      llm: async () => ({ content: OPENING, toolCalls: [{ id: 's1', name: 'web_search', arguments: {} }] }),
      onToolCall: async () => { throw new Error('search down') },
      sseWriter,
      openingGraceMs: 20,
      maxRounds: 2,
    })).rejects.toThrow('search down')
    await wait(40)
    expect(chatText(events)).toBe('')
  })

  it('answers a message folded in mid-task with her words beside the next tool call', async () => {
    const { events, sseWriter } = collect()
    let round = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'triage today’s AI news into 20 notes' }],
      tools: [searchTool, createShapeTool],
      llm: async () => {
        round++
        if (round === 1) return { content: OPENING, toolCalls: [{ id: 's1', name: 'web_search', arguments: {} }] }
        if (round === 2) return { content: 'Good steer, I’ll weight papers and lab blogs over general news.', toolCalls: [{ id: 's2', name: 'web_search', arguments: {} }] }
        if (round === 3) return { content: 'Now placing the notes.', toolCalls: [{ id: 'c1', name: 'create_shape', arguments: {} }] }
        return { content: 'Twenty notes are on the board.', toolCalls: [] }
      },
      onRoundStart: ({ round: r }) => (r === 2 ? { note: 'The person sent a new message: "papers or blogs"', answer: true } : null),
      onToolCall: async () => ({ confirmed: true }),
      sseWriter,
      openingGraceMs: 0,
      maxRounds: 6,
    })
    expect(result.content).toBe([
      OPENING,
      'Good steer, I’ll weight papers and lab blogs over general news.',
      'Twenty notes are on the board.',
    ].join('\n\n'))
    expect(chatText(events)).toBe(result.content)
  })

  it('drops fillers and openings that claim the work is done', () => {
    expect(usableOpening('On it.')).toBeNull()
    expect(usableOpening('   ')).toBeNull()
    expect(usableOpening('I’ve added the three notes to the board.')).toBeNull()
    expect(usableOpening('Got it!')).toBeNull()
    expect(usableOpening('I’ll use papers.', { minWords: 3 })).toBe('I’ll use papers.')
    expect(usableOpening(OPENING)).toBe(OPENING)
  })

  it('asks for an opening on real work, and none on a quick edit', () => {
    const tone = userFacingToneInstruction()
    expect(tone).toMatch(/what you understood they want and how you will go about it/)
    expect(tone).toMatch(/For a quick single edit or lookup, skip the opening/)
  })
})
