/**
 * @vitest-environment node
 */
import { describe, it, expect } from 'vitest'
import {
  classifyCanvasIntent,
  externalResearchRequirement,
  isConversationalLock,
  resolveUngroundedCompletionReply,
  runAgentLoop,
  withoutSpentOpening,
  workspaceEvidenceRequirement,
  workspaceEvidenceRequirementForTurn,
  MAX_CANVAS_READ_WITHOUT_MUTATION,
  observeLookKey,
  UNGROUNDED_COMPLETION_MESSAGE,
} from './loop.js'
import { handler as mindMapHandler } from './tools/mindMap.js'
import { mindMapOnBoard } from '../../test/support/mindMapOnBoard.js'

describe('withoutSpentOpening', () => {
  const plan = "I'm currently gathering the exact page URLs for the cards. I'll verify each one."
  it('drops a plan opening once the answer follows it', () => {
    expect(withoutSpentOpening(`${plan}\n\nAll three were verified and updated.`, plan)).toBe('All three were verified and updated.')
  })
  it('keeps an opening that says what she found, or that is the only text', () => {
    expect(withoutSpentOpening("I will refresh the copy.\n\nUpdated.", 'I will refresh the copy.')).toBe('I will refresh the copy.\n\nUpdated.')
    const found = 'The board has two columns and the second one is empty.'
    expect(withoutSpentOpening(`${found}\n\nI moved the cards.`, found)).toBe(`${found}\n\nI moved the cards.`)
    expect(withoutSpentOpening(plan, plan)).toBe(plan)
    expect(withoutSpentOpening('Answer only.', null)).toBe('Answer only.')
  })
})

describe('work posture shadow telemetry', () => {
  it('emits structured weights without applying them to behavior', async () => {
    const previous = process.env.MUSE_WORK_POSTURE_SHADOW
    process.env.MUSE_WORK_POSTURE_SHADOW = '1'
    const events = []
    try {
      const result = await runAgentLoop({
        messages: [{ role: 'user', content: 'I am not sure yet. Could we explore three directions?' }],
        latestUserMessage: 'I am not sure yet. Could we explore three directions?',
        tools: [],
        llm: async () => ({ content: 'Let’s open up three distinct directions.', toolCalls: [] }),
        onToolCall: async () => ({}),
        sseWriter: { write: (event) => events.push(event) },
        maxRounds: 1,
      })

      const event = events.find((candidate) => candidate.type === 'work_posture')
      expect(event?.posture?.dominant).toBe('exploring')
      expect(event?.posture?.behaviorApplied).toBe(false)
      expect(result.workPosture).toEqual(event.posture)
    } finally {
      if (previous === undefined) delete process.env.MUSE_WORK_POSTURE_SHADOW
      else process.env.MUSE_WORK_POSTURE_SHADOW = previous
    }
  })
})

describe('external evidence routing', () => {
  it('requires fresh web evidence for inspiration and named/current sources, not workspace recall', () => {
    expect(externalResearchRequirement('I need some inspiration—help me swim out.')).toBe('inspiration-swim-out')
    expect(externalResearchRequirement('Bring in named critics and labor research.')).toBe('named-or-current-evidence')
    expect(externalResearchRequirement('Recognize different points of view—and even critics.')).toBe('named-or-current-evidence')
    expect(externalResearchRequirement('Find outside perspectives and precedents.')).toBe('outside-perspective')
    expect(externalResearchRequirement('Did I research this earlier?')).toBeNull()
    expect(externalResearchRequirement('Give me three ideas from this board.')).toBeNull()
  })

  it('forces web search before the model can answer an inspiration request from priors', async () => {
    let calls = 0
    const invoked = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'I am stuck and need some inspiration for this project.' }],
      tools: [
        { type: 'function', function: { name: 'web_search', parameters: { type: 'object', properties: {} } } },
        { type: 'function', function: { name: 'create_shape', parameters: { type: 'object', properties: {} } } },
      ],
      llm: async ({ messages, tools, toolChoice }) => {
        calls += 1
        if (calls === 1) {
          expect(toolChoice).toBe('required')
          expect(tools.map(tool => tool.function.name)).toEqual(['web_search'])
          return {
            content: 'I’ll look beyond the board.',
            toolCalls: [{ id: 'search-1', name: 'web_search', arguments: { query: 'recent creative systems precedents' } }],
          }
        }
        expect(messages.at(-1).content).toContain('name at least one retrieved source')
        return { content: 'One useful precedent reframes the project around legible agency.', toolCalls: [] }
      },
      onToolCall: async (tc) => {
        invoked.push(tc.name)
        return {
          oneLiner: 'Recent precedent',
          keyPoints: ['Legible agency'],
          sources: [{ title: 'A research paper', url: 'https://example.com/paper' }],
          provider: 'test',
        }
      },
      sseWriter: { write: () => {} },
      maxRounds: 3,
    })

    expect(invoked).toEqual(['web_search'])
    expect(result.toolsUsed).toEqual(['web_search'])
    expect(result.content).toContain('legible agency')
  })
})

describe('workspace evidence routing', () => {
  it('requires canvas evidence for longitudinal workspace questions, not current-board ideation', () => {
    expect(workspaceEvidenceRequirement('How are these ideas connected to my earlier projects?'))
      .toBe('prior-work-evidence')
    expect(workspaceEvidenceRequirement('Did I research this earlier?'))
      .toBe('prior-work-evidence')
    expect(workspaceEvidenceRequirement('Help me pick this thread back up.'))
      .toBe('resume-own-thread')
    expect(workspaceEvidenceRequirement('Find connections across canvases and time.'))
      .toBe('cross-workspace-connection')
    expect(workspaceEvidenceRequirement('Do I have other references to this kind of principles elsewhere?'))
      .toBe('other-workspace-references')
    expect(workspaceEvidenceRequirement('Are there notes about this on other boards?'))
      .toBe('other-workspace-references')
    expect(workspaceEvidenceRequirement('Give me three ideas from this board.')).toBeNull()
    expect(workspaceEvidenceRequirement('I think we also had some conversations yesterday. Is that right?'))
      .toBe('prior-conversation')
    expect(workspaceEvidenceRequirement('What did we discuss on the 19th?')).toBe('prior-conversation')
    expect(workspaceEvidenceRequirement('Can we pick up from the day before?')).toBe('prior-conversation')
    expect(workspaceEvidenceRequirement('Make a note about yesterday.')).toBeNull()
  })

  it('narrows a past-conversation ask to read_conversation for one round', async () => {
    let calls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Did we talk yesterday?' }],
      tools: ['search_workspace', 'read_conversation', 'memory'].map((name) => (
        { type: 'function', function: { name, parameters: { type: 'object', properties: {} } } }
      )),
      llm: async ({ tools, toolChoice }) => {
        calls += 1
        if (calls === 1) {
          expect(toolChoice).toBe('required')
          expect(tools.map((tool) => tool.function.name)).toEqual(['read_conversation'])
          return { content: '', toolCalls: [{ id: 'c1', name: 'read_conversation', arguments: { board: 'yesterday' } }] }
        }
        return { content: 'Yes, about the deck.', toolCalls: [] }
      },
      onToolCall: async () => ({ board: 'daily-2026-09-25', messages: [{ role: 'user', content: 'the deck came together' }] }),
      sseWriter: { write: () => {} },
      maxRounds: 3,
    })
    expect(calls).toBe(2)
    expect(result.toolsUsed).toEqual(['read_conversation'])
  })

  it('forces local workspace search before answering an elsewhere question', async () => {
    let calls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Do I have other references to this kind of principles elsewhere?' }],
      tools: [
        { type: 'function', function: { name: 'search_workspace', parameters: { type: 'object', properties: {} } } },
        { type: 'function', function: { name: 'memory', parameters: { type: 'object', properties: {} } } },
      ],
      llm: async ({ messages, tools, toolChoice }) => {
        calls += 1
        if (calls === 1) {
          expect(toolChoice).toBe('required')
          expect(tools.map((tool) => tool.function.name)).toEqual(['search_workspace'])
          return { content: '', toolCalls: [{
            id: 'workspace-local-1', name: 'search_workspace',
            arguments: { queries: ['Dieter Rams', 'design principles'] },
          }] }
        }
        expect(messages.at(-1).content).toContain('Do not claim that no other references exist')
        return { content: 'I found a relevant note on another board.', toolCalls: [] }
      },
      onToolCall: async () => ({ matches: [{ surfaceId: 'project:design', text: 'Design principles' }], coverage: { textOnly: true } }),
      sseWriter: { write: () => {} },
      maxRounds: 3,
    })
    expect(calls).toBe(2)
    expect(result.toolsUsed).toEqual(['search_workspace'])
    expect(result.intentTelemetry.workspaceEvidenceReason).toBe('other-workspace-references')
  })

  it('keeps workspace evidence for one explicit follow-up but not an unrelated turn', () => {
    const history = [
      { role: 'user', content: 'How are these ideas connected to my earlier projects?' },
      { role: 'assistant', content: 'The earlier Cartograph thread is the strongest connection.' },
      { role: 'user', content: 'What should I bring with me if I start this feature?' },
    ]
    expect(workspaceEvidenceRequirementForTurn(history.at(-1).content, history))
      .toBe('continued-prior-work-evidence')

    const augmentedLatest = [
      ...history.slice(0, -1),
      { role: 'user', content: '[SELECTED 2 SHAPES]\n\nWhat should I bring with me if I start this feature?' },
    ]
    expect(workspaceEvidenceRequirementForTurn(history.at(-1).content, augmentedLatest))
      .toBe('continued-prior-work-evidence')

    const unrelated = [...history.slice(0, -1), { role: 'user', content: 'Make this note red.' }]
    expect(workspaceEvidenceRequirementForTurn(unrelated.at(-1).content, unrelated)).toBeNull()
  })

  it('forces a workspace search on the immediate planning follow-up', async () => {
    let calls = 0
    const result = await runAgentLoop({
      messages: [
        { role: 'user', content: 'How are these ideas connected to my earlier projects?' },
        { role: 'assistant', content: 'Cartograph and Cannon for A6 are the strongest threads.' },
        { role: 'user', content: 'What should I bring with me if I start this feature?' },
      ],
      latestUserMessage: 'What should I bring with me if I start this feature?',
      tools: [
        { type: 'function', function: { name: 'canvas_bash', parameters: { type: 'object', properties: {} } } },
        { type: 'function', function: { name: 'create_shape', parameters: { type: 'object', properties: {} } } },
      ],
      llm: async ({ messages, tools, toolChoice }) => {
        calls += 1
        if (calls === 1) {
          expect(toolChoice).toBe('required')
          expect(tools.map(tool => tool.function.name)).toEqual(['canvas_bash'])
          return {
            content: '',
            toolCalls: [{ id: 'workspace-followup', name: 'canvas_bash', arguments: { command: 'rg -i "Cartograph|Cannon" /canvases/' } }],
          }
        }
        expect(messages.at(-1).content).toContain('short episode')
        return { content: 'Bring the Cartograph primitives and the Cannon common-ground contract.', toolCalls: [] }
      },
      onToolCall: async () => ({ stdout: '/canvases/A6_Thinking.txt: Cartograph\n' }),
      sseWriter: { write: () => {} },
      maxRounds: 3,
    })

    expect(calls).toBe(2)
    expect(result.toolsUsed).toEqual(['canvas_bash'])
    expect(result.intentTelemetry.workspaceEvidenceReason).toBe('continued-prior-work-evidence')
  })

  it('forces a canvas search before answering an earlier-project question', async () => {
    let calls = 0
    const invoked = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'How are these ideas connected to my earlier projects?' }],
      tools: [
        { type: 'function', function: { name: 'canvas_bash', parameters: { type: 'object', properties: {} } } },
        { type: 'function', function: { name: 'memory', parameters: { type: 'object', properties: {} } } },
        { type: 'function', function: { name: 'create_shape', parameters: { type: 'object', properties: {} } } },
      ],
      llm: async ({ messages, tools, toolChoice }) => {
        calls += 1
        if (calls === 1) {
          expect(toolChoice).toBe('required')
          expect(tools.map(tool => tool.function.name)).toEqual(['canvas_bash'])
          return {
            content: 'I’m looking for the earlier thread, not just the exact phrase.',
            toolCalls: [{
              id: 'workspace-1',
              name: 'canvas_bash',
              arguments: { command: 'rg -i "ambient|semantic|human.on.the.loop" /canvases/ -l' },
            }],
          }
        }
        expect(messages.at(-1).content).toContain('exact phrase matches as only one lead')
        expect(messages.at(-1).content).toContain('two or three strongest canvas names')
        expect(messages.at(-1).content).toContain('one focused question')
        return { content: 'The strongest earlier thread is on the A6 research canvas.', toolCalls: [] }
      },
      onToolCall: async (tc) => {
        invoked.push(tc.name)
        return { stdout: '/canvases/A6_Research.txt\n' }
      },
      sseWriter: { write: () => {} },
      maxRounds: 3,
    })

    expect(invoked).toEqual(['canvas_bash'])
    expect(result.toolsUsed).toEqual(['canvas_bash'])
    expect(result.intentTelemetry.workspaceEvidenceReason).toBe('prior-work-evidence')
    expect(result.content).toContain('A6 research canvas')
  })
})

describe('resolveUngroundedCompletionReply', () => {
  it('uses a last-resort ask only when the reply is a Done-line', () => {
    expect(UNGROUNDED_COMPLETION_MESSAGE).toBe("I didn't change anything on the board — want me to?")
    expect(UNGROUNDED_COMPLETION_MESSAGE).not.toMatch(/canvas change|this turn/i)
    expect(resolveUngroundedCompletionReply('I moved the image to the left and fixed the layout.'))
      .toBe(UNGROUNDED_COMPLETION_MESSAGE)
  })

  it('keeps a research answer and does not append a stock closer', () => {
    const analysis = 'The three companies are converging on a similar premise—parents need visibility, boundaries, and increasingly credible age assurance—but their models diverge.'
    const reply = resolveUngroundedCompletionReply(
      `${analysis} I placed the sourced comparison beside the selected Family Link reference.`
    )
    expect(reply).toBe(analysis)
    expect(reply).not.toContain(UNGROUNDED_COMPLETION_MESSAGE)
    expect(reply).not.toContain('I placed the sourced comparison')
  })
})

describe('mind-map ids in a tool result', () => {
  it('finishes the turn when build_map returns ids as a name map (A6-583)', async () => {
    const { ctx } = mindMapOnBoard()
    let built = null
    let calls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Build a small mind map of weekend plans with 3 branches' }],
      latestUserMessage: 'Build a small mind map of weekend plans with 3 branches',
      tools: [],
      maxRounds: 3,
      sceneContext: { summaryComplete: true },
      sseWriter: { write: () => {} },
      llm: async () => {
        calls += 1
        if (calls === 1) {
          return {
            content: '',
            toolCalls: [{
              id: 'tc1',
              name: 'mind_map',
              arguments: {
                action: 'build_map',
                label: 'Weekend plans',
                children: [{ label: 'Hike' }, { label: 'Cook' }, { label: 'Read' }],
              },
            }],
          }
        }
        return { content: 'Here is a small map of weekend plans.', toolCalls: [] }
      },
      onToolCall: async (tc) => {
        built = await mindMapHandler(tc.arguments, ctx)
        return built
      },
    })

    // The map was built, with its ids by name: that is the result this test is about.
    expect(built).toMatchObject({ confirmed: true, ids: { Hike: expect.any(String), Cook: expect.any(String), Read: expect.any(String) } })
    expect(result.content).toBe('Here is a small map of weekend plans.')
    expect(result.toolsUsed).toContain('mind_map')
  })
})

describe('runAgentLoop — thinking traces (SSE)', () => {
  it('acknowledges the turn immediately before waiting on the model', async () => {
    const events = []
    await runAgentLoop({
      messages: [{ role: 'user', content: 'if you were to create a mockup, use just boxes and labels' }],
      tools: [],
      llm: async () => ({ content: 'I can sketch that approach in chat first.', toolCalls: [] }),
      onToolCall: async () => ({}),
      sseWriter: { write: (event) => events.push(event) },
      maxRounds: 3,
    })

    expect(events[0]).toMatchObject({
      type: 'thinking',
      state: 'working',
    })
    expect(events[0].text).toMatch(/Got it|reading|looking|thinking/i)
  })

  it('emits "Thought for N s" before round 2, not Working... or Continuing after', async () => {
    const events = []
    const sseWriter = { write: (e) => events.push(e) }
    let llmCalls = 0
    const llm = async () => {
      llmCalls += 1
      if (llmCalls === 1) {
        return {
          content: '',
          toolCalls: [
            { id: 't1', name: 'read_shape_content', arguments: { shapeId: 'shape:doc_1' } },
          ],
        }
      }
      return { content: 'Done.', toolCalls: [] }
    }
    const onToolCall = async () => ({ ok: true })

    await runAgentLoop({
      messages: [{ role: 'user', content: 'test' }],
      tools: [],
      llm,
      onToolCall,
      sseWriter,
      maxRounds: 10,
    })

    const thinking = events.filter((e) => e.type === 'thinking')
    expect(thinking.length).toBeGreaterThanOrEqual(1)
    const betweenRound = thinking.find((e) => /^Thought for \d+ s$/.test(e.text))
    expect(betweenRound).toBeDefined()
    expect(betweenRound.text).not.toMatch(/Working\.\.\./)
    expect(betweenRound.text).not.toContain('Continuing after')
    expect(betweenRound.state).toBe('working')
  })

  it('emits Thought for before each subsequent LLM round when tools keep firing', async () => {
    const events = []
    const sseWriter = { write: (e) => events.push(e) }
    let llmCalls = 0
    const llm = async () => {
      llmCalls += 1
      if (llmCalls === 1) {
        return {
          content: '',
          toolCalls: [{ id: 'a', name: 'observe_canvas', arguments: {} }],
        }
      }
      if (llmCalls === 2) {
        return {
          content: '',
          toolCalls: [{ id: 'b', name: 'observe_canvas', arguments: {} }],
        }
      }
      return { content: 'ok', toolCalls: [] }
    }
    const onToolCall = async () => ({})

    await runAgentLoop({
      messages: [{ role: 'user', content: 'x' }],
      tools: [],
      llm,
      onToolCall,
      sseWriter,
      maxRounds: 10,
    })

    const thoughtLines = events.filter((e) => e.type === 'thinking' && /^Thought for \d+ s$/.test(e.text))
    expect(thoughtLines.length).toBeGreaterThanOrEqual(2)
  })

  it('flags status lines transient so clients keep the intent line and tool milestones as durable steps (UXR A6-210)', async () => {
    const events = []
    const sseWriter = { write: (e) => events.push(e) }
    let llmCalls = 0
    const llm = async () => {
      llmCalls += 1
      if (llmCalls === 1) {
        return {
          content: '',
          toolCalls: [{ id: 't1', name: 'read_shape_content', arguments: { shapeId: 'shape:doc_1' } }],
        }
      }
      return { content: 'Done.', toolCalls: [] }
    }

    await runAgentLoop({
      messages: [{ role: 'user', content: 'add a branch for onboarding' }],
      tools: [],
      llm,
      onToolCall: async () => ({ ok: true }),
      sseWriter,
      maxRounds: 10,
    })

    const thinking = events.filter((e) => e.type === 'thinking')
    // Status lines are transient: the initial ack and per-round timers.
    expect(thinking[0].transient).toBe(true)
    for (const e of thinking.filter((t) => /^Thought for \d+ s$/.test(t.text))) {
      expect(e.transient).toBe(true)
    }
    // Structured intent SSE stays for telemetry; no user-facing Intent jargon.
    const intentEvent = events.find((e) => e.type === 'intent')
    expect(intentEvent).toBeDefined()
    expect(thinking.some((e) => /^Intent: /.test(e.text))).toBe(false)
    expect(thinking.some((e) => /classifier read:/i.test(e.text))).toBe(false)
    // Durable steps: tool milestones only.
    const toolLine = thinking.find((e) => e.text === 'Reading canvas text.')
    expect(toolLine).toBeDefined()
    expect(toolLine.transient).toBeUndefined()
  })

  it('keeps milestone chapters off for Espen unless explicitly re-enabled', async () => {
    const events = []
    const previousEspenUserId = process.env.MUSE_LONG_RUN_ESPEN_USER_ID
    const previousChapters = process.env.MUSE_MILESTONE_CHAPTERS
    process.env.MUSE_LONG_RUN_ESPEN_USER_ID = 'espen-1'
    delete process.env.MUSE_MILESTONE_CHAPTERS
    let llmCalls = 0
    try {
      const result = await runAgentLoop({
        messages: [{ role: 'user', content: 'add a note' }],
        tools: [],
        llm: async () => {
          llmCalls += 1
          if (llmCalls === 1) {
            return {
              content: '',
              toolCalls: [{ id: 't1', name: 'create_shape', arguments: { type: 'note' } }],
            }
          }
          return { content: 'Added the note.', toolCalls: [] }
        },
        onToolCall: async () => ({ id: 'shape:1', type: 'note', confirmed: true }),
        sseWriter: { write: (event) => events.push(event) },
        maxRounds: 5,
        userId: 'espen-1',
      })
      expect(events.filter((event) => event.type === 'milestone')).toHaveLength(0)
      expect(result.milestones).toHaveLength(0)
    } finally {
      if (previousEspenUserId === undefined) delete process.env.MUSE_LONG_RUN_ESPEN_USER_ID
      else process.env.MUSE_LONG_RUN_ESPEN_USER_ID = previousEspenUserId
      if (previousChapters === undefined) delete process.env.MUSE_MILESTONE_CHAPTERS
      else process.env.MUSE_MILESTONE_CHAPTERS = previousChapters
    }
  })

  it('emits typed durable milestone events when MUSE_MILESTONE_CHAPTERS is on (A6-304)', async () => {
    const events = []
    const sseWriter = { write: (e) => events.push(e) }
    const previousEspenUserId = process.env.MUSE_LONG_RUN_ESPEN_USER_ID
    const previousChapters = process.env.MUSE_MILESTONE_CHAPTERS
    process.env.MUSE_LONG_RUN_ESPEN_USER_ID = 'espen-1'
    process.env.MUSE_MILESTONE_CHAPTERS = '1'
    let llmCalls = 0
    const llm = async () => {
      llmCalls += 1
      if (llmCalls === 1) {
        return {
          content: 'Working through the layout.',
          toolCalls: [{ id: 't1', name: 'create_shape', arguments: { type: 'note' } }],
        }
      }
      if (llmCalls === 2) {
        return {
          content: '',
          toolCalls: [{ id: 't2', name: 'execute_canvas_program', arguments: { ops: [] } }],
        }
      }
      return { content: 'Closing summary.', toolCalls: [] }
    }

    let result
    try {
      result = await runAgentLoop({
        messages: [{ role: 'user', content: 'build three stages on the board' }],
        tools: [],
        llm,
        onToolCall: async (tc) => {
          if (tc.name === 'create_shape') return { id: 'shape:1', type: 'note', confirmed: true }
          if (tc.name === 'execute_canvas_program') {
            return { confirmed: true, ids: ['a', 'b'], confirmedCount: 2, applied: 2 }
          }
          return { ok: true }
        },
        sseWriter,
        maxRounds: 10,
        userId: 'espen-1',
      })
    } finally {
      if (previousEspenUserId === undefined) delete process.env.MUSE_LONG_RUN_ESPEN_USER_ID
      else process.env.MUSE_LONG_RUN_ESPEN_USER_ID = previousEspenUserId
      if (previousChapters === undefined) delete process.env.MUSE_MILESTONE_CHAPTERS
      else process.env.MUSE_MILESTONE_CHAPTERS = previousChapters
    }

    const milestones = events.filter((e) => e.type === 'milestone')
    expect(milestones).toHaveLength(2)
    expect(milestones[0]).toMatchObject({
      id: 'ms-1',
      sequence: 1,
      confirmed: true,
      toolName: 'create_shape',
    })
    expect(milestones[1].toolName).toBe('execute_canvas_program')
    expect(result.milestones).toHaveLength(2)

    // Heartbeats / tool_invoked are not milestone events
    expect(events.some((e) => e.type === 'thinking' && e.transient === true)).toBe(true)
    expect(events.filter((e) => e.type === 'tool_invoked').length).toBeGreaterThanOrEqual(2)
    expect(milestones.every((m) => m.type === 'milestone')).toBe(true)
  })

  it('keeps milestone chapters off for users outside the Espen trial', async () => {
    const events = []
    const previousEspenUserId = process.env.MUSE_LONG_RUN_ESPEN_USER_ID
    const previousChapters = process.env.MUSE_MILESTONE_CHAPTERS
    process.env.MUSE_LONG_RUN_ESPEN_USER_ID = 'espen-1'
    process.env.MUSE_MILESTONE_CHAPTERS = '1'
    let llmCalls = 0

    try {
      const result = await runAgentLoop({
        messages: [{ role: 'user', content: 'add a note' }],
        tools: [],
        llm: async () => {
          llmCalls += 1
          if (llmCalls === 1) {
            return {
              content: '',
              toolCalls: [{ id: 't1', name: 'create_shape', arguments: { type: 'note' } }],
            }
          }
          return { content: 'Added the note.', toolCalls: [] }
        },
        onToolCall: async () => ({ id: 'shape:1', type: 'note', confirmed: true }),
        sseWriter: { write: (event) => events.push(event) },
        maxRounds: 5,
        userId: 'general-user',
      })

      expect(events.filter((event) => event.type === 'milestone')).toHaveLength(0)
      expect(result.milestones).toHaveLength(0)
      expect(events.some((event) => event.type === 'tool_invoked')).toBe(true)
      expect(result.toolsUsed).toContain('create_shape')
    } finally {
      if (previousEspenUserId === undefined) delete process.env.MUSE_LONG_RUN_ESPEN_USER_ID
      else process.env.MUSE_LONG_RUN_ESPEN_USER_ID = previousEspenUserId
      if (previousChapters === undefined) delete process.env.MUSE_MILESTONE_CHAPTERS
      else process.env.MUSE_MILESTONE_CHAPTERS = previousChapters
    }
  })

  it('does not emit milestone events for non-eligible or failed tools', async () => {
    const events = []
    const sseWriter = { write: (e) => events.push(e) }
    let llmCalls = 0
    const llm = async () => {
      llmCalls += 1
      if (llmCalls === 1) {
        return {
          content: '',
          toolCalls: [{ id: 't1', name: 'observe_canvas', arguments: {} }],
        }
      }
      return { content: 'Looks empty.', toolCalls: [] }
    }

    await runAgentLoop({
      messages: [{ role: 'user', content: 'what is on the board?' }],
      tools: [],
      llm,
      onToolCall: async () => ({ shapes: [] }),
      sseWriter,
      maxRounds: 5,
    })

    expect(events.filter((e) => e.type === 'milestone')).toHaveLength(0)
  })

  it('shows tool-start progress before waiting for a tool result', async () => {
    const events = []
    const sseWriter = { write: (e) => events.push(e) }
    let toolStartedAfterProgress = false

    await runAgentLoop({
      messages: [{ role: 'user', content: 'read this selected document' }],
      tools: [],
      llm: async () => ({
        content: '',
        toolCalls: [{ id: 'read-1', name: 'read_shape_content', arguments: { shapeId: 'doc-1' } }],
      }),
      onToolCall: async () => {
        toolStartedAfterProgress = events.some((event) =>
          event.type === 'thinking' && event.text === 'Reading canvas text.'
        )
        return { summary: 'text read' }
      },
      sseWriter,
      maxRounds: 1,
    })

    expect(toolStartedAfterProgress).toBe(true)
  })

  it('a silent tool turn uses activity without adding scripted chat content', async () => {
    let llmCalls = 0
    const llm = async () => {
      llmCalls += 1
      if (llmCalls === 1) {
        return {
          content: '',
          toolCalls: [{ id: 't1', name: 'observe_canvas', arguments: {} }],
        }
      }
      return { content: '', toolCalls: [] }
    }
    const r = await runAgentLoop({
      messages: [{ role: 'user', content: 'Use the tool then stop without text' }],
      tools: [],
      llm,
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 10,
    })
    expect(r.content).toBe('')
    expect(r.toolsUsed).toContain('observe_canvas')
    expect(r.intentTelemetry.checkIn).toBe('activity_fallback')
  })

  it('returns a sanitized tool result ledger for canvas programs', async () => {
    let llmCalls = 0
    const r = await runAgentLoop({
      messages: [{ role: 'user', content: 'create notes' }],
      tools: [],
      llm: async () => {
        llmCalls += 1
        if (llmCalls === 1) {
          return {
            content: '',
            toolCalls: [{ id: 'p1', name: 'execute_canvas_program', arguments: { program: { large: 'omitted' } } }],
          }
        }
        return { content: 'Done.', toolCalls: [] }
      },
      onToolCall: async () => ({
        confirmed: true,
        mode: 'commit',
        transactionId: 'em-tx-1',
        requested: 10,
        planned: 10,
        applied: 10,
        confirmedCount: 10,
        failed: 0,
        createdIds: ['shape:1', 'shape:2'],
        plannedAnchors: [{ label: 'MY PURPOSE', source: 'shape:a', side: 'right', requested: 10, rect: { x: 0, y: 0, w: 1, h: 1 } }],
      }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(r.toolResults).toHaveLength(1)
    expect(r.toolResults[0].name).toBe('execute_canvas_program')
    expect(r.toolResults[0].result.createdCount).toBe(2)
    expect(r.toolResults[0].result.createdIds).toBeUndefined()
    expect(r.toolResults[0].result.plannedAnchors[0]).toEqual({
      label: 'MY PURPOSE',
      source: 'shape:a',
      side: 'right',
      requested: 10,
    })
  })
})

describe('runAgentLoop — explicit canvas mutation guard', () => {
  const updateShapeTool = {
    type: 'function',
    function: {
      name: 'update_shape',
      parameters: { type: 'object', properties: {} },
    },
  }
  const executeCanvasProgramTool = {
    type: 'function',
    function: {
      name: 'execute_canvas_program',
      parameters: { type: 'object', properties: {} },
    },
  }
  const observeCanvasTool = {
    type: 'function',
    function: {
      name: 'observe_canvas',
      parameters: { type: 'object', properties: {} },
    },
  }

  it('shows the first tool-round opening when more work follows, and keeps later narration internal', async () => {
    const events = []
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'update this poster on the canvas' }],
      tools: [updateShapeTool],
      llm: async ({ holdContent }) => {
        llmCalls += 1
        if (llmCalls === 1) {
          expect(holdContent).toBe(true)
          return {
            content: 'I will refresh the poster copy and keep the layout as it is.',
            toolCalls: [{ id: 'u1', name: 'update_shape', arguments: { id: 'shape-1', props: { content: 'Updated' } } }],
          }
        }
        if (llmCalls === 2) {
          // Second tool round with narration — must stay internal work log.
          return {
            content: 'Now double-checking the result.',
            toolCalls: [{ id: 'u2', name: 'update_shape', arguments: { id: 'shape-1', props: { content: 'Updated v2' } } }],
          }
        }
        return { content: 'Updated the poster.', toolCalls: [] }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: (event) => events.push(event) },
      maxRounds: 5,
    })

    expect(events.filter(event => event.type === 'content').map(event => event.content).join(''))
      .toBe('I will refresh the poster copy and keep the layout as it is.\n\nUpdated the poster.')
    expect(result.content).toBe('I will refresh the poster copy and keep the layout as it is.\n\nUpdated the poster.')
    expect(result.content).not.toContain('double-checking')
  })
  const editShapeContentTool = {
    type: 'function',
    function: {
      name: 'edit_shape_content',
      parameters: { type: 'object', properties: {} },
    },
  }
  const readShapeContentTool = {
    type: 'function',
    function: {
      name: 'read_shape_content',
      parameters: { type: 'object', properties: {} },
    },
  }

  it('classifies tool-choice questions as meta rather than mutation', () => {
    expect(classifyCanvasIntent('you chose create_shape rather than execute_canvas_program, is that correct?')).toBe('meta_tool_choice')
    expect(classifyCanvasIntent('redo it using execute_canvas_program')).toBe('repair')
    expect(classifyCanvasIntent("I don't see it, fix it")).toBe('repair')
    expect(classifyCanvasIntent('Amanda and I are sitting at the Nobu hotel bar in London, talking about projects and creative ways of working with AI.')).toBe('informational')
    expect(classifyCanvasIntent('what are key advice or areas for Amanda to think about in this position?')).toBe('informational')
    expect(classifyCanvasIntent('turn this transcript into a visual meeting-notes canvas')).toBe('mutation')
    expect(classifyCanvasIntent('how should we organize these notes under MY PURPOSE')).toBe('mutation')
    expect(classifyCanvasIntent('where should I put these notes')).toBe('mutation')
    expect(classifyCanvasIntent('what would it look like if we added three notes here')).toBe('informational')
    expect(classifyCanvasIntent('where did you place them')).toBe('informational')
    expect(classifyCanvasIntent('help me think through how to layout these ideas on the board')).toBe('informational')
    expect(classifyCanvasIntent('this is a nice layout!')).toBe('informational')
    expect(classifyCanvasIntent('nice work on this canvas')).toBe('informational')
    expect(classifyCanvasIntent('Before changing anything, inspect this layout and tell me whether it follows a column/grid. Do not modify the canvas.')).toBe('informational')
    expect(classifyCanvasIntent('I was thinking about the board over coffee')).toBe('informational')
    expect(classifyCanvasIntent('replace these notes with three new ones')).toBe('mutation')
    expect(classifyCanvasIntent('make this layout better')).toBe('mutation')
    expect(classifyCanvasIntent('go ahead and add them as notes')).toBe('mutation')
    expect(classifyCanvasIntent('yes please')).toBe('confirmation')
    expect(classifyCanvasIntent('ok go ahead')).toBe('confirmation')
    expect(classifyCanvasIntent('do that')).toBe('confirmation')
    expect(classifyCanvasIntent('a bit smaller')).toBe('confirmation')
    expect(classifyCanvasIntent('yes but only three')).toBe('confirmation')
    expect(classifyCanvasIntent("I dont see the notes yet")).toBe('repair')
    expect(classifyCanvasIntent('fix the spacing on these notes')).toBe('repair')
  })

  it('classifies clear mind-map creates as mutation regardless of phrasing (UXR A6-210 failure 5)', () => {
    expect(classifyCanvasIntent("Start a mind-map called 'F1 Recheck' with branches A, B, C.")).toBe('mutation')
    expect(classifyCanvasIntent('start a mindmap about our growth strategy')).toBe('mutation')
    expect(classifyCanvasIntent('create a mind map for the launch plan')).toBe('mutation')
    expect(classifyCanvasIntent('add a branch for onboarding')).toBe('mutation')
    expect(classifyCanvasIntent('rename the root node to 2027 Planning')).toBe('mutation')
    // "start/begin" without a canvas target stays chat-first.
    expect(classifyCanvasIntent("let's start by talking through the goals")).toBe('informational')
    expect(classifyCanvasIntent('where should we begin?')).toBe('informational')
    // Praise that happens to contain "start" as a noun stays feedback.
    expect(classifyCanvasIntent('nice start on this board!')).toBe('informational')
    // Bugbot on #446: "map" inside the noun "mind map" must not count as the
    // action verb — noun-only mentions stay informational.
    expect(classifyCanvasIntent('tell me about the mind map we built')).toBe('informational')
    expect(classifyCanvasIntent('summarize the mind map for me')).toBe('informational')
    expect(classifyCanvasIntent('describe the mind-map structure')).toBe('informational')
    // …while "map" as a real verb still routes to mutation.
    expect(classifyCanvasIntent('map these ideas out on the board')).toBe('mutation')
  })

  it('classifies edit-the-text requests as mutation (the recovery regression)', () => {
    // Exact failing production prompt: a selected text shape + "just edit the text".
    expect(classifyCanvasIntent('just edit the text on the canvas - that is why I said "this" and selected the text')).toBe('mutation')
    expect(classifyCanvasIntent('edit the text on the canvas')).toBe('mutation')
    expect(classifyCanvasIntent('rewrite this headline to be punchier')).toBe('mutation')
    expect(classifyCanvasIntent('shorten this paragraph')).toBe('mutation')
    expect(classifyCanvasIntent('reword the copy in this note')).toBe('mutation')
    expect(classifyCanvasIntent('format this text as a bulleted list')).toBe('mutation')
    expect(classifyCanvasIntent('proofread and correct the title')).toBe('mutation')
  })

  it('uses live selection to disambiguate deictic edit requests as mutation', () => {
    // With a selection present, deictic + content-edit verb ⇒ mutation even when
    // no explicit target noun is written out.
    expect(classifyCanvasIntent('shorten this', { selectionCount: 1 })).toBe('mutation')
    expect(classifyCanvasIntent('rewrite it', { selectionCount: 1 })).toBe('mutation')
    expect(classifyCanvasIntent('tighten that up', { selectionCount: 1 })).toBe('mutation')
    expect(classifyCanvasIntent('just edit this', { selectionCount: 1 })).toBe('mutation')
    // "this" is itself a recognized deictic target, so the verb+target path already
    // resolves to mutation with or without a live selection.
    expect(classifyCanvasIntent('shorten this', { selectionCount: 0 })).toBe('mutation')
  })

  it('does not let a selection turn feedback or questions into mutations', () => {
    expect(classifyCanvasIntent('this is a nice layout!', { selectionCount: 1 })).toBe('informational')
    expect(classifyCanvasIntent('can you describe these notes?', { selectionCount: 2 })).toBe('informational')
    expect(classifyCanvasIntent('what does this text say?', { selectionCount: 1 })).toBe('informational')
    expect(classifyCanvasIntent('what would it look like if we rewrite this', { selectionCount: 1 })).toBe('informational')
    expect(classifyCanvasIntent("don't change this, just tell me what you think", { selectionCount: 1 })).toBe('informational')
    expect(classifyCanvasIntent("don't change it first—just inspect the map", { selectionCount: 1 })).toBe('informational')
  })

  it('does not misread edit-ish questions as mutations (Bugbot: questions vs mutations)', () => {
    // Tokens like `format`, `bold`, `correct` double as nouns/adjectives — a
    // genuine question must not classify as mutation and expose mutation intent
    // boundaries on a read-only turn.
    expect(classifyCanvasIntent('what format is this?')).toBe('informational')
    expect(classifyCanvasIntent('should this text be bold?')).toBe('informational')
    expect(classifyCanvasIntent('is that correct?')).toBe('informational')
    expect(classifyCanvasIntent('is this bold?', { selectionCount: 1 })).toBe('informational')
    // Polite imperatives keep an explicit action verb and still route to mutation.
    expect(classifyCanvasIntent('can you make this bigger?', { selectionCount: 1 })).toBe('mutation')
    expect(classifyCanvasIntent('could you rewrite the title?')).toBe('mutation')
  })

  it('does not let praise swallow a follow-up edit (Bugbot: praise plus edit)', () => {
    // Positive feedback + a real edit verb must still classify as mutation so
    // Em acts instead of being nudged chat-first.
    expect(classifyCanvasIntent('this looks great, now rewrite the heading')).toBe('mutation')
    expect(classifyCanvasIntent('nice work — shorten the title', { selectionCount: 1 })).toBe('mutation')
    // Pure praise (no edit verb) stays informational.
    expect(classifyCanvasIntent('nice work on this canvas')).toBe('informational')
    expect(classifyCanvasIntent('this is a nice layout!')).toBe('informational')
  })

  it('treats affirmations with a trailing rationale as confirmation', () => {
    expect(classifyCanvasIntent('yes - worth fixing')).toBe('confirmation')
    expect(classifyCanvasIntent('yeah, fix those')).toBe('confirmation')
    expect(classifyCanvasIntent("ok let's clean it up")).toBe('confirmation')
    expect(classifyCanvasIntent('sure, go for it')).toBe('confirmation')
    // Still not confirmation when the affirmation pivots away or asks a question
    expect(classifyCanvasIntent('yes, but actually hold off for now')).not.toBe('confirmation')
    expect(classifyCanvasIntent('yes, what should we do next?')).toBe('informational')
  })

  it('reprompts with required tool choice when a direct canvas move request returns no tool calls', async () => {
    let llmCalls = 0
    const llm = async ({ messages, toolChoice, holdContent }) => {
      llmCalls += 1
      expect(holdContent).toBe(true)
      if (llmCalls === 1) {
        expect(toolChoice).toBeUndefined()
        return { content: 'Let me look at that first.', toolCalls: [] }
      }
      if (llmCalls === 2) {
        expect(toolChoice).toBe('required')
      }
      expect(messages.at(-1).content).toContain('did not call any tools')
      return {
        content: '',
        toolCalls: [{
          id: 'move-1',
          name: 'update_shape',
          arguments: {
            targets: ['note-1', 'note-2', 'note-3'],
            operation: 'move',
            params: { dx: 120, dy: 0 },
          },
        }],
      }
    }
    const toolCalls = []

    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'move them as a group centered under My Purpose' }],
      tools: [updateShapeTool],
      llm,
      onToolCall: async (toolCall) => {
        toolCalls.push(toolCall)
        return { confirmed: true }
      },
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBe(3)
    expect(toolCalls).toHaveLength(1)
    expect(result.toolsUsed).toEqual(['update_shape'])
  })

  it('fails closed when corrective rounds still produce no mutation tool calls', async () => {
    let llmCalls = 0
    const events = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'add 10 sticky notes under each headline' }],
      tools: [updateShapeTool],
      llm: async ({ toolChoice, holdContent }) => {
        llmCalls += 1
        expect(holdContent).toBe(true)
        if (llmCalls > 1) {
          expect(toolChoice).toBe('required')
        }
        return { content: 'I will add the sticky notes now.', toolCalls: [] }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: (event) => events.push(event) },
      maxRounds: 5,
    })

    expect(llmCalls).toBe(3)
    expect(result.toolsUsed).toEqual([])
    expect(result.content).toContain("couldn't complete that canvas change")
    expect(events.some((event) => event.type === 'content' && event.content.includes("couldn't complete"))).toBe(true)
    expect(events.some((event) =>
      event.type === 'thinking' &&
      event.text.includes('No canvas edit came back yet')
    )).toBe(true)
  })

  it('treats indirect retry wording with sticky notes as a canvas mutation request', async () => {
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'not yet- shall we try again with all 40 sticky notes ask?' }],
      tools: [updateShapeTool],
      llm: async ({ toolChoice, holdContent }) => {
        llmCalls += 1
        expect(holdContent).toBe(true)
        if (llmCalls === 1) {
          expect(toolChoice).toBeUndefined()
          return { content: "I'll create all 40 sticky notes.", toolCalls: [] }
        }
        expect(toolChoice).toBe('required')
        return {
          content: '',
          toolCalls: [{
            id: 'create-1',
            name: 'create_shape',
            arguments: {
              type: 'note',
              position: { x: 100, y: 100 },
              props: { text: 'Purpose' },
            },
          }],
        }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBe(3)
    expect(result.toolsUsed).toEqual(['create_shape'])
  })

  it('keeps conversational ideation chat-first unless the user asks for canvas artifacts', async () => {
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Amanda and I are sitting at the Nobu hotel bar in London, talking about projects and creative ways of working with AI.' }],
      tools: [observeCanvasTool, updateShapeTool, executeCanvasProgramTool],
      llm: async ({ tools, holdContent, toolChoice, canvasIntent }) => {
        llmCalls += 1
        expect(canvasIntent).toBe('informational')
        expect(holdContent).toBe(true)
        expect(toolChoice).toBeUndefined()
        // Soft gate: mutation tools stay in the schema; the model is steered to
        // chat first by the intent instruction, not by tool removal.
        expect(tools.map(tool => tool.function.name)).toEqual(
          expect.arrayContaining(['observe_canvas', 'update_shape', 'execute_canvas_program'])
        )
        return { content: 'That sounds like a rich conversation. I would explore the learning-loop angle first before making artifacts.', toolCalls: [] }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBe(1)
    expect(result.toolsUsed).toEqual([])
  })

  it('classifies "talk me through … no board changes" as informational (A6-202 Bug 5)', () => {
    // Probe 09c exact phrasing — previously misclassified as `mutation` because
    // \blayout\b trips hasCanvasAction and the ideation override was gated on
    // !hasCanvasAction. Should now be informational via the conversational lock
    // (no board changes) AND the strong-ideation override (talk me through).
    expect(classifyCanvasIntent('Talk me through what is working in this layout in one or two sentences. No board changes.'))
      .toBe('informational')
  })

  it('classifies "no canvas changes" and "no <noun> changes" as conversational locks', () => {
    expect(classifyCanvasIntent('Walk me through the board — no canvas changes.'))
      .toBe('informational')
    expect(classifyCanvasIntent('Describe the layout — no column changes.'))
      .toBe('informational')
  })

  it('still classifies explicit mutation requests mentioning "layout" as mutation (lock does not over-broaden)', () => {
    // The lock must not swallow real mutation turns that happen to mention "layout".
    expect(classifyCanvasIntent('Tidy this layout into a column.')).toBe('mutation')
    expect(classifyCanvasIntent('Organize the notes into two columns.')).toBe('mutation')
  })

  it('lets strong ideation phrases ("talk me through") override hasCanvasAction', () => {
    // "talk me through this layout" is ideation even though "layout" trips the
    // action regex and "this" trips the target regex. Without the strong-ideation
    // override this would return mutation.
    expect(classifyCanvasIntent('Talk me through this layout.')).toBe('informational')
    expect(classifyCanvasIntent('Help me think through the wireframe.')).toBe('informational')
  })

  it('does not reprompt informational canvas questions into tool use', async () => {
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'can you describe these notes?' }],
      tools: [updateShapeTool],
      llm: async ({ holdContent }) => {
        llmCalls += 1
        expect(holdContent).toBe(true)
        return { content: 'They look like test notes.', toolCalls: [] }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBe(1)
    expect(result.toolsUsed).toEqual([])
  })

  it('holds content while read/perception tools are available', async () => {
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'can you take a look at this layout?' }],
      tools: [observeCanvasTool, readShapeContentTool],
      llm: async ({ holdContent }) => {
        llmCalls += 1
        expect(holdContent).toBe(true)
        return { content: 'It looks balanced overall.', toolCalls: [] }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBe(1)
    expect(result.content).toContain('balanced')
    expect(result.toolsUsed).toEqual([])
  })

  it('treats "where did you place them" as informational, not a mutation', async () => {
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'where did you place them?' }],
      tools: [updateShapeTool],
      llm: async ({ holdContent }) => {
        llmCalls += 1
        // Soft gate keeps update_shape in the schema, so content is buffered
        // (holdContent) — matching production, where read tools are always present.
        expect(holdContent).toBe(true)
        return { content: 'They are under MY PURPOSE.', toolCalls: [] }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBe(1)
    expect(result.content).toBe('They are under MY PURPOSE.')
    expect(result.toolsUsed).toEqual([])
  })

  it('does not force tools when raw user text says no tools are needed', async () => {
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'just talking - no tools needed' }],
      tools: [updateShapeTool],
      llm: async ({ holdContent, toolChoice }) => {
        llmCalls += 1
        expect(holdContent).toBe(false)
        expect(toolChoice).toBeUndefined()
        return { content: 'Got it — we can just talk.', toolCalls: [] }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBe(1)
    expect(result.content).toBe('Got it — we can just talk.')
    expect(result.toolsUsed).toEqual([])
  })

  it('classifies the raw user message instead of injected canvas context', async () => {
    let llmCalls = 0
    const contextualMessage = [
      '[SELECTED 2 SHAPES — "these", "them", "those" → the shapes below]',
      '  • note: "Idea" (id: note-1)',
      '[Act on the selection above when the user says "this" or similar — do not ask for clarification]',
      '',
      'just talking - no tools needed',
    ].join('\n')

    const result = await runAgentLoop({
      messages: [{ role: 'user', content: contextualMessage }],
      latestUserMessage: 'just talking - no tools needed',
      tools: [updateShapeTool],
      llm: async ({ holdContent, toolChoice }) => {
        llmCalls += 1
        expect(holdContent).toBe(false)
        expect(toolChoice).toBeUndefined()
        return { content: 'Understood — no canvas action.', toolCalls: [] }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBe(1)
    expect(result.content).toBe('Understood — no canvas action.')
    expect(result.toolsUsed).toEqual([])
  })

  it('keeps content mutation tools in the schema during ideation but does not use them', async () => {
    // Soft gate: ideation stays chat-first via instruction, not tool removal.
    // The tools remain available so a follow-up like "yes, make those notes"
    // does not hit a capability cliff, but the model answers without acting.
    let toolsOffered = null
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Amanda and I are talking about Pathstone. Help me think through questions to ask.' }],
      tools: [editShapeContentTool, updateShapeTool],
      llm: async ({ tools }) => {
        toolsOffered = tools.map((tool) => tool.function.name)
        return { content: 'Here are a few questions to explore.', toolCalls: [] }
      },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })

    expect(toolsOffered).toEqual(expect.arrayContaining(['edit_shape_content', 'update_shape']))
    expect(result.toolsUsed).toEqual([])
  })

  it('uses live selection to allow mutation tools for deictic edit requests', async () => {
    let llmCalls = 0
    await runAgentLoop({
      messages: [{ role: 'user', content: 'shorten this' }],
      latestUserMessage: 'shorten this',
      selectionContext: { count: 1, types: ['text'] },
      tools: [editShapeContentTool],
      llm: async ({ tools, canvasIntent }) => {
        llmCalls += 1
        expect(canvasIntent).toBe('mutation')
        expect(tools.map((tool) => tool.function.name)).toContain('edit_shape_content')
        return {
          content: '',
          toolCalls: [{ id: 'edit-2', name: 'edit_shape_content', arguments: { shapeId: 'text-1', content: 'Short' } }],
        }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })

    expect(llmCalls).toBe(1)
  })

  it('allows canvas tools for short confirmation turns without forcing tool choice', async () => {
    let llmCalls = 0
    await runAgentLoop({
      messages: [{ role: 'user', content: 'yes please' }],
      tools: [updateShapeTool],
      llm: async ({ tools, holdContent, canvasIntent }) => {
        llmCalls += 1
        expect(canvasIntent).toBe('confirmation')
        expect(holdContent).toBe(true)
        expect(tools.map((tool) => tool.function.name)).toContain('update_shape')
        return { content: 'On it.', toolCalls: [] }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })

    expect(llmCalls).toBe(1)
  })

  it('lets Em check her work after a change lands (2026-11-11 organize turn ended Blocked)', async () => {
    // Replays the failing turn's shape: change lands, the plan is updated,
    // then Em looks to check the layout and marks the step done.
    const changeBoardTool = { type: 'function', function: { name: 'change_board', parameters: { type: 'object', properties: {} } } }
    const manageTaskTool = { type: 'function', function: { name: 'manage_task', parameters: { type: 'object', properties: {} } } }
    const script = [
      { name: 'change_board', arguments: { changes: [{ op: 'arrange', ids: ['a', 'b'], layout: 'grid', columns: 4 }] } },
      { name: 'manage_task', arguments: { action: 'update', step: 2, status: 'done' } },
      { name: 'observe_canvas', arguments: {} },
      { name: 'manage_task', arguments: { action: 'update', step: 3, status: 'done' } },
    ]
    let call = 0
    let toldToStop = false
    const offeredAtCheckDone = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'help me re-organize the layout here and remove any duplicates' }],
      tools: [observeCanvasTool, changeBoardTool, manageTaskTool],
      llm: async ({ messages, tools }) => {
        toldToStop = toldToStop || messages.some((m) => m.role === 'user' && String(m.content).includes('Stop calling observe_canvas'))
        const step = script[call]
        if (step?.name === 'manage_task' && call === 3) offeredAtCheckDone.push(...tools.map((tool) => tool.function.name))
        call += 1
        if (!step) return { content: 'Arranged the images in a four-column grid and checked the layout.', toolCalls: [] }
        return { content: '', toolCalls: [{ id: `c-${call}`, ...step }] }
      },
      onToolCall: async ({ name }) => (name === 'change_board' ? { ok: true, confirmed: true, applied: 1 } : { ok: true }),
      sseWriter: { write: () => {} },
      maxRounds: 12,
    })

    expect(toldToStop).toBe(false)
    expect(offeredAtCheckDone).toContain('observe_canvas')
    expect(result.toolsUsed).toEqual(['change_board', 'manage_task', 'observe_canvas', 'manage_task'])
  })

  it('still stops a second look in a row after the check', async () => {
    const changeBoardTool = { type: 'function', function: { name: 'change_board', parameters: { type: 'object', properties: {} } } }
    let call = 0
    let toldToStop = false
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'tidy these into a grid' }],
      tools: [observeCanvasTool, changeBoardTool],
      llm: async ({ messages, tools }) => {
        toldToStop = toldToStop || messages.some((m) => m.role === 'user' && String(m.content).includes('Stop calling observe_canvas'))
        call += 1
        if (call === 1) return { content: '', toolCalls: [{ id: 'cb', name: 'change_board', arguments: { changes: [{ op: 'arrange', ids: ['a'] }] } }] }
        if (tools.some((tool) => tool.function.name === 'observe_canvas')) {
          return { content: '', toolCalls: [{ id: `o-${call}`, name: 'observe_canvas', arguments: {} }] }
        }
        return { content: 'Done.', toolCalls: [] }
      },
      onToolCall: async ({ name }) => (name === 'change_board' ? { ok: true, confirmed: true } : { ok: true }),
      sseWriter: { write: () => {} },
      maxRounds: 12,
    })
    expect(toldToStop).toBe(true)
    // The check, then the same look again (answered with a note), then asking
    // once more: that is the spin, and observe_canvas is pulled.
    expect(result.toolsUsed.filter((name) => name === 'observe_canvas')).toHaveLength(3)
  })

  // Lean Em reads the board with observe_canvas alone (read_shape_content folded
  // in). Taking it away blinded her, so only a look she already has is refused.
  it('lean: keeps observe_canvas in round 1, answers a re-read of the prompt scene with a note, and runs a scoped look', async () => {
    const changeBoardTool = { type: 'function', function: { name: 'change_board', parameters: { type: 'object', properties: {} } } }
    const ran = []
    const offeredFirst = []
    const offeredSecond = []
    let call = 0
    let repeatNote = null
    await runAgentLoop({
      messages: [{ role: 'user', content: 'move the plan doc next to the notes' }],
      tools: [observeCanvasTool, changeBoardTool],
      sceneContext: { summaryComplete: true },
      llm: async ({ messages, tools }) => {
        call += 1
        if (call === 1) {
          offeredFirst.push(...tools.map((tool) => tool.function.name))
          return { content: '', toolCalls: [{ id: 'o1', name: 'observe_canvas', arguments: {} }] }
        }
        if (call === 2) {
          offeredSecond.push(...tools.map((tool) => tool.function.name))
          repeatNote = messages.filter((m) => m.role === 'tool').map((m) => String(m.content)).join('\n')
          return { content: '', toolCalls: [{ id: 'o2', name: 'observe_canvas', arguments: { shapeIds: ['doc'] } }] }
        }
        return { content: 'The plan says ship Friday.', toolCalls: [] }
      },
      onToolCall: async (tc) => { ran.push([tc.name, tc.arguments]); return { items: [{ id: 'doc', content: 'Ship Friday' }] } },
      sseWriter: { write: () => {} },
      maxRounds: 6,
    })
    expect(offeredFirst).toContain('observe_canvas')
    // One re-read of the prompt's scene gets a note, not a blindfold.
    expect(offeredSecond).toContain('observe_canvas')
    expect(repeatNote).toMatch(/already have this look/)
    expect(ran).toEqual([['observe_canvas', { shapeIds: ['doc'] }]])
  })

  it('lean: different looks in a row all run (a page, then items in full)', async () => {
    const changeBoardTool = { type: 'function', function: { name: 'change_board', parameters: { type: 'object', properties: {} } } }
    const looks = [{ within: 'page-1' }, { shapeIds: ['a'] }, { shapeIds: ['a'], offset: 6000 }]
    const ran = []
    let call = 0
    let toldToStop = false
    await runAgentLoop({
      messages: [{ role: 'user', content: 'what does the long doc on page one say, word for word?' }],
      tools: [observeCanvasTool, changeBoardTool],
      llm: async ({ messages }) => {
        toldToStop = toldToStop || messages.some((m) => m.role === 'user' && String(m.content).includes('Stop calling observe_canvas'))
        const look = looks[call]
        call += 1
        if (!look) return { content: 'It says ship on Friday.', toolCalls: [] }
        return { content: '', toolCalls: [{ id: `o-${call}`, name: 'observe_canvas', arguments: look }] }
      },
      onToolCall: async (tc) => { ran.push(tc.arguments); return { items: [{ id: 'a', content: 'text' }] } },
      sseWriter: { write: () => {} },
      maxRounds: 8,
    })
    expect(toldToStop).toBe(false)
    expect(ran).toEqual(looks)
  })

  it('lean: asking again for a look after the repeat note is a spin, and observe_canvas is pulled', async () => {
    const changeBoardTool = { type: 'function', function: { name: 'change_board', parameters: { type: 'object', properties: {} } } }
    let call = 0
    let toldToStop = false
    let ran = 0
    await runAgentLoop({
      messages: [{ role: 'user', content: 'what does page one say?' }],
      tools: [observeCanvasTool, changeBoardTool],
      llm: async ({ messages, tools }) => {
        toldToStop = toldToStop || messages.some((m) => m.role === 'user' && String(m.content).includes('Stop calling observe_canvas'))
        call += 1
        if (tools.some((tool) => tool.function.name === 'observe_canvas') && call < 6) {
          return { content: '', toolCalls: [{ id: `o-${call}`, name: 'observe_canvas', arguments: { within: 'page-1' } }] }
        }
        return { content: 'Page one has the plan.', toolCalls: [] }
      },
      onToolCall: async () => { ran += 1; return { within: 'page-1', count: 1 } },
      sseWriter: { write: () => {} },
      maxRounds: 8,
    })
    expect(ran).toBe(1)
    expect(toldToStop).toBe(true)
  })

  it('lean: one id sent as a plain string is its own look, not the whole board', () => {
    expect(observeLookKey({ shapeIds: 'doc' })).toBe(observeLookKey({ shapeIds: ['doc'] }))
    expect(observeLookKey({ shapeIds: 'doc' })).not.toBe('board')
    expect(observeLookKey({})).toBe('board')
  })

  it('lean: a look that failed is not had, so asking again runs it', async () => {
    const changeBoardTool = { type: 'function', function: { name: 'change_board', parameters: { type: 'object', properties: {} } } }
    let call = 0
    let ran = 0
    await runAgentLoop({
      messages: [{ role: 'user', content: 'what does page one say?' }],
      tools: [observeCanvasTool, changeBoardTool],
      llm: async () => {
        call += 1
        if (call <= 2) return { content: '', toolCalls: [{ id: `o-${call}`, name: 'observe_canvas', arguments: { within: 'page-1' } }] }
        return { content: 'Page one has the plan.', toolCalls: [] }
      },
      onToolCall: async () => { ran += 1; return ran === 1 ? { error: 'No canvas state available' } : { within: 'page-1', count: 1 } },
      sseWriter: { write: () => {} },
      maxRounds: 6,
    })
    expect(ran).toBe(2)
  })

  it('lean: a landed change makes every look new again', async () => {
    const changeBoardTool = { type: 'function', function: { name: 'change_board', parameters: { type: 'object', properties: {} } } }
    const script = [
      { name: 'observe_canvas', arguments: { within: 'page-1' } },
      { name: 'change_board', arguments: { changes: [{ op: 'update', id: 'a' }] } },
      { name: 'observe_canvas', arguments: { within: 'page-1' } },
    ]
    const ran = []
    let call = 0
    await runAgentLoop({
      messages: [{ role: 'user', content: 'retitle page one, then check it' }],
      tools: [observeCanvasTool, changeBoardTool],
      llm: async () => {
        const step = script[call]
        call += 1
        if (!step) return { content: 'Retitled and checked.', toolCalls: [] }
        return { content: '', toolCalls: [{ id: `c-${call}`, ...step }] }
      },
      onToolCall: async (tc) => { ran.push(tc.name); return tc.name === 'change_board' ? { ok: true, confirmed: true, applied: 1 } : { within: 'page-1', count: 1 } },
      sseWriter: { write: () => {} },
      maxRounds: 8,
    })
    expect(ran).toEqual(['observe_canvas', 'change_board', 'observe_canvas'])
  })

  it.each(['I deleted them', 'What do you think of this flow?'])(
    'ends repeated board reads with an answer, not a forced edit: %s', async (userText) => {
      let calls = 0
      let finalToolChoice
      const result = await runAgentLoop({
        messages: [
          { role: 'assistant', content: 'The Mermaid diagram is on the board. The styled pages are not there.' },
          { role: 'user', content: userText },
        ],
        latestUserMessage: userText,
        tools: [readShapeContentTool, updateShapeTool],
        llm: async ({ tools, toolChoice }) => {
          calls++
          if (tools.some(tool => tool.function.name === 'read_shape_content')) {
            return { content: '', toolCalls: [{ id: `read-${calls}`, name: 'read_shape_content', arguments: { shapeId: 'diagram' } }] }
          }
          finalToolChoice = toolChoice
          return { content: 'Understood — you removed the pages. Let’s continue with the main-feed design.', toolCalls: [] }
        },
        onToolCall: async () => ({ text: 'Family-first flow' }),
        maxRounds: 10,
      })
      expect(result.content).toContain('Understood')
      expect(finalToolChoice).not.toBe('required')
      expect(result.toolsUsed).not.toContain('update_shape')
      expect(result.rounds).toBe(MAX_CANVAS_READ_WITHOUT_MUTATION + 1)
    },
  )
})

describe('runAgentLoop — soft gate (intent as hint, not tool authority)', () => {
  const updateShapeTool = {
    type: 'function',
    function: { name: 'update_shape', parameters: { type: 'object', properties: {} } },
  }
  const observeCanvasTool = {
    type: 'function',
    function: { name: 'observe_canvas', parameters: { type: 'object', properties: {} } },
  }
  const executeCanvasProgramTool = {
    type: 'function',
    function: { name: 'execute_canvas_program', parameters: { type: 'object', properties: {} } },
  }

  it('detects explicit conversational locks', () => {
    expect(isConversationalLock("don't change the canvas, just tell me what you think")).toBe(true)
    expect(isConversationalLock('just talking - no tools needed')).toBe(true)
    expect(isConversationalLock('Before changing anything, inspect this layout')).toBe(true)
    expect(isConversationalLock('do not modify the board')).toBe(true)
    // Ordinary informational / edit turns are NOT locks
    expect(isConversationalLock('can you describe these notes?')).toBe(false)
    expect(isConversationalLock('shorten this paragraph')).toBe(false)
    expect(isConversationalLock('')).toBe(false)
  })

  it('does not force tools on a soft informational turn even with mutation tools present', async () => {
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'what do you think of this direction overall?' }],
      tools: [observeCanvasTool, updateShapeTool, executeCanvasProgramTool],
      llm: async ({ toolChoice }) => {
        llmCalls += 1
        expect(toolChoice).toBeUndefined()
        return { content: 'It feels coherent — the theme carries through.', toolCalls: [] }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBe(1)
    expect(result.toolsUsed).toEqual([])
    expect(result.content).not.toContain("couldn't complete that canvas change")
  })
})

describe('runAgentLoop — round error messages', () => {
  it('reports OpenRouter credit-limit errors with actionable guidance', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'hello' }],
      tools: [],
      llm: async () => {
        throw new Error('OpenRouter API error 402: requested up to 65536 tokens, but can afford only 56875 due to monthly limit')
      },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain("OpenRouter key's credits or monthly limit")
    expect(result.content).not.toContain('processing that request')
  })

  it('reports timeout errors with retry guidance', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'hello' }],
      tools: [],
      llm: async () => { throw new Error('LLM round 1 timed out after 120000ms') },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain('timed out')
    expect(result.content).toContain('try again')
  })

  it('reports payload-too-large errors honestly', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'hello' }],
      tools: [],
      llm: async () => { throw new Error('request too large: context length exceeded') },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain('too large')
    expect(result.content).not.toContain('timed out')
  })

  it('reports network errors without claiming timeout', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'hello' }],
      tools: [],
      llm: async () => { throw new Error('fetch failed: network error') },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain("couldn't reach the model")
    expect(result.content).not.toContain('timed out')
  })

  it('tells first users a product name is not a model id', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'hello' }],
      tools: [],
      llm: async () => { throw new Error('Muse is not a valid model ID') },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain('Preferred model empty')
    expect(result.content).not.toContain('processing that request')
  })

  it('says when OpenRouter rejects the key', async () => {
    const err = new Error('User not found.')
    err.statusCode = 401
    err.name = 'UnauthorizedResponseError'
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      llm: async () => { throw err },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain('OpenRouter key was rejected')
    expect(result.content).toContain('Settings → Em')
    expect(result.content).not.toContain('processing that request')
  })

  it('says when the key is over its limit even if the message omits 402', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      llm: async () => { throw new Error('Key limit exceeded') },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain("OpenRouter key's credits or monthly limit")
    expect(result.content).toContain('billing limit')
    expect(result.content).not.toContain('processing that request')
  })

  it('says when the key is out of credit even if the message omits 402', async () => {
    const err = new Error('This request requires more credits, or fewer max_tokens.')
    err.statusCode = 402
    err.name = 'PaymentRequiredResponseError'
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      llm: async () => { throw err },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain("OpenRouter key's credits or monthly limit")
    expect(result.content).not.toContain('processing that request')
  })

  it('says when the model is unavailable', async () => {
    const err = new Error('No endpoints found for google/gemini-3.8-flash')
    err.statusCode = 404
    err.name = 'NotFoundResponseError'
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      llm: async () => { throw err },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain('model is unavailable')
    expect(result.content).toContain('404')
    expect(result.content).toContain('Preferred model empty')
    expect(result.content).not.toContain('processing that request')
  })

  it('explains a model HTTP 404 instead of a generic snag', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'hello' }],
      tools: [],
      llm: async () => { throw new Error('Model request failed (openrouter.ai, model Muse): HTTP 404') },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain('404')
    expect(result.content).toContain('Preferred model empty')
    expect(result.content).not.toContain('processing that request')
  })

  it('explains a provider 400 instead of echoing Provider returned error', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'capture one image' }],
      tools: [],
      llm: async () => { throw new Error('Provider returned error') },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain('HTTP 400')
    expect(result.content).toContain('still there')
    expect(result.content).not.toContain('Provider returned error')
  })

  it('reports a failed round to the caller so the turn is not logged as fine (A6-629)', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'restructure the document' }],
      tools: [],
      llm: async () => { throw Object.assign(new Error('Provider returned error sk-live-secret-key-value'), { statusCode: 400 }) },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.roundError).toMatchObject({ round: 1, status: 400 })
    expect(result.roundError.message).not.toContain('secret-key')
  })

  it('reports no round error when the turn finished', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'hello' }],
      tools: [],
      llm: async () => ({ content: 'Hi.', toolCalls: [] }),
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.roundError).toBeNull()
  })

  it("logs the provider's own reason for a failed round when it gave one", async () => {
    const err = Object.assign(new Error('Provider returned error'), {
      statusCode: 400,
      error: { message: 'Provider returned error', metadata: { raw: 'Request contains an invalid argument.' } },
    })
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'restructure the document' }],
      tools: [],
      llm: async () => { throw err },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.roundError.message).toContain('invalid argument')
  })

  it('does not blame pictures for a 400 on a request that had none (A6-629)', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'restructure the document' }],
      tools: [],
      llm: async () => { throw Object.assign(new Error('Provider returned error'), { statusCode: 400 }) },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain('HTTP 400')
    expect(result.content).not.toContain('pictures')
    expect(result.content).toContain('gave no reason')
  })

  it('names pictures for a 400 only when the request carried an image', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'what is this' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }],
      tools: [],
      llm: async () => { throw Object.assign(new Error('Provider returned error'), { statusCode: 400 }) },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain('pictures may have been')
  })

  it("passes on the provider's own reason for a 400", async () => {
    const err = Object.assign(new Error('Provider returned error'), {
      statusCode: 400,
      error: { message: 'Provider returned error', metadata: { raw: 'Function call is missing a thought_signature in functionCall parts.' } },
    })
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'restructure the document' }],
      tools: [],
      llm: async () => { throw err },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain('It said: Function call is missing a thought_signature')
    expect(result.content).not.toContain('pictures')
  })

  it("reads the provider's reason from the raw body when that is all there is", async () => {
    const { providerErrorDetail } = await import('./loop.js')
    const err = { statusCode: 400, body: JSON.stringify({ error: { message: 'Provider returned error', metadata: { raw: '{"error":{"message":"Request contains an invalid argument."}}' } } }) }
    expect(providerErrorDetail(err)).toContain('invalid argument')
    expect(providerErrorDetail({ body: JSON.stringify({ error: { message: 'Provider returned error' } }) })).toBe('')
    expect(providerErrorDetail({ error: { metadata: { raw: 'bad sk-live-secret-key-value' } } })).not.toContain('secret')
  })

  it('includes a short safe reason when the model error is unfamiliar', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'hello' }],
      tools: [],
      llm: async () => { throw new Error('provider said the image bytes were unacceptable sk-live-secret-key-value Bearer abc.def') },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content).toContain('processing that request')
    expect(result.content).toContain('image bytes were unacceptable')
    expect(result.content).not.toContain('sk-live')
    expect(result.content).not.toContain('abc.def')
  })
})

describe('runAgentLoop — thin harness (empowered profile)', () => {
  it('leaves an overlong praise reply and a follow-up offer as the model wrote them', async () => {
    const longPraise = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ')
    const events = []
    const result = await runAgentLoop({
      thinHarness: true,
      messages: [{ role: 'user', content: 'thanks — this is a nice layout!' }],
      tools: [],
      llm: async () => ({ content: longPraise, toolCalls: [] }),
      onToolCall: async () => ({}),
      sseWriter: { write: (event) => events.push(event) },
      maxRounds: 1,
    })
    expect(result.content).toBe(longPraise)
    expect(events.some((e) => e.type === 'content_set')).toBe(false)
    const praise = await runAgentLoop({
      thinHarness: true,
      messages: [{ role: 'user', content: 'NICE — this is exactly what I needed.' }],
      latestUserMessage: 'NICE — this is exactly what I needed.',
      tools: [],
      llm: async () => ({ content: "Glad it landed! What's next for the pilot?", toolCalls: [] }),
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(praise.content).toBe("Glad it landed! What's next for the pilot?")
  })
})

describe('runAgentLoop — lean trial', () => {
  it('skips keyword routing and word-cap instructions on what-do-you-think', async () => {
    let captured = null
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'ok - what do you think? kinda reads like a nothing burger.. yeah?' }],
      latestUserMessage: 'ok - what do you think? kinda reads like a nothing burger.. yeah?',
      tools: [],
      llm: async ({ messages }) => {
        captured = messages
        return { content: 'The brief is polite and empty. Cut the weather. Open with one Norway-specific observation.', toolCalls: [] }
      },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })

    expect(result.intentTelemetry).toMatchObject({
      mode: 'open',
      classifiedIntent: 'unclassified',
      hardNoMutationTools: false,
      operatingMode: 'fast',
    })
    const instruction = captured.find((message) => (
      message.role === 'system' && String(message.content).includes('User-facing reply style')
    ))?.content || ''
    expect(instruction).toContain('User-facing reply style')
    expect(instruction).not.toContain('Length caps')
    expect(instruction).not.toContain('Never only agree')
    expect(instruction).not.toContain('the core tension')
    expect(instruction).not.toMatch(/hint/i)
  })

  it('does not mechanically trim a long praise reply', async () => {
    const longPraise = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ')
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'thanks — this is a nice layout!' }],
      latestUserMessage: 'thanks — this is a nice layout!',
      tools: [],
      llm: async () => ({ content: longPraise, toolCalls: [] }),
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
    expect(result.content.split(/\s+/).filter(Boolean).length).toBe(80)
  })

  it('does not force a place() when lean is answering an alignment ask', async () => {
    const createTool = {
      type: 'function',
      function: { name: 'create_shape', parameters: { type: 'object', properties: {} } },
    }
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{
        role: 'user',
        content: 'Any gaps? Should we add to this board or dive into how to make it a demo? What do you think?',
      }],
      latestUserMessage: 'Any gaps? Should we add to this board or dive into how to make it a demo? What do you think?',
      tools: [createTool],
      llm: async () => {
        llmCalls += 1
        return {
          content: "I'm going to look for the missing bridge. Don't add a lot more to the board — prove one demo-risk question in chat first.",
          toolCalls: [],
        }
      },
      onToolCall: async () => ({ id: 'forced' }),
      sseWriter: { write: () => {} },
      maxRounds: 3,
    })
    expect(llmCalls).toBe(1)
    expect(result.toolsUsed).toEqual([])
    expect(result.content).toContain('missing bridge')
    expect(result.intentTelemetry.forcedRetries).toBe(0)
  })

  it('does not turn quoted semantic examples in advice into a canvas mutation', async () => {
    const placeTool = {
      type: 'function',
      function: { name: 'place', parameters: { type: 'object', properties: {} } },
    }
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{
        role: 'user',
        content: 'What should I bring with me when I start an ambient feature that describes relationships between shapes?',
      }],
      latestUserMessage: 'What should I bring with me when I start an ambient feature that describes relationships between shapes?',
      tools: [placeTool],
      llm: async () => {
        llmCalls += 1
        return {
          content: 'Make the interpretation traceable: “I inferred this because the notes are aligned, nearby, and share color.”',
          toolCalls: [],
        }
      },
      onToolCall: async () => ({ id: 'forced' }),
      sseWriter: { write: () => {} },
      maxRounds: 3,
    })
    expect(llmCalls).toBe(1)
    expect(result.toolsUsed).toEqual([])
    expect(result.intentTelemetry.forcedRetries).toBe(0)
  })
})

describe('runAgentLoop — consequential action runtime policy', () => {
  it('accepts one concise human checkpoint when every required image read fails', async () => {
    const originalPolicy = process.env.MUSE_CONSEQUENTIAL_POLICY
    process.env.MUSE_CONSEQUENTIAL_POLICY = 'frontier'
    let llmRound = 0
    try {
      const result = await runAgentLoop({
        messages: [{ role: 'user', content: 'Make a returned appreciation card similar to this using these two real family photos.' }],
        latestUserMessage: 'Make a returned appreciation card similar to this using these two real family photos.',
        selectionContext: {
          count: 2,
          types: ['image', 'image'],
          ids: ['person-a', 'person-b'],
        },
        tools: [
          { type: 'function', function: { name: 'glance', parameters: { type: 'object', properties: {} } } },
          { type: 'function', function: { name: 'create_shape', parameters: { type: 'object', properties: {} } } },
        ],
        llm: async () => {
          llmRound++
          if (llmRound === 1) {
            return {
              content: '',
              toolCalls: ['person-a', 'person-b'].map((shapeId, index) => ({
                id: `read-${index}`,
                name: 'glance',
                arguments: { target: 'shapeIds', shapeIds: [shapeId] },
              })),
            }
          }
          return {
            content: "The selected tiles have no usable image data. I haven't created anything yet; please re-upload the two real photos.",
            toolCalls: [],
          }
        },
        onToolCall: async () => ({ error: 'Image source is unavailable' }),
        sseWriter: { write: () => {} },
        maxRounds: 4,
      })

      expect(llmRound).toBe(2)
      expect(result.content).toContain('please re-upload')
      expect(result.intentTelemetry.forcedRetries).toBe(0)
      expect(result.intentTelemetry.capabilityPrimaryDraftSucceeded).toBe(false)
      expect(result.intentTelemetry.mutated).toBe(false)
    } finally {
      if (originalPolicy === undefined) delete process.env.MUSE_CONSEQUENTIAL_POLICY
      else process.env.MUSE_CONSEQUENTIAL_POLICY = originalPolicy
    }
  })
})

describe('runAgentLoop — deterministic load_skill routing (A6-222)', () => {
  const loadSkillTool = {
    type: 'function',
    function: { name: 'load_skill', parameters: { type: 'object', properties: { skill_id: { type: 'string' } } } },
  }
  const updateShapeTool = {
    type: 'function',
    function: { name: 'update_shape', parameters: { type: 'object', properties: { id: { type: 'string' } } } },
  }

  it('loads an available high-confidence skill before the model can improvise with another tool', async () => {
    const calls = []
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'lay this out as a magazine-style three-column page' }],
      tools: [loadSkillTool, updateShapeTool],
      latestUserMessage: 'lay this out as a magazine-style three-column page',
      availableSkillIds: ['compose-layout'],
      llm: async ({ messages, tools }) => {
        llmCalls += 1
        if (llmCalls === 1) {
          const loaded = messages.some((message) =>
            message.role === 'tool' && String(message.content).includes('Grid instructions')
          )
          expect(loaded).toBe(true)
          expect(tools.some((tool) => tool.function?.name === 'skill_companion')).toBe(true)
          return {
            content: '',
            toolCalls: [{ id: 'u1', name: 'update_shape', arguments: { id: 'shape:1' } }],
          }
        }
        return { content: 'Arranged.', toolCalls: [] }
      },
      onToolCall: async (tc) => {
        calls.push(tc.name)
        if (tc.name === 'load_skill') {
          return {
            skill_id: 'compose-layout',
            instructions: 'Grid instructions',
            companionTools: [{
              type: 'function',
              function: { name: 'skill_companion', parameters: { type: 'object', properties: {} } },
            }],
          }
        }
        return { success: true }
      },
      sseWriter: { write: () => {} },
      maxRounds: 3,
    })

    expect(calls).toEqual(['load_skill', 'update_shape'])
    expect(result.toolsUsed).toEqual(['load_skill', 'update_shape'])
    expect(result.intentTelemetry.forcedSkillLoads).toEqual(['compose-layout'])
    expect(result.intentTelemetry.skillLoads).toEqual([{ id: 'compose-layout', by: 'runtime' }])
  })

  it('records a skill the model picked itself, and keeps user skill names out', async () => {
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Pull out the decisions from this call' }],
      tools: [loadSkillTool, updateShapeTool],
      latestUserMessage: 'Pull out the decisions from this call',
      availableSkillIds: ['meeting-notes'],
      llm: async () => {
        llmCalls += 1
        if (llmCalls === 1) {
          return {
            content: '',
            toolCalls: [
              { id: 'ls1', name: 'load_skill', arguments: { skill_id: 'meeting-notes' } },
              { id: 'ls2', name: 'load_skill', arguments: { skill_id: 'my-private-notes' } },
            ],
          }
        }
        return { content: 'Here are the decisions.', toolCalls: [] }
      },
      onToolCall: async (tc) => ({ skill_id: tc.arguments.skill_id, instructions: 'Steps' }),
      sseWriter: { write: () => {} },
      maxRounds: 3,
    })

    expect(result.intentTelemetry.forcedSkillLoads).toEqual([])
    expect(result.intentTelemetry.skillLoads).toEqual([
      { id: 'meeting-notes', by: 'model' },
      { id: 'user', by: 'model' },
    ])
  })

  it('does not preload a skill that is not visible to the account', async () => {
    const calls = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'lay this out as a magazine-style three-column page' }],
      tools: [loadSkillTool, updateShapeTool],
      latestUserMessage: 'lay this out as a magazine-style three-column page',
      availableSkillIds: ['meeting-notes'],
      llm: async () => ({ content: 'Which items should I organize?', toolCalls: [] }),
      onToolCall: async (tc) => {
        calls.push(tc.name)
        return { success: true }
      },
      sseWriter: { write: () => {} },
      maxRounds: 2,
    })

    expect(calls).toEqual([])
    expect(result.intentTelemetry.forcedSkillLoads).toEqual([])
  })

  it('does not preload gated formation skills when unavailable to the account', async () => {
    const calls = []
    const result = await runAgentLoop({
      messages: [{
        role: 'user',
        content: "I feel like I don't have many options. People like me don't really become anything.",
      }],
      tools: [loadSkillTool, updateShapeTool],
      latestUserMessage:
        "I feel like I don't have many options. People like me don't really become anything.",
      availableSkillIds: ['compose-layout', 'pathways'],
      llm: async () => ({ content: 'Tell me more about what feels closed off.', toolCalls: [] }),
      onToolCall: async (tc) => {
        calls.push(tc.name)
        return { success: true }
      },
      sseWriter: { write: () => {} },
      maxRounds: 2,
    })

    expect(calls).toEqual([])
    expect(result.intentTelemetry.forcedSkillLoads).toEqual([])
  })

  it('allows soft retry when deterministic preload fails', async () => {
    let llmCalls = 0
    const calls = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'lay this out as a magazine-style three-column page' }],
      tools: [loadSkillTool, updateShapeTool],
      latestUserMessage: 'lay this out as a magazine-style three-column page',
      availableSkillIds: ['compose-layout'],
      llm: async ({ toolChoice }) => {
        llmCalls += 1
        if (llmCalls === 1) {
          return { content: 'Done — arranged into a grid.', toolCalls: [] }
        }
        if (llmCalls === 2) {
          expect(toolChoice).toBe('required')
          return {
            content: '',
            toolCalls: [{ id: 'ls1', name: 'load_skill', arguments: { skill_id: 'compose-layout' } }],
          }
        }
        return { content: 'Following the skill now.', toolCalls: [] }
      },
      onToolCall: async (tc) => {
        calls.push(tc.name)
        if (tc.name === 'load_skill' && calls.filter((n) => n === 'load_skill').length === 1) {
          return { error: 'PATHWAYS_DEMO_REQUIRED' }
        }
        return {
          skill_id: 'compose-layout',
          instructions: '## Grid\nUse update_shape layout',
        }
      },
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(calls[0]).toBe('load_skill')
    expect(calls).toContain('load_skill')
    expect(calls.filter((n) => n === 'load_skill').length).toBeGreaterThanOrEqual(2)
    expect(result.intentTelemetry.forcedSkillLoads).toEqual([])
    // The failed preload is not a load; the one after the correction is a nudge.
    expect(result.intentTelemetry.skillLoads).toEqual([{ id: 'compose-layout', by: 'nudge' }])
    expect(result.toolsUsed).toContain('load_skill')
  })

  it('preloads a user-authored skill when its name appears (A6-370)', async () => {
    const calls = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'I need some generative thinking on this problem' }],
      tools: [loadSkillTool, updateShapeTool],
      latestUserMessage: 'I need some generative thinking on this problem',
      availableSkillIds: ['compose-layout'],
      userRoutingSkills: [{
        id: 'generative-thinking',
        name: 'generative thinking',
        phrases: ['looking for connections'],
        source: 'user',
      }],
      llm: async () => ({ content: 'Here is a spark.', toolCalls: [] }),
      onToolCall: async (tc) => {
        calls.push(tc.name)
        if (tc.name === 'load_skill') {
          expect(tc.arguments.skill_id).toBe('generative-thinking')
          return { skill_id: 'generative-thinking', instructions: 'Think generatively.' }
        }
        return { success: true }
      },
      sseWriter: { write: () => {} },
      maxRounds: 2,
    })

    expect(calls).toEqual(['load_skill'])
    expect(result.intentTelemetry.forcedSkillLoads).toEqual(['generative-thinking'])
  })

  it('does not preload a user skill on unrelated chat (A6-370)', async () => {
    const calls = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'what is the capital of France?' }],
      tools: [loadSkillTool, updateShapeTool],
      latestUserMessage: 'what is the capital of France?',
      availableSkillIds: ['compose-layout'],
      userRoutingSkills: [{
        id: 'generative-thinking',
        name: 'generative thinking',
        phrases: ['looking for connections'],
        source: 'user',
      }],
      llm: async () => ({ content: 'Paris.', toolCalls: [] }),
      onToolCall: async (tc) => {
        calls.push(tc.name)
        return { success: true }
      },
      sseWriter: { write: () => {} },
      maxRounds: 2,
    })

    expect(calls).toEqual([])
    expect(result.intentTelemetry.forcedSkillLoads).toEqual([])
  })

  it('built-in preload is unchanged when userRoutingSkills is empty (A6-370)', async () => {
    const calls = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'lay this out as a magazine-style three-column page' }],
      tools: [loadSkillTool, updateShapeTool],
      latestUserMessage: 'lay this out as a magazine-style three-column page',
      availableSkillIds: ['compose-layout'],
      userRoutingSkills: [],
      llm: async () => ({ content: 'Arranged.', toolCalls: [] }),
      onToolCall: async (tc) => {
        calls.push(tc.name)
        if (tc.name === 'load_skill') {
          return { skill_id: 'compose-layout', instructions: 'Grid.' }
        }
        return { success: true }
      },
      sseWriter: { write: () => {} },
      maxRounds: 2,
    })

    expect(calls).toEqual(['load_skill'])
    expect(result.intentTelemetry.forcedSkillLoads).toEqual(['compose-layout'])
  })
})

describe('runAgentLoop — soft load_skill retry (A6-217)', () => {
  const loadSkillTool = {
    type: 'function',
    function: { name: 'load_skill', parameters: { type: 'object', properties: { skill_id: { type: 'string' } } } },
  }
  const webSearchTool = {
    type: 'function',
    function: { name: 'web_search', parameters: { type: 'object', properties: {} } },
  }

  it('retries once when a clear skill trigger is answered without load_skill', async () => {
    let llmCalls = 0
    const toolChoices = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'lay this out as a magazine-style three-column page' }],
      tools: [loadSkillTool, webSearchTool],
      latestUserMessage: 'lay this out as a magazine-style three-column page',
      llm: async ({ toolChoice }) => {
        llmCalls += 1
        toolChoices.push(toolChoice)
        if (llmCalls === 1) {
          return {
            content: 'Done — arranged into a grid.',
            toolCalls: [],
          }
        }
        if (llmCalls === 2) {
          return {
            content: '',
            toolCalls: [{ id: 'ls1', name: 'load_skill', arguments: { skill_id: 'compose-layout' } }],
          }
        }
        return { content: 'Following the compose-layout skill now.', toolCalls: [] }
      },
      onToolCall: async () => ({
        skill_id: 'compose-layout',
        instructions: '## Grid\nUse update_shape layout',
      }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBeGreaterThanOrEqual(2)
    expect(toolChoices[1]).toBe('required')
    expect(result.toolsUsed).toContain('load_skill')
  })

  it('prefers load_skill retry over mutation retry when mutation tools are present (A6-217)', async () => {
    const updateShapeTool = {
      type: 'function',
      function: {
        name: 'update_shape',
        parameters: { type: 'object', properties: { id: { type: 'string' } } },
      },
    }
    let llmCalls = 0
    const userCorrections = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'lay this out as a magazine-style three-column page' }],
      tools: [loadSkillTool, updateShapeTool],
      latestUserMessage: 'lay this out as a magazine-style three-column page',
      llm: async ({ messages }) => {
        llmCalls += 1
        const lastUser = [...messages].reverse().find((m) => m.role === 'user')
        if (typeof lastUser?.content === 'string' && lastUser.content.includes('System correction')) {
          userCorrections.push(lastUser.content)
        }
        if (llmCalls === 1) {
          // Phantom completion — trips indicatesUnfulfilledCanvasIntent AND skill match.
          return { content: 'Done — arranged into a grid.', toolCalls: [] }
        }
        if (llmCalls === 2) {
          return {
            content: '',
            toolCalls: [{ id: 'ls1', name: 'load_skill', arguments: { skill_id: 'compose-layout' } }],
          }
        }
        return {
          content: '',
          toolCalls: [{ id: 'u1', name: 'update_shape', arguments: { id: 'shape:1' } }],
        }
      },
      onToolCall: async (name) => {
        if (name === 'load_skill') {
          return {
            skill_id: 'compose-layout',
            instructions: '## Grid\nUse update_shape layout',
          }
        }
        return { ok: true }
      },
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBeGreaterThanOrEqual(2)
    expect(userCorrections[0] || '').toContain('load_skill')
    expect(userCorrections[0] || '').toContain('compose-layout')
    expect(userCorrections[0] || '').not.toContain('Only canvas tool calls change the board')
    expect(result.toolsUsed).toContain('load_skill')
  })

  it('does not retry load_skill for trivia that is not a skill match', async () => {
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'what is the capital of France?' }],
      tools: [loadSkillTool, webSearchTool],
      latestUserMessage: 'what is the capital of France?',
      llm: async () => {
        llmCalls += 1
        return { content: 'Paris.', toolCalls: [] }
      },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 3,
    })

    expect(llmCalls).toBe(1)
    expect(result.toolsUsed).toEqual([])
    expect(result.content).toContain('Paris')
  })
})

describe('runAgentLoop — canvas mutation lane (A6-302)', () => {
  it('serializes a same-round 27-move batch with concurrency 1 and 27/27 acks', async () => {
    const moves = Array.from({ length: 27 }, (_, i) => ({
      id: `m-${i}`,
      name: 'update_shape',
      arguments: { id: `img-${i}`, props: { x: i * 10, y: i * 20 } },
    }))
    const probe = { mutationActive: 0, maxMutationConcurrency: 0 }
    let inFlight = 0
    let maxInFlight = 0
    let acks = 0
    let llmCalls = 0

    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'cluster these sketches into four groups' }],
      tools: [],
      latestUserMessage: 'cluster these sketches into four groups',
      mutationLaneProbe: probe,
      llm: async () => {
        llmCalls += 1
        if (llmCalls === 1) {
          return { content: '', toolCalls: moves }
        }
        return { content: 'Clustered.', toolCalls: [] }
      },
      onToolCall: async () => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 3))
        inFlight -= 1
        acks += 1
        return { confirmed: true }
      },
      sseWriter: { write: () => {} },
      maxRounds: 4,
    })

    expect(acks).toBe(27)
    expect(maxInFlight).toBe(1)
    expect(probe.maxMutationConcurrency).toBe(1)
    expect(result.toolsUsed.filter((name) => name === 'update_shape')).toHaveLength(27)
    expect(result.toolResults.filter((entry) => entry.success)).toHaveLength(27)
  })

  it('coalesces a large point-move storm through the provided batch callback', async () => {
    const moves = Array.from({ length: 12 }, (_, i) => ({
      id: `m-${i}`,
      name: 'update_shape',
      arguments: { id: `img-${i}`, props: { x: 100 + i, y: 200 + i } },
    }))
    let llmCalls = 0
    let coalesceCalls = 0
    let executeCalls = 0

    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'move all sketches into clusters' }],
      tools: [],
      latestUserMessage: 'move all sketches into clusters',
      llm: async () => {
        llmCalls += 1
        if (llmCalls === 1) return { content: '', toolCalls: moves }
        return { content: 'Done.', toolCalls: [] }
      },
      onToolCall: async () => {
        executeCalls += 1
        return { confirmed: true }
      },
      coalescePointMoves: async (storm) => {
        coalesceCalls += 1
        const map = new Map()
        for (const move of storm) {
          map.set(move.tc.id, { updated: move.id, confirmed: true, coalesced: true })
        }
        return map
      },
      sseWriter: { write: () => {} },
      maxRounds: 4,
    })

    expect(coalesceCalls).toBe(1)
    expect(executeCalls).toBe(0)
    expect(result.toolResults).toHaveLength(12)
    expect(result.toolResults.every((entry) => entry.success)).toBe(true)
  })
})

describe('talk idioms without Jev', () => {
  const tools = [
    { type: 'function', function: { name: 'create_shape', parameters: { type: 'object', properties: {} } } },
  ]

  async function run(text, reply) {
    const choices = []
    await runAgentLoop({
      messages: [{ role: 'user', content: text }],
      latestUserMessage: text,
      tools,
      maxRounds: 3,
      onToolCall: async () => ({ ok: true }),
      sseWriter: { write: () => {} },
      llm: async ({ toolChoice }) => {
        choices.push(toolChoice || 'auto')
        if (toolChoice === 'required') return { content: '', toolCalls: [{ id: 'c1', name: 'create_shape', arguments: {} }] }
        return { content: choices.length === 1 ? reply : 'Done thinking.', toolCalls: [] }
      },
    })
    return choices
  }

  it('does not force board tools for a memory idiom on a chat turn', async () => {
    const choices = await run(
      'My son Elias is 19 and just started studying engineering.',
      "That's lovely. I'll make sure to remember that Elias is studying engineering.",
    )
    expect(choices).toEqual(['auto'])
  })

  it('does not force board tools when Em thinks out loud on a question', async () => {
    const choices = await run(
      'Is the posture framework too complicated?',
      'Let me be honest: four postures is a lot for a first session. Two would carry most of the value.',
    )
    expect(choices).toEqual(['auto'])
  })

  it('still forces a tool when the user asked for a board change and Em stalls', async () => {
    const choices = await run(
      'move these notes into two columns',
      'Let me think about the best layout for these.',
    )
    expect(choices).toContain('required')
  })
})

describe('forced rounds carry only the tools their reason needs', () => {
  const tool = (name) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } })

  it('sends board tools only when forcing a stalled board change', async () => {
    const seen = []
    await runAgentLoop({
      messages: [{ role: 'user', content: 'number the notes 3 to 6' }],
      latestUserMessage: 'number the notes 3 to 6',
      tools: ['memory', 'web_search', 'create_shape', 'edit_shape_content', 'observe_canvas', 'recall_memory'].map(tool),
      maxRounds: 3,
      onToolCall: async () => ({ ok: true }),
      sseWriter: { write: () => {} },
      llm: async ({ tools, toolChoice }) => {
        seen.push({ toolChoice: toolChoice || 'auto', names: tools.map((t) => t.function.name) })
        if (toolChoice === 'required') return { content: '', toolCalls: [{ id: 'e1', name: 'edit_shape_content', arguments: {} }] }
        return { content: seen.length === 1 ? "I'll update the remaining notes now." : 'Numbered 3 to 6.', toolCalls: [] }
      },
    })
    const forced = seen.find((round) => round.toolChoice === 'required')
    expect(forced).toBeDefined()
    expect(forced.names.sort()).toEqual(['create_shape', 'edit_shape_content', 'observe_canvas'])
    expect(seen[0].names).toContain('web_search')
  })

  it('sends board read tools only when checking an unverified claim about the board', async () => {
    const seen = []
    await runAgentLoop({
      messages: [{ role: 'user', content: 'is my pricing note still around?' }],
      latestUserMessage: 'is my pricing note still around?',
      tools: ['memory', 'web_search', 'create_shape', 'observe_canvas', 'read_shape_content'].map(tool),
      maxRounds: 3,
      onToolCall: async () => ({ shapes: [{ id: 'p1', type: 'note', text: 'Pricing thoughts' }] }),
      sseWriter: { write: () => {} },
      llm: async ({ tools, toolChoice }) => {
        seen.push({ toolChoice: toolChoice || 'auto', names: tools.map((t) => t.function.name) })
        if (toolChoice === 'required') return { content: '', toolCalls: [{ id: 'o1', name: 'observe_canvas', arguments: {} }] }
        return { content: seen.length === 1 ? 'Yes, the Pricing thoughts note is still there on the board.' : 'It is there, top left.', toolCalls: [] }
      },
    })
    const forced = seen.find((round) => round.toolChoice === 'required')
    expect(forced).toBeDefined()
    expect(forced.names.sort()).toEqual(['observe_canvas', 'read_shape_content'])
  })

  it('sends board change tools only when breaking a read loop', async () => {
    const seen = []
    let reads = 0
    await runAgentLoop({
      messages: [{ role: 'user', content: 'tidy up the notes into two columns' }],
      latestUserMessage: 'tidy up the notes into two columns',
      tools: ['memory', 'web_search', 'create_shape', 'update_shape', 'observe_canvas', 'read_shape_content'].map(tool),
      maxRounds: 10,
      onToolCall: async () => ({ ok: true, text: 'note' }),
      sseWriter: { write: () => {} },
      llm: async ({ tools, toolChoice }) => {
        seen.push({ toolChoice: toolChoice || 'auto', names: tools.map((t) => t.function.name) })
        if (toolChoice === 'required') return { content: '', toolCalls: [{ id: 'u1', name: 'update_shape', arguments: {} }] }
        if (reads < MAX_CANVAS_READ_WITHOUT_MUTATION + 1) {
          reads += 1
          return { content: '', toolCalls: [{ id: `r${reads}`, name: 'read_shape_content', arguments: {} }] }
        }
        return { content: 'Done.', toolCalls: [] }
      },
    })
    const forced = seen.find((round) => round.toolChoice === 'required')
    expect(forced).toBeDefined()
    expect(forced.names.sort()).toEqual(['create_shape', 'update_shape'])
  })
})

describe('Stop signal', () => {
  const tools = [{ type: 'function', function: { name: 'web_search', description: 'search', parameters: { type: 'object', properties: {} } } }]
  const loopingLlm = (onCall) => async () => {
    onCall()
    return { content: '', toolCalls: [{ id: `t${Math.random()}`, name: 'web_search', arguments: { query: 'more' } }] }
  }

  it('runs no further model round or tool call after Stop', async () => {
    const controller = new AbortController()
    let llmCalls = 0
    let toolCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Look up three things.' }],
      latestUserMessage: 'Look up three things.',
      tools,
      llm: loopingLlm(() => { llmCalls += 1 }),
      onToolCall: async () => {
        toolCalls += 1
        if (toolCalls === 2) controller.abort()
        return { results: [] }
      },
      sseWriter: { write: () => {} },
      maxRounds: 10,
      signal: controller.signal,
    })
    expect(result.aborted).toBe(true)
    expect(llmCalls).toBe(2)
    expect(toolCalls).toBe(2)
  })

  it('stops a model round that is still answering', async () => {
    const controller = new AbortController()
    let toolCalls = 0
    const pending = runAgentLoop({
      messages: [{ role: 'user', content: 'Look up three things.' }],
      latestUserMessage: 'Look up three things.',
      tools,
      llm: () => new Promise(() => {}),
      onToolCall: async () => { toolCalls += 1; return {} },
      sseWriter: { write: () => {} },
      maxRounds: 10,
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 20)
    const result = await pending
    expect(result.aborted).toBe(true)
    expect(result.rounds).toBe(1)
    expect(toolCalls).toBe(0)
  })

  it('adds a note from onRoundStart before the model call', async () => {
    const seen = []
    await runAgentLoop({
      messages: [{ role: 'user', content: 'hi' }],
      latestUserMessage: 'hi',
      tools: [],
      llm: async ({ messages }) => {
        seen.push(messages.map((m) => m.content).join('\n'))
        return { content: 'Hello.', toolCalls: [] }
      },
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 2,
      onRoundStart: ({ round }) => (round === 1 ? 'Task update from the person: step 2 skipped.' : null),
    })
    expect(seen[0]).toContain('Task update from the person: step 2 skipped.')
  })
})

describe('runAgentLoop — missing Playwright Chromium', () => {
  it('shows the install sentence and does not ask the model for another browser', async () => {
    const events = []
    let rounds = 0
    const sentence = "Playwright's Chromium is not installed. Run `npx playwright install chromium`, then try the capture again."
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Capture https://example.com onto this board.' }],
      latestUserMessage: 'Capture https://example.com onto this board.',
      tools: [{ type: 'function', function: { name: 'capture_page', parameters: { type: 'object', properties: {} } } }],
      llm: async () => {
        rounds += 1
        if (rounds > 1) throw new Error('the turn should stop after the missing browser')
        return {
          content: '',
          toolCalls: [{ id: 'cap-1', name: 'capture_page', arguments: { urls: ['https://example.com'] } }],
        }
      },
      onToolCall: async () => ({ error: sentence, code: 'CHROMIUM_MISSING' }),
      sseWriter: { write: (event) => events.push(event) },
      maxRounds: 4,
    })
    expect(rounds).toBe(1)
    expect(result.content).toBe(sentence)
    expect(events.some((event) => event.type === 'content' && event.content === sentence)).toBe(true)
  })
})

describe('a provider that cannot serve a forced round (A6 forget-memory turn)', () => {
  const tool = (name) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } })
  const tooManyStates = () => Object.assign(new Error('Provider returned error'), {
    statusCode: 400,
    error: { message: 'Provider returned error', metadata: { raw: '{ "error": { "code": 400, "message": "The specified schema produces a constraint that has too many states for serving." } }' } },
  })

  it('sends the forced round again as a normal round instead of failing the turn', async () => {
    const seen = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'number the notes 3 to 6' }],
      latestUserMessage: 'number the notes 3 to 6',
      tools: ['create_shape', 'edit_shape_content', 'observe_canvas'].map(tool),
      maxRounds: 4,
      onToolCall: async () => ({ ok: true }),
      sseWriter: { write: () => {} },
      llm: async ({ toolChoice }) => {
        seen.push(toolChoice || 'auto')
        if (toolChoice === 'required') throw tooManyStates()
        if (seen.length === 1) return { content: "I'll update the remaining notes now.", toolCalls: [] }
        return { content: '', toolCalls: [{ id: 'e1', name: 'edit_shape_content', arguments: {} }] }
      },
    })
    expect(seen.slice(0, 3)).toEqual(['auto', 'required', 'auto'])
    expect(result.content).not.toContain('too many states')
    expect(result.content).not.toContain('HTTP 400')
  })

  it('never shows the provider JSON, and says what landed before the failure', async () => {
    let calls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'remember that my team is Falcon' }],
      latestUserMessage: 'remember that my team is Falcon',
      tools: [tool('memory')],
      maxRounds: 3,
      onToolCall: async () => ({ saved: true }),
      sseWriter: { write: () => {} },
      llm: async () => {
        calls += 1
        if (calls === 1) return { content: '', toolCalls: [{ id: 'm1', name: 'memory', arguments: { action: 'save', content: 'Team is Falcon', type: 'identity' } }] }
        throw tooManyStates()
      },
    })
    expect(result.content).toContain('HTTP 400')
    expect(result.content).not.toMatch(/[{}]/)
    expect(result.content).not.toContain('too many states')
    expect(result.content).toContain('What I saved to memory is saved.')
  })

  it('says a removed memory is removed', async () => {
    const { whatLandedNote } = await import('./loop.js')
    const forgot = [{ name: 'memory', args: { action: 'forget', query: 'team' }, result: { removed: 1 }, success: true }]
    expect(whatLandedNote(['memory'], forgot)).toBe(' What I removed from memory is removed.')
    expect(whatLandedNote([], [])).toBe('')
  })
})

describe('maxRounds wrap-up prevents blank replies', () => {
  const tool = (name) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } })

  it('runs one prose-only wrap-up call with tools: [] when hitting maxRounds on a tool round', async () => {
    const seen = []
    const events = []
    let calls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Place a sticky note and check it.' }],
      latestUserMessage: 'Place a sticky note and check it.',
      tools: [tool('change_board'), tool('glance')],
      maxRounds: 2,
      onToolCall: async (tc) => (tc.name === 'change_board' ? { confirmed: true, requested: 1, applied: 1, createdIds: ['n1'] } : { key: '[glance g1]' }),
      sseWriter: { write: (event) => events.push(event) },
      llm: async ({ tools, holdContent }) => {
        calls += 1
        seen.push({ toolCount: tools.length, holdContent })
        if (calls === 1) return { content: '', toolCalls: [{ id: 'c1', name: 'change_board', arguments: { changes: [{ op: 'create', type: 'note', text: 'Plan' }] } }] }
        if (calls === 2) return { content: '', toolCalls: [{ id: 'g1', name: 'glance', arguments: {} }] }
        return { content: 'Added the Plan note and checked the layout.', toolCalls: [] }
      },
    })
    expect(calls).toBe(3)
    expect(seen[2]).toEqual({ toolCount: 0, holdContent: false })
    expect(result.content).toBe('Added the Plan note and checked the layout.')
    expect(result.corrections.round_limit_reached).toBe(1)
    expect(events.some((e) => e.type === 'content' && e.content === 'Added the Plan note and checked the layout.')).toBe(true)
  })

  it('falls back to a factual edit summary when the wrap-up call fails or returns empty', async () => {
    const events = []
    let calls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Add two notes.' }],
      latestUserMessage: 'Add two notes.',
      tools: [tool('change_board')],
      maxRounds: 1,
      onToolCall: async () => ({ confirmed: true, requested: 2, applied: 2, createdIds: ['n1', 'n2'] }),
      sseWriter: { write: (event) => events.push(event) },
      llm: async () => {
        calls += 1
        if (calls === 1) {
          return {
            content: '',
            toolCalls: [{ id: 'c1', name: 'change_board', arguments: { changes: [{ op: 'create', type: 'note', text: 'A' }, { op: 'create', type: 'note', text: 'B' }] } }],
          }
        }
        throw new Error('wrap-up timed out')
      },
    })
    expect(calls).toBe(2)
    expect(result.content).toContain('2 board changes')
    expect(events.some((e) => e.type === 'content' && e.content === result.content)).toBe(true)
  })

  it('falls back to a step-limit note when no edits landed and wrap-up returns empty', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Search the web for news.' }],
      latestUserMessage: 'Search the web for news.',
      tools: [tool('web_search')],
      maxRounds: 1,
      onToolCall: async () => ({ results: [] }),
      sseWriter: { write: () => {} },
      llm: async ({ tools }) => (tools.length
        ? { content: '', toolCalls: [{ id: 's1', name: 'web_search', arguments: { query: 'news' } }] }
        : { content: '   ', toolCalls: [] }),
    })
    expect(result.content).toMatch(/step limit/i)
  })

  it('skips wrap-up when the turn was stopped before the limit', async () => {
    const controller = new AbortController()
    let calls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Keep searching.' }],
      latestUserMessage: 'Keep searching.',
      tools: [tool('web_search')],
      maxRounds: 1,
      signal: controller.signal,
      onToolCall: async () => {
        controller.abort()
        return { results: [] }
      },
      sseWriter: { write: () => {} },
      llm: async () => {
        calls += 1
        return { content: '', toolCalls: [{ id: 's1', name: 'web_search', arguments: { query: 'x' } }] }
      },
    })
    expect(result.aborted).toBe(true)
    expect(calls).toBe(1)
    expect(result.content).toBe('')
  })
})

describe('memory-only turns do not force a canvas mutation on empowered (jevArm=keyword)', () => {
  const tool = (name) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } })

  it('accepts a memory forget reply without forcing a board change round', async () => {
    const seen = []
    let calls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Please forget my project codename Horizon. Just remove that one.' }],
      latestUserMessage: 'Please forget my project codename Horizon. Just remove that one.',
      tools: ['memory', 'change_board', 'observe_canvas'].map(tool),
      jevArm: 'keyword',
      thinHarness: true,
      maxRounds: 5,
      onToolCall: async () => ({ removed: 1, ok: true }),
      sseWriter: { write: () => {} },
      llm: async ({ toolChoice }) => {
        calls += 1
        seen.push(toolChoice || 'auto')
        if (calls === 1) {
          return { content: '', toolCalls: [{ id: 'm1', name: 'memory', arguments: { action: 'forget', query: 'Horizon' } }] }
        }
        return { content: "I've removed your project codename Horizon from memory.", toolCalls: [] }
      },
    })
    expect(calls).toBe(2)
    expect(seen).toEqual(['auto', 'auto'])
    expect(result.corrections.board_change_round_forced).toBeUndefined()
    expect(result.toolsUsed).toEqual(['memory'])
    expect(result.content).toBe("I've removed your project codename Horizon from memory.")
  })

  it('accepts a memory save preference reply without forcing a board change round', async () => {
    let calls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Remember that my preference is short bullet points.' }],
      latestUserMessage: 'Remember that my preference is short bullet points.',
      tools: ['memory', 'change_board'].map(tool),
      jevArm: 'keyword',
      thinHarness: true,
      maxRounds: 5,
      onToolCall: async () => ({ saved: true }),
      sseWriter: { write: () => {} },
      llm: async () => {
        calls += 1
        if (calls === 1) {
          return { content: '', toolCalls: [{ id: 'm1', name: 'memory', arguments: { action: 'save', content: 'Prefers short bullet points' } }] }
        }
        return { content: "I've updated your preference to short bullet points.", toolCalls: [] }
      },
    })
    expect(calls).toBe(2)
    expect(result.corrections.board_change_round_forced).toBeUndefined()
    expect(result.content).toBe("I've updated your preference to short bullet points.")
  })

  it('still forces a board change when the user explicitly asks for a board item alongside memory', async () => {
    const seen = []
    let calls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Remember my codename Horizon and add a sticky note for it on the board.' }],
      latestUserMessage: 'Remember my codename Horizon and add a sticky note for it on the board.',
      tools: ['memory', 'change_board'].map(tool),
      jevArm: 'keyword',
      thinHarness: true,
      maxRounds: 5,
      onToolCall: async (tc) => (tc.name === 'memory' ? { saved: true } : { confirmed: true, requested: 1, applied: 1, createdIds: ['n1'] }),
      sseWriter: { write: () => {} },
      llm: async ({ toolChoice }) => {
        calls += 1
        seen.push(toolChoice || 'auto')
        if (calls === 1) return { content: '', toolCalls: [{ id: 'm1', name: 'memory', arguments: { action: 'save', content: 'Codename Horizon' } }] }
        if (calls === 2) return { content: "I've added the Horizon sticky note to your board.", toolCalls: [] }
        if (calls === 3) return { content: '', toolCalls: [{ id: 'cb1', name: 'change_board', arguments: { changes: [{ op: 'create', type: 'note', text: 'Horizon' }] } }] }
        return { content: 'Added the Horizon note.', toolCalls: [] }
      },
    })
    expect(seen).toContain('required')
    expect(result.corrections.board_change_round_forced).toBe(1)
    expect(result.toolsUsed).toEqual(['memory', 'change_board'])
  })
})

describe('a turn that saves a playbook', () => {
  // Em race, 30 Nov: "turn my standup notes into three columns ... keep that as a
  // reusable playbook". Em saved the skill and said what it will do next time; the
  // loop read that as an unmade board change and forced a change_board round, which
  // rebuilt the board and took the person's note with it.
  const ASK = 'Every Monday I want you to turn my standup notes into three columns: done, doing, blocked. Keep that as a reusable playbook I can call on.'
  const changeBoardTool = { type: 'function', function: { name: 'change_board', parameters: { type: 'object', properties: {} } } }
  const saveSkillTool = { type: 'function', function: { name: 'save_custom_skill', parameters: { type: 'object', properties: {} } } }
  const saveCall = { id: 'save-1', name: 'save_custom_skill', arguments: { name: 'monday-standup', description: 'Sorts standup notes', instructions: '## Steps\n1. Sort.' } }

  async function run(finalReply) {
    const toolChoices = []
    let call = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: ASK }],
      latestUserMessage: ASK,
      tools: [changeBoardTool, saveSkillTool],
      llm: async ({ toolChoice }) => {
        call += 1
        toolChoices.push(toolChoice)
        if (call === 1) return { content: '', toolCalls: [saveCall] }
        if (call === 2) return { content: finalReply, toolCalls: [] }
        return { content: 'Saved as monday-standup.', toolCalls: [] }
      },
      onToolCall: async ({ name }) => (name === 'save_custom_skill' ? { ok: true, saved: 'skills/monday-standup.md' } : { ok: true, confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })
    return { result, toolChoices }
  }

  it('does not force a board change for what the playbook will do next time', async () => {
    const reply = 'Saved as **monday-standup** (`skills/monday-standup.md`). Whenever you have notes ready on a Monday, type `/monday-standup` and I\'ll arrange them into Done, Doing, and Blocked columns.'
    const { result, toolChoices } = await run(reply)
    expect(toolChoices).not.toContain('required')
    expect(result.toolsUsed).toEqual(['save_custom_skill'])
  })

  it('still does not invent board work when the reply claims the columns are made', async () => {
    const reply = 'Saved as monday-standup. I\'ve added the Done, Doing and Blocked columns to the board.'
    const { result, toolChoices } = await run(reply)
    expect(toolChoices).not.toContain('required')
    expect(result.toolsUsed).toEqual(['save_custom_skill'])
    expect(result.content).not.toMatch(/added the Done, Doing and Blocked columns/)
  })
})

describe('how long one model round may run', () => {
  it('gives a round that thinks harder more time, and an ordinary round the usual two minutes', async () => {
    const { roundTimeoutMs } = await import('./loop.js')
    expect(roundTimeoutMs('fast')).toBe(120_000)
    expect(roundTimeoutMs(undefined)).toBe(120_000)
    expect(roundTimeoutMs('deliberate')).toBe(240_000)
    expect(roundTimeoutMs('deep_research')).toBe(600_000)
    // The person's #high runs the model at high effort whatever the turn's own mode.
    expect(roundTimeoutMs('fast', 'high')).toBe(600_000)
    expect(roundTimeoutMs('fast', 'low')).toBe(120_000)
  })
})
