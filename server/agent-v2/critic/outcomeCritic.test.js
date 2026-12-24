import { describe, expect, it, vi } from 'vitest'
import { CHANGE_LINES_MAX, buildCriticInput, buildCriticPrompt, criticCorrection, criticRequestText, critiqueOutcome, describeAction, describeChange, parseCriticVerdict, shouldCritique } from './outcomeCritic.js'
import { runAgentLoop } from '../loop.js'

const poster = { id: 'img-1', type: 'image', w: 650, h: 937, visualSummary: 'Swiss poster: big grey title, ten numbered principles in a four-column grid' }
const reply = (content) => ({ ok: true, json: async () => ({ choices: [{ message: { content } }] }) })

describe('outcome critic', () => {
  it('judges a turn by the latest ask: messages sent while Em worked come after the first', () => {
    expect(criticRequestText('Draw a mind map about learning Norwegian')).toBe('Draw a mind map about learning Norwegian')
    expect(criticRequestText('Draw a mind map about learning Norwegian', [])).toBe('Draw a mind map about learning Norwegian')
    const text = criticRequestText('Draw a mind map about learning Norwegian', [{ id: 'q1', text: 'Actually, make it about hiking in Lofoten instead', at: 1 }, { text: '  ' }])
    expect(text).toBe([
      'Draw a mind map about learning Norwegian',
      '',
      'Sent while the assistant worked (where they differ, the latest message is what the person wants now):',
      '- "Actually, make it about hiking in Lofoten instead"',
    ].join('\n'))
    expect(buildCriticInput({ userText: text, selectedShapes: [], actions: [], reply: '' })).toContain('Lofoten')
  })

  it('describes what a turn made in capability terms', () => {
    const line = describeAction({
      name: 'execute_canvas_program',
      args: { program: { steps: [{ op: 'composeStyledPages', format: 'poster', pages: [{ blocks: [{ type: 'title' }, { type: 'grid' }, { type: 'rule' }] }] }] } },
      result: { confirmed: true },
    })
    expect(line).toBe('execute_canvas_program: composeStyledPages format=poster pages=1 blocks[title, grid, rule] → ok (a designed page now exists on the canvas)')
    expect(describeAction({ name: 'read_style', args: { shapeIds: ['img-1'] }, result: { styleId: 'swiss', suggestedFormat: 'poster' } }))
      .toBe('read_style on 1 image(s) → ok (style swiss, format poster)')
    expect(describeAction({ name: 'create_shape', args: { type: 'text' }, result: { error: 'nope' } })).toMatch(/FAILED: nope/)
  })

  it('checks turns by what they had and did, not by their words', () => {
    expect(shouldCritique({ selectedShapes: [poster] })).toBe(true)
    expect(shouldCritique({ actions: [{ name: 'execute_canvas_program' }] })).toBe(true)
    expect(shouldCritique({ actions: [{ name: 'observe_canvas' }], reply: 'Sure.' })).toBe(false)
    // The lean Em profile changes the board through change_board only; those turns are checked too.
    expect(shouldCritique({ actions: [{ name: 'change_board' }] })).toBe(true)
    expect(describeAction({ name: 'change_board', args: { goal: 'Tidy', changes: [{ op: 'update' }, { op: 'update' }, { op: 'arrange' }] } }))
      .toBe('change_board: update×2, arrange (Tidy) → ok')
    expect(shouldCritique({ reply: 'x'.repeat(1000) })).toBe(true)
    // canvas_bash_apply changes the board on every profile (text edits; built things on the bridge profile).
    // The first live run skipped a lean prefix-ten turn because only the bridge profile counted it.
    expect(shouldCritique({ actions: [{ name: 'canvas_bash_apply' }] })).toBe(true)
    expect(shouldCritique({ actions: [{ name: 'canvas_bash' }], reply: 'Staged.' })).toBe(false)
  })

  it('shows the critic the ask, the selection, the calls and the reply', () => {
    const input = buildCriticInput({ userText: 'do one of these for my kiln notes', selectedShapes: [poster], actions: [], reply: 'Here is a write-up of the poster…' })
    expect(input).toContain('image img-1 650×937: Swiss poster')
    expect(input).toContain('Tool calls this turn:\n(none)')
  })

  it('shows what an edit left on the board, in words, under its call', () => {
    // The read-back an edit carries once it landed (scene/editResult.js).
    const result = {
      ok: true,
      landed: true,
      result: {
        layout: 'settled',
        items: [
          { id: 'n1', type: 'note', text: 'Log every firing', parent: { id: 'f1', name: 'Kiln rules' }, index: 0, x: 20, y: 60, w: 228, h: 60 },
          { id: 'n2', type: 'note', text: 'Cool slowly', parent: { id: 'f1', name: 'Kiln rules' }, index: 1, x: 20, y: 130, w: 228, h: 60 },
        ],
        deleted: ['old-1'],
      },
    }
    expect(describeChange(result)).toEqual([
      'item n1 note "Log every firing" in "Kiln rules" #0 at 20,60 228×60',
      'item n2 note "Cool slowly" in "Kiln rules" #1 at 20,130 228×60',
      'deleted old-1',
    ])
    const action = { name: 'change_board', args: { changes: [{ op: 'create' }, { op: 'create' }, { op: 'delete' }] }, result, success: true }
    const input = buildCriticInput({ userText: 'put my kiln rules in a frame', selectedShapes: [], actions: [action], reply: 'Done.' })
    expect(input).toContain('- change_board: create×2, delete → ok\n    item n1 note "Log every firing" in "Kiln rules" #0')
    // Off, the critic reads one line per call, as before.
    expect(buildCriticInput({ userText: 'x', selectedShapes: [], actions: [action], reply: '', seeChanges: false })).not.toContain('item n1')
    // A call that is not an edit, or did not land, adds nothing.
    expect(describeChange({ error: 'nope' })).toEqual([])
    expect(describeChange(undefined)).toEqual([])
  })

  it('leaves layout to the overlap check: the critic judges the kind of thing made', () => {
    const prompt = buildCriticPrompt()
    expect(prompt).toContain('KIND of thing')
    expect(prompt).not.toContain('cover each other')
  })

  it('keeps a big edit short: the first lines, then a count', () => {
    const items = Array.from({ length: CHANGE_LINES_MAX + 5 }, (_, i) => ({ id: `n${i}`, type: 'note', text: 'x'.repeat(400), x: 0, y: 0, w: 10, h: 10 }))
    const lines = describeChange({ result: { layout: 'settled', items } })
    expect(lines).toHaveLength(CHANGE_LINES_MAX + 1)
    expect(lines.at(-1)).toBe('5 more lines')
    expect(lines[0].length).toBeLessThanOrEqual(160)
  })

  it('parses a verdict and fails open on junk', () => {
    expect(parseCriticVerdict('```json\n{"fits":false,"goal":"a poster","produced":"text","next":"read_style img-1"}\n```')).toMatchObject({ fits: false, next: 'read_style img-1' })
    expect(parseCriticVerdict('no idea')).toBeNull()
    expect(parseCriticVerdict('{"fits":"maybe"}')).toBeNull()
  })

  it('returns null without a key or when the call fails', async () => {
    expect(await critiqueOutcome({ userText: 'x' })).toBeNull()
    const fetchImpl = vi.fn(async () => { throw new Error('down') })
    expect(await critiqueOutcome({ userText: 'x', apiKey: 'k', fetchImpl })).toBeNull()
  })

  it('sends the capability map and returns the verdict with its model', async () => {
    const fetchImpl = vi.fn(async () => reply('{"fits":true,"goal":"a poster","produced":"a poster","next":""}'))
    const verdict = await critiqueOutcome({ userText: 'make the same', selectedShapes: [poster], apiKey: 'k', fetchImpl, model: 'test/critic' })
    expect(verdict).toMatchObject({ fits: true, model: 'test/critic' })
    // The text it read comes back for the turn's trace.
    expect(verdict.input).toContain("Person's message: make the same")
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body)
    expect(body.messages[0].content).toContain('read-style: reference image(s) on the canvas')
  })

  it('gives Em one more round when the turn missed the goal, then ends', async () => {
    const seen = []
    let calls = 0
    const critic = vi.fn()
      .mockResolvedValueOnce({ fits: false, goal: 'a poster like the reference', produced: 'a text description', next: 'read_style on img-1, then composeStyledPages' })
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'do one of these for my kiln notes' }],
      latestUserMessage: 'do one of these for my kiln notes',
      tools: [{ type: 'function', function: { name: 'read_style', parameters: { type: 'object', properties: {} } } }],
      llm: async ({ messages }) => {
        calls += 1
        seen.push(messages.at(-1).content)
        if (calls === 1) return { content: 'The poster uses a Swiss grid…', toolCalls: [] }
        if (calls === 2) return { content: '', toolCalls: [{ id: 't1', name: 'read_style', arguments: { shapeIds: ['img-1'] } }] }
        return { content: 'Read the style; drawing next.', toolCalls: [] }
      },
      onToolCall: async () => ({ status: 'ok', styleId: 'swiss', suggestedFormat: 'poster' }),
      sseWriter: { write: () => {} },
      maxRounds: 5,
      outcomeCritic: critic,
    })
    expect(critic).toHaveBeenCalledTimes(1)
    expect(seen[1]).toContain('Outcome check')
    expect(seen[1]).toContain('Next: read_style on img-1, then composeStyledPages')
    expect(result.toolsUsed).toContain('read_style')
    expect(result.intentTelemetry.outcomeCritic).toMatchObject({ fits: false, goal: 'a poster like the reference' })
  })

  it('leaves a fitting or unchecked turn alone', async () => {
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'what is this?' }],
      latestUserMessage: 'what is this?',
      tools: [],
      llm: async () => ({ content: 'A Swiss poster.', toolCalls: [] }),
      onToolCall: async () => ({}),
      sseWriter: { write: () => {} },
      maxRounds: 3,
      outcomeCritic: async () => null,
    })
    expect(result.content).toBe('A Swiss poster.')
    expect(result.rounds).toBe(1)
    // No verdict fails open, and the journal can tell that apart from a turn that needed no check.
    expect(result.intentTelemetry.outcomeCritic).toEqual({ skipped: 'no-verdict' })
    expect(criticCorrection({ goal: 'g', produced: 'p', next: 'n' })).toContain('Next: n')
  })
})
