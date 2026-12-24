import { describe, it, expect } from 'vitest'
import {
  resolveInitiative,
  indicatesUnfulfilledCanvasIntent,
  claimsCompletedCanvasMutation,
  claimsCanvasArtifactPresence,
  claimsCanvasRequestAlreadySatisfied,
  classifyCanvasIntent,
  isAlignmentSeekingTurn,
} from './initiative.js'
import { runAgentLoop } from './loop.js'

// The live-beta misroute that motivated demoting the classifier to a hint:
// praise + ideation about the mind-map feature, once misread as mutation
// because "mind-map" tripped the \bmap\b action verb and "note" the target
// list. The noun-masking fix (Bugbot on #446) resolved the collision itself;
// the probe stays here to document the architecture: even a misroute would
// only ever be a soft hint.
const MINDMAP_IDEATION_PROBE =
  'thanks, nice little note table now - let me ideated with the new mind-map ... Pathstone Demo still needs a simpler 30 minute showcase + workflow I think'

describe('resolveInitiative — priority stack', () => {
  it('clarify_only wins over everything and hard-gates tools', () => {
    const r = resolveInitiative({
      userText: "Add three notes for the pilot. Actually — don't draft anything yet, just ask me clarifying questions first.",
    })
    expect(r.mode).toBe('clarify_only')
    expect(r.hardNoMutationTools).toBe(true)
    expect(r.instruction).toMatch(/initiative boundary/i)
  })

  it('conversational lock hard-gates tools', () => {
    const r = resolveInitiative({ userText: "just talking - no tools needed, what do you think of the plan?" })
    expect(r.mode).toBe('hold_canvas')
    expect(r.hardNoMutationTools).toBe(true)
  })

  it('treats additive preservation wording as a scoped mutation request', () => {
    const userText = 'Add three image tiles in open space. Do not change existing work.'
    expect(classifyCanvasIntent(userText)).toBe('mutation')
    expect(resolveInitiative({ userText })).toMatchObject({
      mode: 'act',
      allowCanvasMutationTools: true,
      hardNoMutationTools: false,
    })
  })

  it.each([
    'Add a note beside the report; do not change the report.',
    'Create a copy and don\'t modify the original.',
    'Place these photos in a frame; do not change anything else.',
  ])('keeps scoped preservation soft: %s', (userText) => {
    expect(resolveInitiative({ userText })).toMatchObject({
      mode: 'act',
      allowCanvasMutationTools: true,
      hardNoMutationTools: false,
    })
  })

  it.each([
    'Do not change anything; just tell me what you see.',
    "Don't touch the canvas — we are just talking.",
    'No board changes. Explain the tradeoff in chat.',
  ])('hard-gates unmistakable whole-board locks: %s', (userText) => {
    expect(resolveInitiative({ userText })).toMatchObject({
      mode: 'hold_canvas',
      allowCanvasMutationTools: false,
      hardNoMutationTools: true,
    })
  })

  it('meta tool-choice questions hard-gate tools', () => {
    const r = resolveInitiative({ userText: 'why did you choose create_shape rather than execute_canvas_program?' })
    expect(r.mode).toBe('meta')
    expect(r.hardNoMutationTools).toBe(true)
  })

  it('classifier mutation reading is a soft hint — tools stay, no boundary instruction', () => {
    const r = resolveInitiative({ userText: 'add three notes under the headline' })
    expect(r.mode).toBe('act')
    expect(r.hardNoMutationTools).toBe(false)
    expect(r.allowCanvasMutationTools).toBe(true)
    expect(r.instruction).toBeNull()
  })

  it('informational turns keep tools available (soft steer only)', () => {
    const r = resolveInitiative({ userText: 'what do you think about the demo narrative?' })
    expect(r.mode).toBe('open')
    expect(r.hardNoMutationTools).toBe(false)
    expect(r.instruction).toMatch(/hint/i)
  })

  it('reads natural progressive spatial language as a canvas action', () => {
    const userText = 'nice but slightly overlapping.. we should neating it up by making the image larger and moving it over to the left'
    expect(classifyCanvasIntent(userText)).toBe('mutation')
    expect(resolveInitiative({ userText })).toMatchObject({
      mode: 'act',
      allowCanvasMutationTools: true,
      hardNoMutationTools: false,
    })
  })

  it('does not turn past-tense user narration into a new command', () => {
    expect(classifyCanvasIntent("I don't think you moved it, but I did it by hand.")).toBe('informational')
  })

  it('lean skips keyword routing: what-do-you-think is open with no instruction', () => {
    const r = resolveInitiative({
      lean: true,
      userText: 'ok - what do you think? kinda reads like.... a nothing burger.. yeah?',
    })
    expect(r).toEqual({
      mode: 'open',
      canvasIntent: 'unclassified',
      allowCanvasMutationTools: true,
      hardNoMutationTools: false,
      instruction: null,
    })
  })

  it('lean still hard-gates an explicit clarify-only cap', () => {
    const r = resolveInitiative({
      lean: true,
      userText: "don't draft anything yet, just ask me clarifying questions first",
    })
    expect(r.mode).toBe('clarify_only')
    expect(r.hardNoMutationTools).toBe(true)
    expect(r.canvasIntent).toBe('unclassified')
  })

  it('lean still hard-gates an explicit canvas lock', () => {
    const r = resolveInitiative({
      lean: true,
      userText: "just talking - no tools needed, what do you think of the plan?",
    })
    expect(r.mode).toBe('hold_canvas')
    expect(r.hardNoMutationTools).toBe(true)
    expect(r.instruction).toMatch(/keep the canvas as-is/i)
    expect(r.canvasIntent).toBe('unclassified')
  })

  it('treats what-do-you-think and should-we-or as alignment, not a canvas order', () => {
    expect(isAlignmentSeekingTurn(
      'Any gaps? Should we add to this board or dive into how to make it a demo? What do you think?',
    )).toBe(true)
    expect(isAlignmentSeekingTurn('add three notes under the headline')).toBe(false)
  })

  it('lean does not hard-gate a meta tool-choice question', () => {
    const r = resolveInitiative({
      lean: true,
      userText: 'why did you choose create_shape rather than execute_canvas_program?',
    })
    expect(r.mode).toBe('open')
    expect(r.hardNoMutationTools).toBe(false)
    expect(r.instruction).toBeNull()
  })

  it('the mind-map ideation probe classifies informational after noun masking, and tools stay available', () => {
    // The keyword collision is fixed ("mind-map" no longer trips the \bmap\b
    // action verb), and the architectural guarantee holds regardless of the
    // classification: no hard gate, mutation tools never stripped.
    expect(classifyCanvasIntent(MINDMAP_IDEATION_PROBE)).toBe('informational')
    const r = resolveInitiative({ userText: MINDMAP_IDEATION_PROBE })
    expect(r.mode).toBe('open')
    expect(r.hardNoMutationTools).toBe(false)
  })
})

describe('indicatesUnfulfilledCanvasIntent — the model reply arbiter', () => {
  it('flags forward promises that end the turn without acting', () => {
    expect(indicatesUnfulfilledCanvasIntent('Let me look at that first.')).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent('I will add the sticky notes now.')).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent("I'll create all 40 sticky notes.")).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent('One moment — working on it.')).toBe(true)
  })

  it('flags past-tense claims of work that never happened', () => {
    expect(indicatesUnfulfilledCanvasIntent("I've moved the notes under My Purpose.")).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent('Done — the board is updated.')).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent('I added three cards on the right.')).toBe(true)
  })

  it('flags empty replies (a stall on an action request)', () => {
    expect(indicatesUnfulfilledCanvasIntent('')).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent('   ')).toBe(true)
  })

  it('accepts genuine conversational answers', () => {
    expect(indicatesUnfulfilledCanvasIntent(
      'Love where the showcase is heading — which of the three core actions feels weakest to you right now?'
    )).toBe(false)
    expect(indicatesUnfulfilledCanvasIntent(
      'Which headline should the notes go under — Purpose or Practice?'
    )).toBe(false)
    expect(indicatesUnfulfilledCanvasIntent(
      'The narrative arc reads well. Let me know when you want it tightened into three beats.'
    )).toBe(false)
    expect(indicatesUnfulfilledCanvasIntent(
      'Every description should be traceable: “I inferred this because the notes are aligned, nearby, and share color.”'
    )).toBe(false)
  })
})

describe('claimsCompletedCanvasMutation — final honesty guard', () => {
  it('recognizes completion claims', () => {
    expect(claimsCompletedCanvasMutation('I moved the image to the left.')).toBe(true)
    expect(claimsCompletedCanvasMutation('Done — the board is updated.')).toBe(true)
    expect(claimsCompletedCanvasMutation('The layout is now fixed.')).toBe(true)
    expect(claimsCompletedCanvasMutation('I resized the image.')).toBe(true)
    expect(claimsCompletedCanvasMutation("I've enlarged the image.")).toBe(true)
    expect(claimsCompletedCanvasMutation('Done — moved it left.')).toBe(true)
    expect(claimsCompletedCanvasMutation('The image is now larger.')).toBe(true)
    expect(claimsCompletedCanvasMutation('The note is now on the right.')).toBe(true)
    expect(claimsCompletedCanvasMutation('Done — converted the highlighted text into the research paper.')).toBe(true)
    expect(claimsCompletedCanvasMutation("I've restored the document next to your selection.")).toBe(true)
    expect(claimsCompletedCanvasMutation('I placed the sourced comparison beside the selected Family Link reference.')).toBe(true)
  })

  it('does not mistake advice or future suggestions for completed work', () => {
    expect(claimsCompletedCanvasMutation('I would move the image to the left.')).toBe(false)
    expect(claimsCompletedCanvasMutation('The layout would feel cleaner with more space.')).toBe(false)
    expect(claimsCompletedCanvasMutation('Done — here is the summary you requested.')).toBe(false)
    expect(claimsCompletedCanvasMutation('If I moved the image left, it would breathe more.')).toBe(false)
    expect(claimsCompletedCanvasMutation('What if I moved the image left?')).toBe(false)
    expect(claimsCompletedCanvasMutation('I made no changes. The open task is now closed.')).toBe(false)
    expect(indicatesUnfulfilledCanvasIntent('I made no changes. The open task is now closed.')).toBe(false)
    expect(claimsCompletedCanvasMutation(
      'Your note is right: build a semantic graph from the canvas, but do not replace the canvas with a graph model.'
    )).toBe(false)
    expect(indicatesUnfulfilledCanvasIntent(
      'Your note is right: build a semantic graph from the canvas, but do not replace the canvas with a graph model.'
    )).toBe(false)
    expect(claimsCompletedCanvasMutation(
      'A6 could explain its reading: “I inferred this because the notes are aligned, nearby, and share color.”'
    )).toBe(false)
    expect(claimsCompletedCanvasMutation(
      'It could say “This may be a cluster.” Or: “I inferred this because the notes are aligned.”'
    )).toBe(false)
  })
})

describe('claimsCanvasArtifactPresence — inventory honesty (A6-289)', () => {
  it('recognizes ungrounded presence claims', () => {
    expect(claimsCanvasArtifactPresence("It's still there, just off to the right.")).toBe(true)
    expect(claimsCanvasArtifactPresence('Confirmed on the board (document-qPZEEzXt33).')).toBe(true)
    expect(claimsCanvasArtifactPresence('Your document is still on the canvas near the selection.')).toBe(true)
    expect(claimsCanvasArtifactPresence('I brought it back next to the original text.')).toBe(true)
  })

  it('does not trip on ordinary chat', () => {
    expect(claimsCanvasArtifactPresence('Want me to look for that document on the board?')).toBe(false)
    expect(claimsCanvasArtifactPresence('I do not see that paper in the current scene.')).toBe(false)
    expect(claimsCanvasArtifactPresence('Here is a short summary of Gricean implicature.')).toBe(false)
  })
})

describe('A6-348 — please-imperative integrate / already-satisfied', () => {
  it('routes please-integrate and please-delete as mutation, not confirmation', () => {
    expect(classifyCanvasIntent(
      'please integrate this new information on to the schedule on the canvas',
    )).toBe('mutation')
    expect(classifyCanvasIntent(
      'PLEASE delete the duplicate and lets go back to the retirement/life discussion',
    )).toBe('mutation')
    expect(classifyCanvasIntent(
      'I mean, please delete the duplicate schedule on the canvas',
    )).toBe('mutation')
    // Bare / short affirmations still confirm prior proposals.
    expect(classifyCanvasIntent('please')).toBe('confirmation')
    expect(classifyCanvasIntent('yes please')).toBe('confirmation')
  })

  it('detects already-integrated dismissals', () => {
    expect(claimsCanvasRequestAlreadySatisfied(
      'Good news — all of that detail is already integrated into the itinerary. It\'s all there under the right days.',
    )).toBe(true)
    expect(claimsCanvasRequestAlreadySatisfied(
      'Everything is already on the schedule.',
    )).toBe(true)
    expect(claimsCanvasRequestAlreadySatisfied(
      'Want me to add ferry times to the itinerary?',
    )).toBe(false)
    expect(claimsCompletedCanvasMutation(
      'I integrated the ferry times into the itinerary.',
    )).toBe(true)
  })
})

describe('indicatesUnfulfilledCanvasIntent — aligned with completion claims', () => {
  it('treats board-state and resize completion claims as unfulfilled work', () => {
    expect(indicatesUnfulfilledCanvasIntent('The layout is now fixed.')).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent('I resized the image.')).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent('I aligned them.')).toBe(true)
  })
})

describe('runAgentLoop — misclassified ideation is not strong-armed into mutation', () => {
  const createShapeTool = {
    type: 'function',
    function: { name: 'create_shape', description: 'create', parameters: { type: 'object', properties: {} } },
  }
  const observeCanvasTool = {
    type: 'function',
    function: { name: 'observe_canvas', description: 'observe', parameters: { type: 'object', properties: {} } },
  }
  const updateShapeTool = {
    type: 'function',
    function: { name: 'update_shape', description: 'update', parameters: { type: 'object', properties: {} } },
  }

  it('retains observation on a scene whose prompt summary is incomplete', async () => {
    await runAgentLoop({
      messages: [{ role: 'user', content: 'move the image to the left' }],
      tools: [observeCanvasTool, updateShapeTool],
      sceneContext: { summaryComplete: false },
      llm: async ({ tools }) => {
        expect(tools.map((tool) => tool.function.name)).toEqual(['observe_canvas', 'update_shape'])
        return { content: 'Which image do you mean?', toolCalls: [] }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 1,
    })
  })

  it('accepts a conversational reply on an ideation turn (regression: forced mind-map fill)', async () => {
    let llmCalls = 0
    const reply = 'Love the direction — want to riff on what the 30-minute showcase needs to prove, or should I sketch options first?'
    const events = []
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: MINDMAP_IDEATION_PROBE }],
      tools: [createShapeTool],
      llm: async ({ toolChoice }) => {
        llmCalls += 1
        expect(toolChoice).toBeUndefined() // never forced
        return { content: reply, toolCalls: [] }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: (e) => events.push(e) },
      maxRounds: 5,
    })

    expect(llmCalls).toBe(1)
    expect(result.toolsUsed).toEqual([])
    expect(result.content).toBe(reply)
    expect(result.content).not.toContain("couldn't complete that canvas change")
    expect(result.intentTelemetry.mode).toBe('open')
    expect(result.intentTelemetry.forcedRetries).toBe(0)
    expect(result.intentTelemetry.mutated).toBe(false)
  })

  it('forces observe_canvas when an open turn claims an artifact is present (A6-289)', async () => {
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'my doc just disappeared can you bring it back?' }],
      tools: [observeCanvasTool, createShapeTool],
      llm: async ({ toolChoice }) => {
        llmCalls += 1
        if (llmCalls === 1) {
          return {
            content: "It's still there, just off to the right.",
            toolCalls: [],
            streamed: true,
          }
        }
        expect(toolChoice).toBe('required')
        return {
          content: '',
          toolCalls: [{ id: 'obs-1', name: 'observe_canvas', arguments: {} }],
        }
      },
      onToolCall: async () => ({ confirmed: true, shapes: [] }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBeGreaterThanOrEqual(2)
    expect(result.toolsUsed).toContain('observe_canvas')
  })

  it('still forces observe when summaryComplete but the claim is ungrounded (A6-289)', async () => {
    // Typical boards set summaryComplete (≤40 shapes). That must not skip the
    // presence gate — inventing a briefing-named doc is the filed bug.
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'is my research paper still on the board?' }],
      tools: [observeCanvasTool, createShapeTool],
      sceneContext: { summaryComplete: true, shapeCount: 4 },
      llm: async ({ toolChoice }) => {
        llmCalls += 1
        if (llmCalls === 1) {
          return {
            content: 'Your document is still on the canvas near the selection.',
            toolCalls: [],
            streamed: true,
          }
        }
        expect(toolChoice).toBe('required')
        return {
          content: '',
          toolCalls: [{ id: 'obs-1', name: 'observe_canvas', arguments: {} }],
        }
      },
      onToolCall: async () => ({ confirmed: true, shapeCount: 4, shapes: [{ id: 'note-1' }] }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBeGreaterThanOrEqual(2)
    expect(result.toolsUsed).toContain('observe_canvas')
  })

  it('treats read_shape_content as inventory grounding (A6-289)', async () => {
    const readShapeTool = {
      type: 'function',
      function: { name: 'read_shape_content', description: 'read', parameters: { type: 'object', properties: {} } },
    }
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'is that sticky still on the board?' }],
      tools: [readShapeTool, createShapeTool],
      sceneContext: { summaryComplete: false },
      llm: async () => {
        llmCalls += 1
        if (llmCalls === 1) {
          return {
            content: 'Checking that note.',
            toolCalls: [{ id: 'r1', name: 'read_shape_content', arguments: { id: 'note-1' } }],
            streamed: true,
          }
        }
        return {
          content: 'Confirmed on the board (note-1).',
          toolCalls: [],
          streamed: true,
        }
      },
      onToolCall: async () => ({ confirmed: true, content: 'talking points' }),
      sseWriter: { write: () => {} },
      maxRounds: 4,
    })

    expect(result.toolsUsed).toContain('read_shape_content')
    expect(result.content).toContain('Confirmed on the board')
  })

  it('replaces presence claims after an empty observe_canvas (A6-289)', async () => {
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'my doc just disappeared can you bring it back?' }],
      tools: [observeCanvasTool, createShapeTool],
      sceneContext: { summaryComplete: false },
      llm: async () => {
        llmCalls += 1
        if (llmCalls === 1) {
          return {
            content: "It's still there, just off to the right.",
            toolCalls: [],
            streamed: true,
          }
        }
        if (llmCalls === 2) {
          return {
            content: '',
            toolCalls: [{ id: 'obs-1', name: 'observe_canvas', arguments: {} }],
          }
        }
        return {
          content: 'Confirmed on the board (document-qPZEEzXt33).',
          toolCalls: [],
          streamed: true,
        }
      },
      onToolCall: async () => ({ shapeCount: 0, shapes: [] }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(result.toolsUsed).toContain('observe_canvas')
    expect(result.content).toContain("I don't see that on the board from the current scene")
  })

  it('replaces an ungrounded presence claim when observe is unavailable (A6-289)', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'is my research paper still on the board?' }],
      tools: [createShapeTool],
      llm: async () => ({
        content: 'Confirmed on the board (document-qPZEEzXt33).',
        toolCalls: [],
        streamed: true,
      }),
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 2,
    })

    expect(result.toolsUsed).toEqual([])
    expect(result.content).toContain("I don't see that on the board from the current scene")
  })

  it('forces a tool retry for Done — converted without a mutation tool (A6-289)', async () => {
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'convert the highlighted text into a research paper document' }],
      tools: [createShapeTool],
      selectionContext: { count: 1, types: ['text'], ids: ['text-1'] },
      llm: async ({ toolChoice }) => {
        llmCalls += 1
        if (llmCalls === 1) {
          return {
            content: 'Done — converted the highlighted text into the research paper.',
            toolCalls: [],
            streamed: true,
          }
        }
        expect(toolChoice).toBe('required')
        return {
          content: '',
          toolCalls: [{ id: 'c1', name: 'create_shape', arguments: { type: 'document', content: 'paper' } }],
        }
      },
      onToolCall: async () => ({ confirmed: true, shapeId: 'document-1' }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(result.toolsUsed).toContain('create_shape')
    expect(result.intentTelemetry.forcedRetries).toBeGreaterThanOrEqual(1)
  })

  it('forces a tool retry when an act turn claims board-state completion without tools', async () => {
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'move the image to the left' }],
      tools: [updateShapeTool],
      llm: async ({ toolChoice }) => {
        llmCalls += 1
        if (llmCalls === 1) {
          expect(toolChoice).toBeUndefined()
          return { content: 'The layout is now fixed.', toolCalls: [], streamed: true }
        }
        expect(toolChoice).toBe('required')
        return {
          content: '',
          toolCalls: [{ id: 't1', name: 'update_shape', arguments: { id: 'image-1', x: -40 } }],
        }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBe(3)
    expect(result.toolsUsed).toEqual(['update_shape'])
    expect(result.intentTelemetry.forcedRetries).toBe(1)
    expect(result.intentTelemetry.mutated).toBe(true)
  })

  it('still forces the corrective round when the reply claims unperformed work', async () => {
    let llmCalls = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'add three notes under the headline' }],
      tools: [createShapeTool],
      llm: async ({ toolChoice, messages }) => {
        llmCalls += 1
        if (llmCalls === 1) {
          expect(toolChoice).toBeUndefined()
          return { content: "I'll add them now.", toolCalls: [] }
        }
        expect(toolChoice).toBe('required')
        expect(messages.at(-1).content).toContain('did not call any tools')
        return {
          content: '',
          toolCalls: [{ id: 't1', name: 'create_shape', arguments: { type: 'note' } }],
        }
      },
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
    })

    expect(llmCalls).toBe(3)
    expect(result.toolsUsed).toEqual(['create_shape'])
    expect(result.intentTelemetry.forcedRetries).toBe(1)
    expect(result.intentTelemetry.mutated).toBe(true)
  })

  it('does not announce a canvas change before the model has decided', async () => {
    const events = []
    await runAgentLoop({
      messages: [{ role: 'user', content: 'add three notes under the headline' }],
      tools: [createShapeTool],
      llm: async () => ({ content: 'Which headline do you mean?', toolCalls: [] }),
      onToolCall: async () => ({ confirmed: true }),
      sseWriter: { write: (e) => events.push(e) },
      maxRounds: 5,
    })
    const opener = events.find((e) => e.type === 'thinking')
    expect(opener.text).not.toMatch(/make the requested change|apply the agreed/i)
  })
})

describe('runAgentLoop — live intent visibility', () => {
  it('emits a structured intent event and a routing line in the thinking trace', async () => {
    const events = []
    await runAgentLoop({
      messages: [{ role: 'user', content: "just talking - no tools needed, what's your read?" }],
      tools: [],
      llm: async () => ({ content: 'My read: tighten the demo to two moments.', toolCalls: [] }),
      onToolCall: async () => ({}),
      sseWriter: { write: (e) => events.push(e) },
      maxRounds: 3,
    })
    const intentEvent = events.find((e) => e.type === 'intent')
    expect(intentEvent).toMatchObject({ mode: 'hold_canvas', hardGate: true })
    // User-facing thinking must not leak Intent/classifier telemetry (A6-224 F1).
    expect(events.some((e) => e.type === 'thinking' && /^Intent:/.test(e.text))).toBe(false)
    expect(events.some((e) => e.type === 'thinking' && /classifier read:/i.test(e.text))).toBe(false)
    // The neutral opener still comes first (existing UX contract).
    const firstThinking = events.find((e) => e.type === 'thinking')
    expect(firstThinking.text).not.toMatch(/^Intent:/)
  })
})

describe('indicatesUnfulfilledCanvasIntent — talk idioms without a board request', () => {
  const talk = { boardRequested: false }

  it('does not read talk and memory idioms as board promises', () => {
    expect(indicatesUnfulfilledCanvasIntent("That's lovely. I'll make sure to remember that Elias is studying engineering.", talk)).toBe(false)
    expect(indicatesUnfulfilledCanvasIntent("Got it. I'll make a note of your role at Meta.", talk)).toBe(false)
    expect(indicatesUnfulfilledCanvasIntent("I'll keep that in mind as we go.", talk)).toBe(false)
    expect(indicatesUnfulfilledCanvasIntent('Let me think about that for a second. The pricing question hinges on who pays.', talk)).toBe(false)
    expect(indicatesUnfulfilledCanvasIntent('Let me be honest: the framework is heavy for a first session.', talk)).toBe(false)
    expect(indicatesUnfulfilledCanvasIntent('Let me ask you something first — who is the sample project for?', talk)).toBe(false)
  })

  it('still flags concrete board promises and completion claims', () => {
    expect(indicatesUnfulfilledCanvasIntent("I'll start a new note for us to capture some ideas.", talk)).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent('Let me add those three names to the board.', talk)).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent("I'll make sure to remember that. I'll add it to the board now.", talk)).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent("Let me think about this and I'll add a note with the options.", talk)).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent("I'll make sure it fits, then I'll place it next to the header.", talk)).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent("I've added a note with the three names.", talk)).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent('', talk)).toBe(true)
  })

  it('keeps the broad stall check when the user asked for board work', () => {
    expect(indicatesUnfulfilledCanvasIntent('Let me think about the best layout for these.')).toBe(true)
    expect(indicatesUnfulfilledCanvasIntent("I'll make sure they line up.", { boardRequested: true })).toBe(true)
  })
})
