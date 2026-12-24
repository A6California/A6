import { describe, expect, it } from 'vitest'
import {
  needsApproval,
  summarizeBatch,
  summarizeOperations,
  summarizeToolCall,
  withBulkApproval,
} from './bulk-approval.js'
import { buildStoreState } from './store-state.js'

function notes(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `n${i + 1}`, type: 'note', x: 100 + i * 220, y: 100, w: 200, h: 200, props: { content: `Idea ${i + 1}` },
  }))
}

describe('bulk edit approval', () => {
  it('counts by kind and keeps a few labels', () => {
    const summary = summarizeOperations([
      { actionType: 'create', params: { type: 'note', config: { text: 'Now' } } },
      { actionType: 'manipulate', params: { operation: 'move', targets: ['n1', 'n2'] } },
      { actionType: 'manipulate', params: { operation: 'delete', targets: ['n3'] } },
      { actionType: 'manipulate', params: { operation: 'delete', targets: ['f1', 'f2', 'f3'], params: { reason: 'replace-layout-template' } } },
    ], buildStoreState({ shapes: notes(3) }))
    expect(summary.counts).toEqual({ create: 1, move: 2, delete: 1, update: 3 })
    expect(summary.total).toBe(6) // the new note does not count
    expect(summary.labels).toEqual(['Idea 1', 'Idea 2', 'Idea 3', 'Now'])
  })

  it('leaves out the locked items the board will leave alone', () => {
    const [, second, third] = notes(3)
    const shapes = [{ ...notes(1)[0], locked: true }, second, third]
    const summary = (operations) => summarizeOperations(operations, buildStoreState({ shapes }))
    const deleting = summary([{ actionType: 'manipulate', params: { operation: 'delete', targets: ['n1', 'n2', 'n3'] } }])
    expect(deleting).toMatchObject({ counts: { delete: 2 }, total: 2, labels: ['Idea 2', 'Idea 3'] })
    expect(needsApproval(deleting)).toBe(false)
    expect(summary([
      { actionType: 'update', params: { id: 'n1', config: { x: 5 } } },
      { actionType: 'update', params: { id: 'n2', config: { x: 5 } } },
      { actionType: 'manipulate', params: { operation: 'style', targets: ['n1', 'n3'], params: { parentId: null } } },
    ])).toMatchObject({ counts: { update: 2 }, labels: ['Idea 2', 'Idea 3'] })
  })

  it('leaves out the items of a locked group, and counts a locked item that goes along with its group', () => {
    const [first, second, third] = notes(3)
    const board = (groupLocked, itemLocked) => buildStoreState({ shapes: [
      { id: 'g', type: 'group', x: 0, y: 0, w: 500, h: 100, props: {}, locked: groupLocked },
      { ...first, parentId: 'g', locked: itemLocked }, { ...second, parentId: 'g' }, third,
    ] })
    const count = (operation, state) => summarizeOperations([{ actionType: 'manipulate', params: { operation, targets: ['g', 'n1', 'n2', 'n3'], params: { dx: 5, dy: 0 } } }], state).counts
    expect(count('delete', board(true, false))).toMatchObject({ delete: 1 })
    expect(count('move', board(true, false))).toMatchObject({ move: 1 })
    expect(count('delete', board(false, true))).toMatchObject({ delete: 3 })
    expect(count('move', board(false, true))).toMatchObject({ move: 4 })
    expect(summarizeOperations([{ actionType: 'update', params: { id: 'n1', config: { x: 5 } } }], board(true, false)).total).toBe(0)
  })

  it('asks at 8 changes or 3 deletes, not below', () => {
    const at = (counts) => needsApproval({ counts: { create: 0, update: 0, move: 0, delete: 0, ...counts }, total: Object.values(counts).reduce((a, b) => a + b, 0) })
    expect(at({ move: 7 })).toBe(false)
    expect(at({ move: 8 })).toBe(true)
    expect(at({ delete: 2 })).toBe(false)
    expect(at({ delete: 3 })).toBe(true)
    expect(at({ create: 20 })).toBe(false)
    expect(at({ create: 20, move: 7 })).toBe(false)
  })

  it('adds up single-shape edits across calls in one step, asks once, and resets on the next step', async () => {
    const events = []
    const ran = []
    let stepKey = 'task:1'
    const { resolveApproval } = await import('./bulk-approval.js')
    const execute = withBulkApproval(async (tc) => { ran.push(tc.arguments.id || tc.name); return { ok: true } }, {
      toolCtx: { getStoreState: () => buildStoreState({ shapes: notes(12) }) },
      sseWriter: { write: (event) => { events.push(event); if (event.type === 'approval_request') setTimeout(() => resolveApproval(event.approvalId, true), 0) } },
      getStepKey: () => stepKey,
    })
    for (let i = 1; i <= 7; i += 1) await execute({ name: 'update_shape', arguments: { id: `n${i}`, props: { x: 0 } } })
    expect(events).toHaveLength(0)
    await execute({ name: 'update_shape', arguments: { id: 'n8', props: { x: 0 } } })
    const asks = events.filter((e) => e.type === 'approval_request')
    expect(asks).toHaveLength(1)
    expect(asks[0]).toMatchObject({ total: 8, alreadyApplied: 7 })
    await execute({ name: 'update_shape', arguments: { id: 'n9', props: { x: 0 } } })
    expect(events.filter((e) => e.type === 'approval_request')).toHaveLength(1)
    // New notes never ask.
    await execute({ name: 'create_shape', arguments: { type: 'note' } })
    stepKey = 'task:2'
    for (let i = 1; i <= 7; i += 1) await execute({ name: 'edit_shape_content', arguments: { shapeId: `n${i}`, edits: [] } })
    expect(events.filter((e) => e.type === 'approval_request')).toHaveLength(1)
    expect(ran).toHaveLength(17)
  })

  it('reads by name only the classic tools that do not write through a batch', () => {
    const storeState = buildStoreState({ shapes: notes(10) })
    const getStoreState = () => storeState
    const program = { version: 1, steps: [{ op: 'deleteShapes', ids: ['n1', 'n2', 'n3'] }] }
    // These all send a batch, which is counted when it is sent.
    expect(summarizeToolCall({ name: 'execute_canvas_program', arguments: { program } }, { getStoreState })).toBeNull()
    expect(summarizeToolCall({ name: 'change_board', arguments: { changes: [{ op: 'delete', ids: ['n1', 'n2', 'n3'] }] } }, { getStoreState })).toBeNull()
    expect(summarizeToolCall({ name: 'update_shape', arguments: { changes: [{ target: 'n1', set: {} }] } }, { getStoreState })).toBeNull()
    expect(summarizeToolCall({ name: 'canvas_bash_apply', arguments: { shapeIds: ['n1'] } }, { getStoreState })).toBeNull()
    expect(summarizeToolCall({ name: 'create_shape', arguments: { type: 'note' } }, { getStoreState })).toBeNull()
    expect(summarizeToolCall({ name: 'delete_shapes', arguments: { ids: ['n1'] } }, { getStoreState }).counts.delete).toBe(1)
  })

  it('runs small calls straight through and waits for Apply on bulk ones', async () => {
    const events = []
    const ran = []
    const sseWriter = { write: (event) => events.push(event) }
    const execute = withBulkApproval(async (tc) => { ran.push(tc.name); return { ok: true } }, {
      toolCtx: { getStoreState: () => buildStoreState({ shapes: notes(4) }) },
      sseWriter,
    })
    expect(await execute({ name: 'delete_shapes', arguments: { ids: ['n1'] } })).toEqual({ ok: true })
    expect(events).toHaveLength(0)

    const { resolveApproval } = await import('./bulk-approval.js')
    const pending = execute({ name: 'delete_shapes', arguments: { ids: ['n1', 'n2', 'n3'] } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const request = events.find((e) => e.type === 'approval_request')
    expect(request.counts.delete).toBe(4) // the earlier single delete counts toward the step
    resolveApproval(request.approvalId, true)
    expect(await pending).toEqual({ ok: true })
    expect(ran).toEqual(['delete_shapes', 'delete_shapes'])
    expect(events.at(-1)).toMatchObject({ type: 'approval_settled', outcome: 'approved' })
  })

  it('does not count shapes Em made earlier in the turn, through any tool', async () => {
    const storeState = buildStoreState({ shapes: notes(2) })
    const events = []
    const execute = withBulkApproval(async (tc) => {
      // Like the client bridge: a confirmed create joins the turn's store.
      if (tc.name === 'create_shape') storeState.shapes[tc.arguments.id] = { id: tc.arguments.id, type: 'note', x: 0, y: 900, w: 200, h: 200, props: {} }
      return { ok: true }
    }, {
      toolCtx: { getStoreState: () => storeState },
      sseWriter: { write: (event) => events.push(event) },
    })
    for (const id of ['own1', 'own2', 'own3', 'own4']) await execute({ name: 'create_shape', arguments: { id } })
    await execute({ name: 'delete_shapes', arguments: { ids: ['own1'] } })
    await execute({ name: 'execute_canvas_program', arguments: { program: { version: 1, steps: [{ op: 'deleteShapes', ids: ['own2', 'own3'] }] } } })
    for (let i = 0; i < 8; i += 1) await execute({ name: 'update_shape', arguments: { id: 'own4', props: { x: i } } })
    expect(events).toHaveLength(0)
    // An id that was never seen still counts, and the board's own notes always do.
    const pending = execute({ name: 'delete_shapes', arguments: { ids: ['own4', 'ghost', 'n1', 'n2'] } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(events.find((e) => e.type === 'approval_request')).toMatchObject({ counts: { delete: 3 } })
    const { resolveApproval } = await import('./bulk-approval.js')
    resolveApproval(events[0].approvalId, false)
    expect(await pending).toMatchObject({ declined: true })
  })

  it('Stop while the card is open cancels the change', async () => {
    const controller = new AbortController()
    const events = []
    const execute = withBulkApproval(async () => ({ ok: true }), {
      toolCtx: { getStoreState: () => buildStoreState({ shapes: notes(4) }) },
      sseWriter: { write: (event) => events.push(event) },
      signal: controller.signal,
    })
    const pending = execute({ name: 'delete_shapes', arguments: { ids: ['n1', 'n2', 'n3', 'n4'] } })
    controller.abort()
    expect(await pending).toMatchObject({ declined: true, applied: 0 })
  })
})

describe('approval on the batch, for any tool that writes', () => {
  const answer = (events, approve) => ({
    write: async (event) => {
      events.push(event)
      if (event.type === 'approval_request') {
        const { resolveApproval } = await import('./bulk-approval.js')
        setTimeout(() => resolveApproval(event.approvalId, approve), 0)
      }
    },
  })
  const setup = ({ approve = true, rule = 'bulk', shapes = notes(12) } = {}) => {
    const storeState = buildStoreState({ shapes })
    const sent = []
    const events = []
    const bridge = { async applyCanvasBatch(batch) { sent.push(batch); return { success: true, applied: batch.operations.length } } }
    const toolCtx = { getStoreState: () => storeState }
    const execute = withBulkApproval(async (tc) => tc.write(toolCtx.clientBridge), { toolCtx, sseWriter: answer(events, approve), rule })
    toolCtx.clientBridge = execute.guardBridge(bridge)
    return { execute, sent, events, storeState }
  }
  const updates = (ids) => ({ operations: ids.map((id) => ({ actionType: 'update', params: { id, config: { color: 'red' } } })) })

  it('asks before a batch from a tool it has never heard of, and sends nothing when declined', async () => {
    const { execute, sent, events } = setup({ approve: false })
    const out = await execute({ name: 'some_skill_tool', write: (bridge) => bridge.applyCanvasBatch(updates(notes(10).map((n) => n.id))) })
    expect(events.find((e) => e.type === 'approval_request')).toMatchObject({ counts: { update: 10 } })
    expect(sent).toHaveLength(0)
    expect(out).toMatchObject({ declined: true, applied: 0 })
  })

  it('sends the batch once approved, and Apply covers the rest of the step', async () => {
    const { execute, sent, events } = setup({ approve: true })
    await execute({ name: 'change_board', write: (bridge) => bridge.applyCanvasBatch(updates(notes(9).map((n) => n.id))) })
    await execute({ name: 'change_board', write: (bridge) => bridge.applyCanvasBatch(updates(['n10', 'n11'])) })
    expect(events.filter((e) => e.type === 'approval_request')).toHaveLength(1)
    expect(sent).toHaveLength(2)
  })

  it('adds batch changes and single-shape tools up in one step', async () => {
    const { execute, events } = setup({ approve: false })
    await execute({ name: 'change_board', write: (bridge) => bridge.applyCanvasBatch(updates(['n1', 'n2', 'n3', 'n4', 'n5'])) })
    expect(events).toHaveLength(0)
    const out = await execute({ name: 'delete_shapes', arguments: { ids: ['n6', 'n7', 'n8'] }, write: async () => ({ ok: true }) })
    expect(events.find((e) => e.type === 'approval_request')).toMatchObject({ total: 8, alreadyApplied: 5 })
    expect(out).toMatchObject({ declined: true })
  })

  it('on the lean rule, asks only for 3+ deletes of the person\'s items', async () => {
    const { execute, sent, events } = setup({ approve: false, rule: 'deletes' })
    await execute({ name: 'change_board', write: (bridge) => bridge.applyCanvasBatch(updates(notes(12).map((n) => n.id))) })
    expect(events).toHaveLength(0)
    const out = await execute({
      name: 'change_board',
      write: (bridge) => bridge.applyCanvasBatch({ operations: [{ actionType: 'manipulate', params: { operation: 'delete', targets: ['n1', 'n2', 'n3'] } }] }),
    })
    expect(events.find((e) => e.type === 'approval_request')).toMatchObject({ counts: { delete: 3 } })
    expect(sent).toHaveLength(1)
    expect(out).toMatchObject({ declined: true })
  })

  it('does not count laying out or styling items the same batch creates', () => {
    const summary = summarizeBatch({
      goal: 'Add ten',
      operations: [
        ...Array.from({ length: 10 }, (_, i) => ({ actionType: 'create', params: { type: 'note', config: { id: `new-${i}`, content: 'x' } } })),
        { actionType: 'manipulate', params: { operation: 'layout', targets: Array.from({ length: 10 }, (_, i) => `new-${i}`) } },
      ],
    }, buildStoreState({ shapes: notes(2) }))
    expect(summary.total).toBe(0)
    expect(summary.counts.create).toBe(10)
    expect(summary.goal).toBe('Add ten')
  })

  it('a create that reuses an id on the board does not hide a later delete of it', () => {
    const summary = summarizeBatch({
      operations: [
        ...['n1', 'n2', 'n3'].map((id) => ({ actionType: 'create', params: { type: 'note', config: { id, content: 'x' } } })),
        { actionType: 'manipulate', params: { operation: 'delete', targets: ['n1', 'n2', 'n3'] } },
      ],
    }, buildStoreState({ shapes: notes(3) }))
    expect(summary.counts.delete).toBe(3)
    expect(needsApproval(summary, 'deletes')).toBe(true)
  })
})
