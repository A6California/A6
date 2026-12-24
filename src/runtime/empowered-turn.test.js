import { describe, expect, it } from 'vitest'
import { GLANCE_IMAGE, toolMessageContent } from '../../server/agent-v2/memory/boardGlance.js'
import { runAgentLoop } from '../../server/agent-v2/loop.js'
import { NO_VISUAL_RECEIPT, buildToolTrace, empoweredTurn, historyWithToolTrace, isVisibleChange, touchedIdsOf, withSavedToolTrace, withVisualReceipt } from './empowered-turn.js'

const change = (changes) => ({ name: 'change_board', arguments: { changes } })

describe('which edits get a visual receipt', () => {
  it('change_board: create, move, arrange, connect, and an update that sets geometry, color or routing', () => {
    for (const op of ['create', 'move', 'arrange', 'connect']) expect(isVisibleChange(change([{ op }]))).toBe(true)
    expect(isVisibleChange(change([{ op: 'update', id: 'a', color: 'blue' }]))).toBe(true)
    expect(isVisibleChange(change([{ op: 'update', id: 'a', x: 10 }]))).toBe(true)
    expect(isVisibleChange(change([{ op: 'update', id: 'a', routing: 'elbow' }]))).toBe(true)
    expect(isVisibleChange(change([{ op: 'update', id: 'a', fontSize: 16 }]))).toBe(true)
    expect(isVisibleChange(change([{ op: 'update', id: 'a', dx: 40 }]))).toBe(true)
  })

  it('an update with new Mermaid or SVG source redraws the item, so it gets a receipt', () => {
    expect(isVisibleChange(change([{ op: 'update', id: 'art', source: '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>' }]))).toBe(true)
    expect(isVisibleChange(change([{ op: 'update', id: 'flow', source: 'flowchart LR\n  A --> B' }]))).toBe(true)
  })

  it('not a show, a words-only update, or other tools', () => {
    expect(isVisibleChange(change([{ op: 'show', ids: ['a'] }]))).toBe(false)
    expect(isVisibleChange(change([{ op: 'zoom', ids: ['a'] }]))).toBe(false)
    expect(isVisibleChange(change([{ op: 'update', id: 'a', text: 'hi' }, { op: 'update', id: 'b', label: 'x', bold: 'y' }]))).toBe(false)
    expect(isVisibleChange({ name: 'observe_canvas', arguments: {} })).toBe(false)
    expect(isVisibleChange({ name: 'edit_shape_content', arguments: { shapeId: 'a', content: 'hi' } })).toBe(false)
    expect(isVisibleChange({ name: 'change_board', arguments: {} })).toBe(false)
  })

  // Em trim, step 5: every change she can see gets the picture, whichever op or tool made it.
  it('change_board: a compose, a copy, a group, an ungroup and a delete change what the board looks like', () => {
    for (const op of ['compose', 'duplicate', 'group', 'ungroup', 'delete', 'align', 'distribute']) expect(isVisibleChange(change([{ op }])), op).toBe(true)
  })

  it('change_board: read the way change_board reads it, aliases and other list names included', () => {
    expect(isVisibleChange(change([{ op: 'add', type: 'note', text: 'Hi' }]))).toBe(true)
    expect(isVisibleChange(change([{ operation: 'remove', ids: ['a'] }]))).toBe(true)
    expect(isVisibleChange({ name: 'change_board', arguments: { operations: [{ op: 'link', from: 'a', to: 'b' }] } })).toBe(true)
    expect(isVisibleChange({ name: 'change_board', arguments: { changes: JSON.stringify([{ op: 'create', type: 'note' }]) } })).toBe(true)
    expect(isVisibleChange({ name: 'change_board', arguments: { op: 'move', ids: ['a'], x: 10 } })).toBe(true)
  })

  it('change_board: an update that moves an item into a frame or sets a frame\'s layout', () => {
    expect(isVisibleChange(change([{ op: 'update', id: 'a', into: 'f' }]))).toBe(true)
    expect(isVisibleChange(change([{ op: 'update', id: 'f', layout: 'stack' }]))).toBe(true)
    expect(isVisibleChange(change([{ op: 'update', id: 'f', gap: 24 }]))).toBe(true)
    expect(isVisibleChange(change([{ op: 'update', id: 'a', index: 0 }]))).toBe(true)
  })

  it('the other tools that draw, move or take away: an image, a shape, a delete, a connector, a placement', () => {
    for (const name of ['create_canvas_image', 'create_shape', 'delete_shapes', 'connect_shapes', 'place']) expect(isVisibleChange({ name, arguments: {} }), name).toBe(true)
    expect(isVisibleChange({ name: 'update_shape', arguments: { id: 'a', props: { color: 'blue' } } })).toBe(true)
    expect(isVisibleChange({ name: 'update_shape', arguments: { id: 'a', props: { content: 'hi' } } })).toBe(false)
  })

  it('execute_canvas_program: a canvas program always gets a receipt', () => {
    expect(isVisibleChange({ name: 'execute_canvas_program', arguments: { program: 'board.create({})' } })).toBe(true)
    expect(isVisibleChange({ name: 'execute_canvas_program' })).toBe(true)
  })

  it('mind_map: layout actions only', () => {
    for (const action of ['build_map', 'restructure', 'set_direction', 'set_spacing', 'link', 'move_map']) expect(isVisibleChange({ name: 'mind_map', arguments: { action } })).toBe(true)
    expect(isVisibleChange({ name: 'mind_map', arguments: { action: 'rename_node' } })).toBe(false)
  })

  it('search_and_create_document: gets a receipt using its documentId', () => {
    const call = { name: 'search_and_create_document', arguments: { query: 'four day week', title: 'Four-Day Week' } }
    expect(isVisibleChange(call)).toBe(true)
    expect(touchedIdsOf(call, { documentId: 'doc-42' })).toEqual(['doc-42'])
  })

  it('names the ids an edit made or touched', () => {
    expect(touchedIdsOf(change([{ op: 'move', ids: ['a', 'b'] }, { op: 'update', id: 'c' }]), { createdIds: ['n1'] }).sort()).toEqual(['a', 'b', 'c', 'n1'])
  })
})

describe('withVisualReceipt', () => {
  const PNG = 'data:image/png;base64,AAAA'
  const glanceWith = (receipt) => ({ receipt: async (ids) => ({ seen: ids, ...receipt }) })
  const ok = { ok: true, key: 'KEY id em-a', size: '800×600', [GLANCE_IMAGE]: { dataUrl: PNG, mime: 'image/png' } }
  const call = change([{ op: 'create', type: 'note' }])

  it('attaches the picture and key to a landed spatial edit, and the model gets an image part', async () => {
    const out = await withVisualReceipt(glanceWith(ok), call, { confirmed: true, createdIds: ['em-a'] })
    expect(out[GLANCE_IMAGE].dataUrl).toBe(PNG)
    expect(out.key).toBe('KEY id em-a')
    expect(JSON.stringify(out)).not.toContain('AAAA')
    const parts = toolMessageContent(out)
    expect(parts.filter((p) => p.type === 'image_url')).toHaveLength(1)
    expect(parts[1]).toEqual({ type: 'text', text: 'KEY id em-a' })
  })

  it('leaves the answer alone when the edit failed or was not spatial', async () => {
    const landed = { confirmed: true }
    expect(await withVisualReceipt(glanceWith(ok), call, { error: 'nope' })).toEqual({ error: 'nope' })
    expect(await withVisualReceipt(glanceWith(ok), call, { confirmed: false })).toEqual({ confirmed: false })
    expect(await withVisualReceipt(glanceWith(ok), change([{ op: 'show', ids: ['a'] }]), landed)).toBe(landed)
  })

  const noPicture = glanceWith({ ok: false })
  const throws = { receipt: async () => { throw new Error('x') } }

  it('says the picture is missing when a landed spatial edit could not be drawn', async () => {
    const landed = { confirmed: true, createdIds: ['em-a'] }
    for (const glance of [noPicture, throws]) {
      const out = await withVisualReceipt(glance, call, landed)
      expect(out).toEqual({ ...landed, visualReceipt: NO_VISUAL_RECEIPT })
      expect(out[GLANCE_IMAGE]).toBeUndefined()
      expect(out.key).toBeUndefined()
      // No picture: the tool message is plain JSON text, with the sentence in it.
      expect(JSON.parse(toolMessageContent(out)).visualReceipt).toBe(NO_VISUAL_RECEIPT)
    }
    expect(landed.visualReceipt).toBeUndefined()
    expect(NO_VISUAL_RECEIPT).toBe('no picture of this edit: it could not be drawn just now. glance to see it.')
  })

  it('a receipt that came is as before: the picture line, never the missing line', async () => {
    const out = await withVisualReceipt(glanceWith(ok), call, { confirmed: true })
    expect(out.visualReceipt).toBe('picture of what this edit changed (800×600), with its key')
  })

  it('says nothing about a picture when the edit was not spatial or did not land, even with no picture to draw', async () => {
    const landed = { confirmed: true }
    for (const glance of [noPicture, throws]) {
      expect(await withVisualReceipt(glance, change([{ op: 'show', ids: ['a'] }]), landed)).toBe(landed)
      expect(await withVisualReceipt(glance, change([{ op: 'update', id: 'a', text: 'hi' }]), landed)).toBe(landed)
      expect(await withVisualReceipt(glance, { name: 'mind_map', arguments: { action: 'rename_node' } }, landed)).toBe(landed)
      expect(await withVisualReceipt(glance, { name: 'observe_canvas', arguments: {} }, landed)).toBe(landed)
      expect(await withVisualReceipt(glance, call, { error: 'nope' })).toEqual({ error: 'nope' })
      expect(await withVisualReceipt(glance, call, { confirmed: false })).toEqual({ confirmed: false })
    }
  })
})

describe('the missing-picture line reaches the model', () => {
  const noPicture = { receipt: async () => ({ ok: false }) }
  const tool = (name) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } })
  const EDITS = [
    [{ name: 'change_board', arguments: { changes: [{ op: 'create', type: 'note', text: 'Hi' }] } }, { confirmed: true, createdIds: ['em-a'], counts: { create: 1 } }],
    [{ name: 'mind_map', arguments: { action: 'build_map', title: 'Plan' } }, { confirmed: true, success: true, createdIds: ['em-m'] }],
    [{ name: 'execute_canvas_program', arguments: { program: 'board.create({})' } }, { confirmed: true, mode: 'apply', applied: 1, confirmedCount: 1, createdIds: ['em-p'], summary: 'made 1' }],
  ]

  /** One edit through the real turn loop; gives back the tool message the model reads in the next round. */
  async function toolMessageFor(profile, [toolCall, raw]) {
    const hooks = empoweredTurn(profile, { glanceCap: 6 })
    let read = null
    let round = 0
    await runAgentLoop({
      messages: [{ role: 'user', content: 'put a note on the board' }],
      tools: EDITS.map(([edit]) => tool(edit.name)),
      llm: async ({ messages }) => {
        round += 1
        if (round === 1) return { content: '', toolCalls: [{ id: 'c1', ...toolCall }] }
        read ??= messages.find((m) => m.role === 'tool')?.content
        return { content: 'Done.', toolCalls: [] }
      },
      onToolCall: (tc) => hooks.answer(noPicture, true, tc, { ...raw }),
      sseWriter: { write: () => {} },
      maxRounds: 4,
    })
    return read
  }

  it.each(EDITS)('empowered $name: the tool message says no picture came', async (...edit) => {
    const content = await toolMessageFor({ id: 'empowered', empowered: true }, edit)
    expect(typeof content).toBe('string')
    expect(JSON.parse(content).visualReceipt).toBe(NO_VISUAL_RECEIPT)
  })

  it.each(EDITS)('skills $name: the tool message has no picture line', async (...edit) => {
    const content = await toolMessageFor({ id: 'skills' }, edit)
    expect(typeof content).toBe('string')
    expect(content).not.toContain('visualReceipt')
    expect(content).not.toContain('picture')
  })
})

describe('buildToolTrace', () => {
  it('writes one short line per tool call, the last six, with no raw JSON or image bytes', () => {
    const trace = buildToolTrace([
      { name: 'observe_canvas', success: true, result: { items: [1, 2, 3] } },
      { name: 'change_board', success: true, result: { counts: { create: 6, connect: 6, update: 0 }, summary: 'x' } },
      { name: 'glance', success: true, result: { ok: true, size: '1024×989', key: 'k' } },
      { name: 'glance', success: true, result: { ok: false, reason: 'nothing changed' } },
      { name: 'change_board', success: false, result: { error: `Nothing was changed: ${'long '.repeat(80)}` } },
      { name: 'web_search', success: true, result: { sources: [] } },
      { name: 'memory', success: true, result: {} },
    ], { glanceTargets: ['view', 'changes'] })
    expect(trace).toHaveLength(6)
    expect(trace.map((entry) => entry.summary)).toEqual([
      'change_board → 6 created, 6 connected',
      'glance(view) → ok 1024×989',
      'glance(changes) → failed: nothing changed',
      expect.stringMatching(/^change_board → failed: Nothing was changed/),
      'web_search → ok',
      'memory → ok',
    ])
    for (const entry of trace) expect(entry.summary.length).toBeLessThanOrEqual(140)
  })

  it('is empty for no tool calls', () => {
    expect(buildToolTrace([])).toEqual([])
    expect(buildToolTrace(undefined)).toEqual([])
  })
})

describe('tool lines come back onto the client history', () => {
  const trace = [{ tool: 'change_board', summary: 'change_board → 2 created' }]
  it('matches saved assistant rows by their words', async () => {
    const saved = [{ role: 'assistant', content: 'Made two.', toolTrace: trace }, { role: 'assistant', content: 'Other' }]
    const client = [{ role: 'user', content: 'go' }, { role: 'assistant', content: 'Made two.' }, { role: 'assistant', content: 'Other' }]
    expect(withSavedToolTrace(client, saved)[1].toolTrace).toEqual(trace)
    expect(withSavedToolTrace(client, saved)[2].toolTrace).toBeUndefined()
    expect(await historyWithToolTrace(client, async () => saved)).toEqual(withSavedToolTrace(client, saved))
    expect(await historyWithToolTrace(client, async () => { throw new Error('no') })).toEqual(client)
  })
})

describe('empoweredTurn: the hooks muse.js calls', () => {
  const edit = { name: 'change_board', arguments: { changes: [{ op: 'create' }] } }
  const glance = { receipt: async () => ({ ok: true, key: 'k', size: '1×1', [GLANCE_IMAGE]: { dataUrl: 'd' } }) }

  it('off (skills): every hook passes the turn through', async () => {
    const off = empoweredTurn({ id: 'skills' }, { glanceCap: 6 })
    expect(off.on).toBe(false)
    expect(off.glanceToolCap).toBeUndefined()
    expect(off.jevWaitMs(() => 900)).toBe(900)
    expect(off.jevArm(() => 'effort')).toBe('effort')
    const critic = async () => ({})
    expect(off.critic(critic)).toBe(critic)
    const history = [{ role: 'assistant', content: 'hi' }]
    expect(await off.history(history, async () => [{ role: 'assistant', content: 'hi', toolTrace: [{ tool: 'x', summary: 'x' }] }])).toBe(history)
    const result = { confirmed: true }
    expect(await off.answer(glance, true, edit, result)).toBe(result)
    off.sawToolCall({ name: 'glance', arguments: { target: 'view' } })
    expect(off.replyFields([{ name: 'glance', success: true, result: {} }])).toEqual({})
  })

  it('on (empowered): no Jev wait, keyword arm, no critic, a receipt, and a tool trace naming glance targets', async () => {
    const on = empoweredTurn({ id: 'empowered', empowered: true }, { glanceCap: 6 })
    expect(on.glanceToolCap).toBe(6)
    expect(on.jevWaitMs(() => 900)).toBe(0)
    expect(on.jevArm(() => 'effort')).toBe('keyword')
    expect(on.critic(async () => ({}))).toBeNull()
    expect((await on.answer(glance, true, edit, { confirmed: true })).visualReceipt).toMatch(/picture/)
    expect(await on.answer(glance, false, edit, { confirmed: true })).toEqual({ confirmed: true })
    const noPicture = { receipt: async () => ({ ok: false }) }
    expect((await on.answer(noPicture, true, edit, { confirmed: true })).visualReceipt).toBe(NO_VISUAL_RECEIPT)
    // Glance is not offered this turn (the model takes no pictures): no picture was due, so nothing is said.
    expect(await on.answer(noPicture, false, edit, { confirmed: true })).toEqual({ confirmed: true })
    const off = empoweredTurn({ id: 'skills' }, { glanceCap: 6 })
    const result = { confirmed: true }
    expect(await off.answer(noPicture, true, edit, result)).toBe(result)
    on.sawToolCall({ name: 'glance', arguments: { target: 'view' } })
    expect(on.replyFields([{ name: 'glance', success: true, result: {} }]).toolTrace[0].summary).toBe('glance(view) → ok')
  })
})
