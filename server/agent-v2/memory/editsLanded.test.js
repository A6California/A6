import { describe, expect, it } from 'vitest'
import { buildBoardIndex } from '../../../shared/boardIndex.js'
import { BOARD_NOTE_HEADER } from './boardSinceLastReply.js'
import {
  createEditLedger,
  describeEditCall,
  describeEditsNotLanded,
  joinBoardNote,
  settleEdit,
} from './editsLanded.js'

const note = (id, content, x = 0, y = 0) => ({ id, type: 'note', x, y, props: { content } })
const board = (...shapes) => buildBoardIndex({ shapes: Object.fromEntries(shapes.map((s) => [s.id, s])) })
const call = (name, args) => ({ id: `c-${name}`, name, arguments: args })

async function ledgerOf(index, steps, opts) {
  const edits = createEditLedger({ index })
  for (const [toolCall, result] of steps) {
    await edits.track(toolCall, async () => result)
  }
  return edits.finish(opts)
}

describe('edits landed', () => {
  const start = board(note('b', 'Budget'), note('r', 'Risks', 100))

  it('is silent when every edit landed', async () => {
    const ledger = await ledgerOf(start, [
      [call('create_shape', { type: 'note', props: { content: 'Timeline' } }), { id: 't', confirmed: true }],
      [call('update_shape', { id: 'b', props: { content: 'Budget: $40k' } }), { updated: 'b', confirmed: true }],
      [call('update_shape', { id: 'r', props: { x: 400, y: 0 } }), { updated: 'r', confirmed: true }],
    ])
    const after = board(note('b', 'Budget: $40k'), note('r', 'Risks', 400), note('t', 'Timeline'))
    const out = describeEditsNotLanded(ledger, { mark: after, current: after })
    expect(out.lines).toEqual([])
    expect(out.counts).toEqual({ attempted: 3, confirmed: 3, missing: 0 })
  })

  it('reports a timed-out update and an errored create, with the count', async () => {
    const ledger = await ledgerOf(start, [
      [call('create_shape', { type: 'note', props: { content: 'Timeline' } }), { id: 't', confirmed: true }],
      [call('update_shape', { id: 'b', props: { content: 'Budget: $40k' } }), { error: 'Canvas update timed out before client confirmation.', id: 'b' }],
      [call('create_shape', { type: 'note', props: { content: 'Owners' } }), { id: 'shape:note_x', confirmed: false, error: 'Frame not found' }],
    ])
    const after = board(note('b', 'Budget'), note('r', 'Risks', 100), note('t', 'Timeline'))
    const out = describeEditsNotLanded(ledger, { mark: after, current: after })
    expect(out.lines).toEqual([
      '- From your last reply, 2 of your 3 edits are not on the board: "Budget" not updated (timed out); "Owners" not added (error: Frame not found)',
    ])
    expect(out.counts).toEqual({ attempted: 3, confirmed: 1, missing: 2 })
  })

  it('treats an unconfirmed create that did appear on the board as landed', async () => {
    const ledger = await ledgerOf(start, [
      [call('create_shape', { type: 'note', props: { content: 'Timeline' } }), { id: 'shape:note_tmp', confirmed: false, note: 'ID is provisional' }],
    ])
    const after = board(note('b', 'Budget'), note('r', 'Risks', 100), note('real', 'Timeline'))
    expect(describeEditsNotLanded(ledger, { mark: after, current: after }).lines).toEqual([])
    const without = board(note('b', 'Budget'), note('r', 'Risks', 100))
    expect(describeEditsNotLanded(ledger, { mark: without, current: without }).lines).toEqual([
      '- From your last reply, your edit is not on the board: "Timeline" not added (timed out)',
    ])
  })

  it('reports a confirmed edit that was not on the board when the reply ended', async () => {
    const ledger = await ledgerOf(start, [
      [call('delete_shapes', { ids: ['r'] }), { deleted: 1, ids: ['r'], confirmed: true }],
    ])
    const out = describeEditsNotLanded(ledger, { mark: start, current: start })
    expect(out.lines).toEqual([
      '- From your last reply, your edit is not on the board: "Risks" still on the board (confirmed at the time, but not on the board when your reply ended)',
    ])
  })

  it('stays quiet when the edit landed and the user changed it afterwards', async () => {
    const ledger = await ledgerOf(start, [
      [call('create_shape', { type: 'note', props: { content: 'Timeline' } }), { id: 't', confirmed: true }],
    ])
    const endOfReply = board(note('b', 'Budget'), note('r', 'Risks', 100), note('t', 'Timeline'))
    // The user deleted it after the reply; the "since your last reply" note says so.
    expect(describeEditsNotLanded(ledger, { mark: endOfReply, current: start }).lines).toEqual([])
    // Without a mark there is no way to tell: say only what is true now.
    expect(describeEditsNotLanded(ledger, { mark: null, current: start }).lines).toEqual([
      '- From your last reply, your edit is not on the board: "Timeline" not added (confirmed at the time, but not on the board now)',
    ])
  })

  it('phrases Cancel, an unanswered card and Stop as the user\'s choice', async () => {
    const targets = ['b', 'r']
    const ledger = await ledgerOf(start, [
      [call('update_shape', { targets, operation: 'move', params: { dx: 50 } }), { confirmed: false, declined: true, outcome: 'declined' }],
      [call('delete_shapes', { ids: ['b'] }), { confirmed: false, declined: true, outcome: 'timeout' }],
      [call('edit_shape_content', { shapeId: 'r', content: 'Risks v2' }), { error: 'Stopped by the person.', stopped: true }],
    ])
    const out = describeEditsNotLanded(ledger, { mark: start, current: start })
    expect(out.lines).toEqual([
      '- The user chose not to apply: "Budget", "Risks"',
      '- Not applied, the approval went unanswered: "Budget"',
      '- The user stopped your last reply before these finished: "Risks"',
    ])
    expect(out.lines.join('\n')).not.toMatch(/fail/i)
  })

  it('marks calls still running at Stop as stopped', async () => {
    const edits = createEditLedger({ index: start })
    edits.track(call('create_shape', { type: 'note', props: { content: 'Late' } }), () => new Promise(() => {}))
    const ledger = edits.finish({ stopped: true })
    expect(ledger.entries[0]).toMatchObject({ kind: 'create', reason: 'stopped', confirmed: false })
    expect(describeEditsNotLanded(ledger, { mark: start, current: start }).lines).toEqual([
      '- The user stopped your last reply before these finished: "Late"',
    ])
  })

  it('drops a failed edit that was retried and confirmed in the same reply', async () => {
    const ledger = await ledgerOf(start, [
      [call('update_shape', { id: 'r', props: { color: 'red' } }), { error: 'Canvas update was not confirmed by the client.', id: 'r' }],
      [call('update_shape', { id: 'r', props: { color: 'red' } }), { updated: 'r', confirmed: true }],
    ])
    expect(describeEditsNotLanded(ledger, { mark: start, current: start }).lines).toEqual([])
  })

  it('drops a pre-flight batch rejection (applied === 0) superseded by a later confirmed edit', async () => {
    const ledger = await ledgerOf(start, [
      [call('change_board', { changes: [{ op: 'mind_map', topic: 'Ideas' }] }), { ok: false, confirmed: false, requested: 1, applied: 0, error: 'change 1: no op "mind_map"' }],
      [call('create_shape', { type: 'note', props: { content: 'Ideas' } }), { id: 't1', confirmed: true }],
    ])
    const after = board(note('b', 'Budget'), note('r', 'Risks', 100), note('t1', 'Ideas'))
    expect(describeEditsNotLanded(ledger, { mark: after, current: after }).lines).toEqual([])
  })

  it('caps names at three and counts the rest', async () => {
    const words = ['One', 'Two', 'Three', 'Four', 'Five']
    const ledger = await ledgerOf(start, words.map((w) => [
      call('create_shape', { type: 'note', props: { content: w } }), { id: `shape:${w}`, confirmed: false },
    ]))
    const [line] = describeEditsNotLanded(ledger, { mark: start, current: start }).lines
    expect(line).toBe('- From your last reply, none of your 5 edits are on the board: "One" not added (timed out); "Two" not added (timed out); "Three" not added (timed out); +2 more')
  })

  it('reports a canvas program by its goal and size', async () => {
    const ledger = await ledgerOf(start, [
      [call('execute_canvas_program', { goal: 'Q4 columns', program: {} }), {
        confirmed: false, requested: 12, applied: 0, errors: ['Canvas batch timed out before client confirmation.'],
      }],
    ])
    expect(describeEditsNotLanded(ledger, { mark: start, current: start }).lines).toEqual([
      '- From your last reply, none of your 12 edits are on the board: "Q4 columns" (12 changes) not applied (timed out)',
    ])
  })

  it('ignores reads, previews and undo', () => {
    expect(describeEditCall(call('observe_canvas', {}), start)).toBeNull()
    expect(describeEditCall(call('execute_canvas_program', { mode: 'preview' }), start)).toBeNull()
    expect(describeEditCall(call('update_shape', { operation: 'undo' }), start)).toBeNull()
  })

  it('does not call a rewrite to the same text "not updated"', () => {
    const entry = describeEditCall(call('update_shape', { id: 'b', props: { content: 'Budget' } }), start)
    expect(entry.content).toBeUndefined()
    const settled = settleEdit(entry, { updated: 'b', confirmed: true })
    expect(describeEditsNotLanded({ entries: [settled] }, { mark: start, current: start }).lines).toEqual([])
  })

  it('joins into the one observation block', () => {
    expect(joinBoardNote(null, [])).toBeNull()
    expect(joinBoardNote(null, ['- x'])).toBe(`${BOARD_NOTE_HEADER}\n- x`)
    expect(joinBoardNote(`${BOARD_NOTE_HEADER}\n- Added "A"`, ['- x'])).toBe(`${BOARD_NOTE_HEADER}\n- Added "A"\n- x`)
  })
})
