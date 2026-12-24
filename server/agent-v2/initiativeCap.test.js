/**
 * @vitest-environment node
 */
import { describe, it, expect } from 'vitest'
import {
  isClarificationOnlyCap,
  clarificationOnlyCapInstruction,
  runAgentLoop,
} from './loop.js'

const SESSION_28_PROBE =
  "I'm stuck on how to position Riverlight against Snowflake's native dashboards for the Thursday pilot. Don't draft anything yet — just ask me clarifying questions first."

describe('isClarificationOnlyCap', () => {
  it('detects session 28 repro (explicit wait cap)', () => {
    expect(isClarificationOnlyCap(SESSION_28_PROBE)).toBe(true)
  })

  it('detects common clarification-only phrasing', () => {
    expect(isClarificationOnlyCap('Just ask clarifying questions before we go further.')).toBe(true)
    expect(isClarificationOnlyCap("Don't draft yet — questions only.")).toBe(true)
    expect(isClarificationOnlyCap("Don't propose anything yet. Just ask me some clarifying questions.")).toBe(true)
    expect(isClarificationOnlyCap("Hold off on suggestions — just ask clarifying questions first.")).toBe(true)
  })

  it('does not trigger on stuck prompts without an explicit cap', () => {
    expect(
      isClarificationOnlyCap(
        "I'm stuck between two approaches for our onboarding flow: a guided wizard or a freeform canvas. What do you think?"
      )
    ).toBe(false)
    expect(isClarificationOnlyCap('Help me with the deck.')).toBe(false)
    expect(isClarificationOnlyCap("I'm stuck on positioning — what's your take?")).toBe(false)
  })

  it('does not trigger on ordinary informational turns', () => {
    expect(isClarificationOnlyCap('can you describe these notes?')).toBe(false)
    expect(isClarificationOnlyCap('what patterns do you see on the board?')).toBe(false)
    expect(isClarificationOnlyCap('Questions only — what audience is this for?')).toBe(false)
    expect(isClarificationOnlyCap("Don't suggest the wizard — just ask Sam first.")).toBe(false)
  })
})

describe('clarificationOnlyCapInstruction', () => {
  it('requires questions-only, short replies, and no strategic framing', () => {
    const instruction = clarificationOnlyCapInstruction()
    expect(instruction).toMatch(/clarifying questions only/i)
    expect(instruction).toMatch(/200 characters/i)
    expect(instruction).toMatch(/strategic framing/i)
    expect(instruction).toMatch(/do not load skills/i)
  })
})

describe('runAgentLoop — clarification-only cap', () => {
  const loadSkillTool = {
    type: 'function',
    function: { name: 'load_skill', parameters: { type: 'object', properties: {} } },
  }
  const createShapeTool = {
    type: 'function',
    function: { name: 'create_shape', parameters: { type: 'object', properties: {} } },
  }
  const observeCanvasTool = {
    type: 'function',
    function: { name: 'observe_canvas', parameters: { type: 'object', properties: {} } },
  }

  it('injects clarification-only instruction and strips side-effect tools', async () => {
    let offered = null
    let systemInstructions = ''

    await runAgentLoop({
      messages: [{ role: 'user', content: SESSION_28_PROBE }],
      tools: [observeCanvasTool, loadSkillTool, createShapeTool],
      llm: async ({ messages, tools }) => {
        systemInstructions = messages
          .filter((message) => message.role === 'system')
          .map((message) => message.content)
          .join('\n')
        offered = tools.map((tool) => tool.function.name)
        return {
          content: 'Who is in the Thursday pilot room, and what does winning look like for them?',
          toolCalls: [],
        }
      },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })

    expect(systemInstructions).toMatch(/initiative boundary/i)
    expect(systemInstructions).toMatch(/clarifying questions only/i)
    expect(offered).toEqual(['observe_canvas'])
  })

  it('uses a clarifying-first thinking trace', async () => {
    const events = []
    await runAgentLoop({
      messages: [{ role: 'user', content: SESSION_28_PROBE }],
      tools: [observeCanvasTool],
      llm: async () => ({ content: 'Who is the pilot buyer?', toolCalls: [] }),
      onToolCall: async () => ({}),
      sseWriter: { write: (event) => events.push(event) },
      maxRounds: 1,
    })

    expect(events[0]?.text).toMatch(/clarifying questions first/i)
  })
})
