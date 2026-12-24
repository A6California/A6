import { describe, expect, it } from 'vitest'
import { BOARD_TIMEOUT_REASON, createTurnEditCheck, factualEditResult } from './editCheck.js'
import { describeEditCall, settleEdit } from './editsLanded.js'

const board = {
  shapes: {
    n1: { type: 'note', x: 0, y: 0, label: 'Launch', contentHash: 'a' },
    n2: { type: 'note', x: 300, y: 0, label: 'Beta', contentHash: 'b' },
  },
}
const create = (content, id = content) => ({ id, name: 'create_shape', arguments: { type: 'note', props: { content } } })
const ok = (id) => ({ id, type: 'note', confirmed: true })
const timedOut = { type: 'note', confirmed: false, error: BOARD_TIMEOUT_REASON }

describe('factualEditResult (the tool result the model sees)', () => {
  const settle = (call, result) => factualEditResult(settleEdit(describeEditCall(call, board), result), result)

  it('marks a confirmed edit as landed and leaves the rest as is', () => {
    expect(settle(create('Budget'), ok('real-1'))).toEqual({ ok: true, landed: true, id: 'real-1', type: 'note', confirmed: true })
  })

  it('says plainly that a timed-out create did not land, with no provisional id', () => {
    const shown = settle(create('Timeline'), { id: 'shape:note_fake', ...timedOut, note: 'ID is provisional — use observe_canvas to confirm' })
    expect(shown).toEqual({ ok: false, landed: false, reason: BOARD_TIMEOUT_REASON, type: 'note', confirmed: false })
  })

  it('never lets success: true stand next to a refusal', () => {
    const call = { id: 'a', name: 'connect_shapes', arguments: { from: 'n1', to: 'n2' } }
    const shown = settle(call, { success: true, id: 'shape:arrow_fake', confirmed: false, error: 'Canvas is read-only' })
    expect(shown).toEqual({ ok: false, landed: false, reason: 'Canvas is read-only', confirmed: false })
  })

  it('treats success: false with no error as not landed', () => {
    const call = { id: 'u', name: 'update_shape', arguments: { id: 'n1', props: { content: 'Launch v2' } } }
    expect(settle(call, { success: false })).toMatchObject({ ok: false, landed: false, reason: 'the board did not confirm it' })
  })

  it('reports a partial canvas program by count', () => {
    const call = { id: 'p', name: 'execute_canvas_program', arguments: { goal: 'Sprint board' } }
    const shown = settle(call, { confirmed: false, requested: 5, applied: 3, errors: ['Shape not found: x'] })
    expect(shown).toMatchObject({ ok: false, landed: false, reason: '3 of 5 changes applied; Shape not found: x', applied: 3, requested: 5 })
  })

  it('names the person\'s choice when an approval was declined', () => {
    const shown = settle(create('Budget'), { confirmed: false, declined: true, outcome: 'declined', summary: 'The user chose not to apply these changes.' })
    expect(shown).toMatchObject({ ok: false, landed: false, reason: 'the person chose not to apply it' })
  })

  it('leaves read tools and tools that report no confirmation untouched', () => {
    expect(factualEditResult(null, { shapes: [] })).toEqual({ shapes: [] })
    const call = { id: 'e', name: 'edit_shape_content', arguments: { shapeId: 'n1', content: 'x' } }
    const raw = { shapeId: 'n1', mode: 'replace' }
    expect(settle(call, raw)).toBe(raw)
  })
})

describe('createTurnEditCheck (the [Board check] line)', () => {
  it('is silent when every edit landed', () => {
    const check = createTurnEditCheck({ index: board })
    check.settle(create('Budget'), ok('r1'))
    check.settle(create('Timeline'), ok('r2'))
    expect(check.line()).toBeNull()
    expect(check.summary()).toEqual({ attempted: 2, landed: 2, missing: [] })
  })

  it('says how many landed and which did not, once', () => {
    const check = createTurnEditCheck({ index: board })
    check.settle(create('Budget'), ok('r1'))
    check.settle(create('Timeline'), timedOut)
    expect(check.line()).toBe('[Board check] 1 of 2 edits landed. "Timeline" not added (timed out).')
    expect(check.line()).toBeNull() // nothing new
  })

  it('names existing shapes by their text and caps the list', () => {
    const check = createTurnEditCheck({ index: board })
    check.settle({ id: 'a', name: 'connect_shapes', arguments: { from: 'n1', to: 'n2' } }, { confirmed: false, error: 'Canvas is read-only' })
    check.settle({ id: 'd', name: 'delete_shapes', arguments: { ids: ['n2'] } }, { confirmed: false, error: 'Canvas delete: timed out waiting for the board.' })
    for (const name of ['A', 'B']) check.settle(create(name), timedOut)
    expect(check.line()).toBe('[Board check] 0 of 4 edits landed. arrow "Launch → Beta" not added (error: Canvas is read-only); "Beta" still on the board (timed out); "A" not added (timed out); +1 more.')
  })

  it('updates once a retry lands, so the last word matches the board', () => {
    const check = createTurnEditCheck({ index: board })
    check.settle(create('Budget'), ok('r1'))
    check.settle(create('Timeline'), timedOut)
    expect(check.line()).toMatch(/1 of 2 edits landed/)
    check.settle(create('Timeline', 'retry'), ok('r2'))
    expect(check.line()).toBe('[Board check] 2 of 2 edits landed.')
    expect(check.line()).toBeNull()
  })
})

describe('place and edit_shape_content', () => {
  it('names only the placed notes the board did not confirm', () => {
    const check = createTurnEditCheck({ index: board })
    const call = { id: 'p', name: 'place', arguments: { intent: 'relative', anchorId: 'n1', content: ['Book the venue', 'Send invites'] } }
    const shown = check.settle(call, {
      ids: ['real-1'], count: 1, requested: 2, confirmed: false,
      error: '1 of 2 placed; timed out waiting for the board',
      notPlaced: [{ content: 'Send invites', reason: 'timed out waiting for the board' }],
    })
    expect(shown).toMatchObject({ ok: false, landed: false, reason: 'timed out waiting for the board', ids: ['real-1'] })
    expect(check.line()).toBe('[Board check] 1 of 2 edits landed. "Send invites" not added (timed out).')
  })

  it('counts a miss tried again once, as its latest attempt', () => {
    const check = createTurnEditCheck({ index: board })
    check.settle(create('Budget'), ok('r1'))
    check.settle(create('Timeline'), timedOut)
    check.settle(create('Timeline', 'again'), timedOut)
    expect(check.line()).toBe('[Board check] 1 of 2 edits landed. "Timeline" not added (timed out).')
  })

  it('reports a refused text edit on an existing shape by its name', () => {
    const check = createTurnEditCheck({ index: board })
    const call = { id: 'e', name: 'edit_shape_content', arguments: { shapeId: 'n2', content: 'Beta, week 2' } }
    check.settle(call, { ok: false, landed: false, reason: 'Canvas is read-only', shapeId: 'n2', confirmed: false, error: 'Canvas is read-only' })
    expect(check.line()).toBe('[Board check] 0 of 1 edit landed. "Beta" not updated (error: Canvas is read-only).')
  })
})

describe('image edits that did not land', () => {
  const settle = (call, result) => factualEditResult(settleEdit(describeEditCall(call, board), result), result)
  const fileReason = 'This image src is a local file path. The board cannot open it. Pass an https URL or an a6-asset:// vault file.'

  it('gives Em the file, size, tray, and stale reasons instead of "not confirmed"', () => {
    const image = (label) => ({ id: label, name: 'create_shape', arguments: { type: 'image', props: { content: label, src: 'x' } } })
    expect(settle(image('File'), { confirmed: false, error: fileReason }).reason).toBe(fileReason)
    expect(settle(image('Size'), {
      confirmed: false,
      error: 'This image is about 3.2 MB. The board rejects a data URL over 1.5 MB. Save it as a vault asset first.',
    }).reason).toMatch(/3\.2 MB/)
    expect(settle(image('Tray'), {
      confirmed: false,
      error: 'The tray or group "tray-9" is not on this board.',
    }).reason).toMatch(/tray-9/)
    const stale = settle(image('Rev'), { success: false, errors: ['Canvas rev mismatch: disk is 4, write had 2'] })
    expect(stale.reason).toMatch(/newer revision/)
    expect(stale.reason).not.toMatch(/not confirmed/)
    expect(stale.reason).not.toMatch(/did not apply/)
  })

  it('says a batch of eight image adds failed, and why, in the board check', () => {
    const check = createTurnEditCheck({ index: board })
    const call = { id: 'p', name: 'execute_canvas_program', arguments: { goal: 'Place the generated files' } }
    const shown = check.settle(call, {
      confirmed: false,
      requested: 8,
      applied: 0,
      errors: Array.from({ length: 8 }, () => fileReason),
    })
    expect(shown.reason).toBe(fileReason)
    expect(shown.reason).not.toMatch(/not confirmed/)
    expect(check.line()).toBe(`[Board check] 0 of 8 edits landed. "Place the generated files" (8 changes) not applied (error: ${fileReason}).`)
  })

  it('keeps a bridge timeout as a timeout, not a silent rejection', () => {
    const check = createTurnEditCheck({ index: board })
    const call = { id: 'p', name: 'execute_canvas_program', arguments: { goal: 'Place the images' } }
    const shown = check.settle(call, {
      confirmed: false,
      requested: 8,
      applied: 0,
      errors: ['Canvas batch timed out before client confirmation.'],
    })
    expect(shown.reason).toBe(BOARD_TIMEOUT_REASON)
    const line = check.line()
    expect(line).toMatch(/timed out/)
    expect(line).not.toMatch(/not confirmed/)
  })
})

describe('superseded pre-flight batch errors', () => {
  const badBatch = { id: 'b1', name: 'change_board', arguments: { changes: [{ op: 'mind_map', topic: 'Ideas' }] } }
  const preflightReject = { ok: false, confirmed: false, requested: 1, applied: 0, error: 'change 1: no op "mind_map"' }

  it('clears a pre-flight validation rejection (applied === 0) once a later board edit in the same turn confirms', () => {
    const check = createTurnEditCheck({ index: board })
    check.settle(badBatch, preflightReject)
    expect(check.line()).toMatch(/0 of 1 edit landed.*no op "mind_map"/)

    check.settle(
      { id: 'mm1', name: 'mind_map', arguments: { topic: 'Ideas' } },
      { id: 'root-1', confirmed: true },
    )
    expect(check.summary()).toEqual({ attempted: 1, landed: 1, missing: [] })
    expect(check.line()).toBe('[Board check] 1 of 1 edit landed.')
  })

  it('clears a pre-flight batch rejection when a later valid change_board batch confirms', () => {
    const check = createTurnEditCheck({ index: board })
    check.settle(badBatch, preflightReject)
    expect(check.line()).toMatch(/0 of 1 edit landed/)

    check.settle(
      { id: 'b2', name: 'change_board', arguments: { changes: [{ op: 'create', type: 'note', text: 'Ideas' }, { op: 'create', type: 'note', text: 'Next' }] } },
      { confirmed: true, requested: 2, applied: 2, createdIds: ['c1', 'c2'] },
    )
    expect(check.summary()).toEqual({ attempted: 2, landed: 2, missing: [] })
    expect(check.line()).toBe('[Board check] 2 of 2 edits landed.')
  })

  it('keeps real partial batch failures (applied > 0) visible even when a later edit confirms', () => {
    const check = createTurnEditCheck({ index: board })
    check.settle(
      { id: 'b1', name: 'change_board', arguments: { changes: [{ op: 'create', type: 'note', text: 'A' }, { op: 'create', type: 'note', text: 'B' }] } },
      { confirmed: false, requested: 2, applied: 1, errors: ['change 2 (create note "B"): Canvas is read-only'] },
    )
    check.settle(create('C'), ok('r3'))
    expect(check.summary()).toMatchObject({ attempted: 3, landed: 2 })
    expect(check.summary().missing).toHaveLength(1)
  })

  it('keeps declines, timeouts, and unrecovered batch errors visible', () => {
    const declined = createTurnEditCheck({ index: board })
    declined.settle(badBatch, { confirmed: false, declined: true, outcome: 'declined' })
    declined.settle(create('A'), ok('r1'))
    expect(declined.summary().missing).toHaveLength(1)

    const timed = createTurnEditCheck({ index: board })
    timed.settle(badBatch, { confirmed: false, requested: 1, applied: 0, errors: ['Canvas batch timed out before client confirmation.'] })
    timed.settle(create('A'), ok('r1'))
    expect(timed.summary().missing).toHaveLength(1)

    const unrecovered = createTurnEditCheck({ index: board })
    unrecovered.settle(badBatch, preflightReject)
    expect(unrecovered.summary()).toMatchObject({ attempted: 1, landed: 0 })
    expect(unrecovered.summary().missing).toHaveLength(1)
  })
})
