import { describe, expect, it, vi } from 'vitest'

// The image and document tools would call a model and the web: they answer here as a landed edit.
vi.mock('../../server/agent-v2/index.js', async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    executeSkillTool: async (toolCall, ctx) => {
      if (toolCall.name === 'create_canvas_image') return { success: true, shapeId: 'img-1' }
      if (toolCall.name === 'search_and_create_document') return { success: true, documentId: 'doc-1' }
      return real.executeSkillTool(toolCall, ctx)
    },
  }
})

const { createTurnToolHandler } = await import('./em-turn-tools.js')
const { EDIT_TOOLS } = await import('../../server/agent-v2/scene/editResult.js')
const { EM_PROFILES } = await import('./em-profiles.js')
const { empoweredTurn } = await import('./empowered-turn.js')
const { GLANCE_IMAGE } = await import('../../server/agent-v2/memory/boardGlance.js')

// One landed call of each tool that changes the board, in a form that changes how it looks.
const VISIBLE_CALLS = {
  create_shape: { type: 'note', props: { content: 'Hi' } },
  update_shape: { id: 'a', props: { color: 'blue' } },
  delete_shapes: { ids: ['a'] },
  connect_shapes: { from: 'a', to: 'b' },
  place: { ids: ['a'], beside: 'b' },
  execute_canvas_program: { program: { version: 1, steps: [] } },
  mind_map: { action: 'build_map', title: 'Plan' },
  change_board: { changes: [{ op: 'compose', recipe: 'timeline', inputs: {} }] },
  create_canvas_image: { prompt: 'a fjord' },
  search_and_create_document: { query: 'four day week' },
}
// Tools that change words only: the board read-back and the glance, but no picture.
const WORDS_CALLS = {
  edit_shape_content: { shapeId: 'a', content: 'hi' },
  transform_content: { shapeId: 'a', transform: 'shorten' },
}

/** A turn's tool handler with every part it needs, each one recording what it was asked. */
function turnWith({ empowered = true, answer = () => ({ confirmed: true, createdIds: ['n1'] }) } = {}) {
  const profile = empowered ? EM_PROFILES.empowered : EM_PROFILES.skills
  const seen = { tracked: [], readBack: [], boardChanged: 0, pictures: [] }
  const state = {
    edits: { track: async (call, run) => { seen.tracked.push(call.name); return run() } },
    glance: {
      sawToolCall: () => {},
      noteBoardChanged: () => { seen.boardChanged += 1 },
      receipt: async (ids) => { seen.pictures.push(ids); return { ok: true, key: 'k', size: '10×10', [GLANCE_IMAGE]: { dataUrl: 'data:image/png;base64,AA', mime: 'image/png' } } },
    },
    whileWorking: { saw: () => {} },
  }
  const editResults = {
    saw: () => {},
    run: async (call, execute) => { seen.readBack.push(call.name); return execute() },
  }
  const names = [...EDIT_TOOLS, 'observe_canvas', 'glance']
  const handler = createTurnToolHandler({
    profile,
    offeredToolNames: names,
    turnTools: [],
    state,
    editResults,
    canvasBash: null,
    executeCoreTool: async (call) => answer(call),
    guardedBridge: null,
    toolCtx: {},
    timing: { wrapTool: (fn) => fn },
    trace: { wrapTool: (fn) => fn },
    turn: {},
    kv: null,
    userId: 'u',
    surfaceId: 's',
    empowered: empoweredTurn(profile, { glanceCap: 6 }),
    canGlance: true,
    vaultRoot: null,
    ctx: {},
  })
  return { call: (name, args = {}) => handler({ id: 'c1', name, arguments: args }), seen }
}

describe('one check after any change, whichever tool made it (Em trim, step 5)', () => {
  it('lists every tool that changes the board, so none can miss the check', () => {
    expect([...EDIT_TOOLS].sort()).toEqual([...Object.keys(VISIBLE_CALLS), ...Object.keys(WORDS_CALLS), 'canvas_bash_apply'].sort())
  })

  it.each(Object.entries(VISIBLE_CALLS))('%s: counted, read back, the glance told, and the picture comes with the answer', async (name, args) => {
    const turn = turnWith()
    const answer = await turn.call(name, args)
    expect(turn.seen.tracked).toEqual([name])
    expect(turn.seen.readBack).toEqual([name])
    expect(turn.seen.boardChanged).toBe(1)
    expect(turn.seen.pictures).toHaveLength(1)
    expect(answer.visualReceipt).toMatch(/picture of what this edit changed/)
    expect(answer[GLANCE_IMAGE].dataUrl).toMatch(/^data:image\/png/)
  })

  it('the image and the document tools fall back to the item they made', async () => {
    const turn = turnWith()
    await turn.call('create_canvas_image', VISIBLE_CALLS.create_canvas_image)
    await turn.call('search_and_create_document', VISIBLE_CALLS.search_and_create_document)
    expect(turn.seen.pictures).toEqual([['img-1'], ['doc-1']])
  })

  it.each(Object.entries(WORDS_CALLS))('%s (words only): counted, read back and the glance told, with no picture', async (name, args) => {
    const turn = turnWith()
    const answer = await turn.call(name, args)
    expect(turn.seen.tracked).toEqual([name])
    expect(turn.seen.readBack).toEqual([name])
    expect(turn.seen.boardChanged).toBe(1)
    expect(answer.visualReceipt).toBeUndefined()
  })

  it('a refused change: no picture, and the glance keeps the board it has', async () => {
    const turn = turnWith({ answer: () => ({ error: 'Nothing was changed: no such id' }) })
    const answer = await turn.call('change_board', { changes: [{ op: 'move', ids: ['zz'], x: 10 }] })
    expect(answer).toEqual({ error: 'Nothing was changed: no such id' })
    expect(turn.seen.boardChanged).toBe(0)
    expect(turn.seen.pictures).toEqual([])
  })

  it('a show only moves the view: read back, with no picture', async () => {
    const turn = turnWith()
    const answer = await turn.call('change_board', { changes: [{ op: 'show', ids: ['a'] }] })
    expect(turn.seen.readBack).toEqual(['change_board'])
    expect(answer.visualReceipt).toBeUndefined()
  })

  it('a read is not a change: not counted, no picture', async () => {
    const turn = turnWith({ answer: () => ({ items: [] }) })
    await turn.call('observe_canvas', {})
    expect(turn.seen.tracked).toEqual(['observe_canvas'])
    expect(turn.seen.boardChanged).toBe(0)
    expect(turn.seen.pictures).toEqual([])
  })

  it('the skills profile (the control arm) gets the same check, without the picture', async () => {
    const turn = turnWith({ empowered: false })
    const answer = await turn.call('create_canvas_image', VISIBLE_CALLS.create_canvas_image)
    expect(turn.seen.readBack).toEqual(['create_canvas_image'])
    expect(turn.seen.boardChanged).toBe(1)
    expect(answer.visualReceipt).toBeUndefined()
  })
})
