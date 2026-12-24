/**
 * change_board takes the classic text edits (append, bold, highlight) and
 * showing items (zoom, highlight, select), so Lean + skill tools keeps what
 * edit_shape_content, transform_content and navigate_canvas did (Espen, Nov 14 2026).
 */
import { describe, expect, it } from 'vitest'
import { compileChanges, handler } from './changeBoard.js'
import { describeEditCall, settleEdit } from '../memory/editsLanded.js'
import { boardStyled, itemPropsWrite } from '../../../test/support/oneStepBridge.js'

const board = () => ({
  a: { id: 'a', type: 'note', x: 0, y: 0, w: 240, h: 240, props: { content: 'Risks and IDEO notes' } },
  b: { id: 'b', type: 'note', x: 300, y: 0, w: 240, h: 240, props: { content: 'Process' } },
  box: { id: 'box', type: 'primitive', x: 0, y: 400, w: 160, h: 100, props: { geo: 'rectangle', label: 'Step' } },
})

function makeCtx(shapes) {
  const calls = { batches: [], updates: [], navigate: [], select: [] }
  const ctx = {
    getStoreState: () => ({ shapes }),
    clientBridge: {
      // A text edit reaches the board as its own one-step list: kept apart from the list change_board compiles.
      async applyCanvasBatch(batch) {
        const write = itemPropsWrite(batch)
        if (write) { calls.updates.push({ id: write.id, patch: { props: write.props } }); return boardStyled(write.id) }
        calls.batches.push(batch)
        return { success: true, applied: batch.operations.length, operationResults: batch.operations.map(() => ({ success: true })) }
      },
      async navigate(action, params) { calls.navigate.push({ action, params }) },
      async selectShapes(ids) { calls.select.push(ids) },
    },
  }
  return { ctx, calls }
}

const bodyOf = (update) => update.patch.props.htmlContent || update.patch.props.content

describe('change_board text edits', () => {
  it('appends to a note without sending the old body back', async () => {
    const { ctx, calls } = makeCtx(board())
    const out = await handler({ changes: [{ op: 'update', id: 'a', append: '- Call Sam' }] }, ctx)
    expect(out.confirmed).toBe(true)
    expect(calls.batches).toEqual([])
    expect(calls.updates).toHaveLength(1)
    expect(bodyOf(calls.updates[0])).toMatch(/Risks and IDEO notes/)
    expect(bodyOf(calls.updates[0])).toMatch(/Call Sam/)
  })

  it('makes words bold, and colours them when asked', async () => {
    const { ctx, calls } = makeCtx(board())
    const out = await handler({ changes: [{ op: 'update', id: 'a', bold: 'IDEO', markColor: 'red' }] }, ctx)
    expect(out.confirmed).toBe(true)
    expect(bodyOf(calls.updates[0])).toMatch(/<strong[^>]*>IDEO<\/strong>/)
    expect(bodyOf(calls.updates[0])).toMatch(/red/)
  })

  it('highlights each word given', async () => {
    const { ctx, calls } = makeCtx(board())
    await handler({ changes: [{ op: 'update', id: 'a', highlight: ['Risks', 'IDEO'] }] }, ctx)
    expect(calls.updates).toHaveLength(2)
    expect(bodyOf(calls.updates[1])).toMatch(/<mark[^>]*>Risks<\/mark>/)
    expect(bodyOf(calls.updates[1])).toMatch(/<mark[^>]*>IDEO<\/mark>/)
  })

  it('runs a look change on the board first, then the text edit', async () => {
    const { ctx, calls } = makeCtx(board())
    const out = await handler({ changes: [{ op: 'update', id: 'a', fontSize: 18, bold: 'IDEO' }] }, ctx)
    expect(out.confirmed).toBe(true)
    expect(calls.batches).toHaveLength(1)
    expect(calls.updates).toHaveLength(1)
    expect(out.counts.update).toBe(1)
  })

  it('says when the words are not in the text, instead of reporting done', async () => {
    const { ctx } = makeCtx(board())
    const out = await handler({ changes: [{ op: 'update', id: 'a', bold: 'nowhere' }] }, ctx)
    expect(out.confirmed).toBe(false)
    expect(out.errors?.[0]).toMatch(/change 1/)
  })

  it('refuses append with a whole new text, or on an item with no text', () => {
    const both = compileChanges({ changes: [{ op: 'update', id: 'a', text: 'New', append: 'more' }] }, { shapes: board() })
    expect(both.error).toMatch(/not both/)
    const shape = compileChanges({ changes: [{ op: 'update', id: 'box', bold: 'Step' }] }, { shapes: board() })
    expect(shape.error).toMatch(/no text/)
  })
})

describe('change_board show', () => {
  it('zooms to items by default, gently, and changes nothing on the board', async () => {
    const { ctx, calls } = makeCtx(board())
    const out = await handler({ changes: [{ op: 'show', ids: ['a', 'b'] }] }, ctx)
    expect(out.confirmed).toBe(true)
    expect(calls.batches).toEqual([])
    expect(calls.navigate).toEqual([{ action: 'camera_focus_on_shape', params: { shape_id: 'a', shape_ids: ['a', 'b'], gentle: true } }])
  })

  // A6-626: "the real fail was not to zoom gently". A show keeps the person's
  // zoom when the items fit and selects nothing; fit is the explicit refit.
  it('refits the view to the items only when asked with how "fit"', async () => {
    const { ctx, calls } = makeCtx(board())
    const out = await handler({ changes: [{ op: 'show', ids: ['a', 'b'], how: 'fit' }] }, ctx)
    expect(out.confirmed).toBe(true)
    expect(calls.navigate).toEqual([{ action: 'camera_focus_on_shape', params: { shape_id: 'a', shape_ids: ['a', 'b'] } }])
    await handler({ changes: [{ op: 'fit', ids: ['b'] }] }, ctx)
    expect(calls.navigate[1]).toEqual({ action: 'camera_focus_on_shape', params: { shape_id: 'b', shape_ids: ['b'] } })
  })

  it('highlights a group with a label, and selects', async () => {
    const { ctx, calls } = makeCtx(board())
    await handler({ changes: [{ op: 'show', ids: ['a', 'b'], how: 'highlight', label: 'Risks?' }, { op: 'select', ids: ['b'] }] }, ctx)
    expect(calls.navigate).toEqual([{ action: 'highlight_group', params: { shape_ids: ['a', 'b'], label: 'Risks?' } }])
    expect(calls.select).toEqual([['b']])
  })

  it('shows new items after they are made', async () => {
    const { ctx, calls } = makeCtx(board())
    const out = await handler({ changes: [{ op: 'create', type: 'note', text: 'New', ref: 'n' }, { op: 'show', ids: ['n'] }] }, ctx)
    expect(calls.batches).toHaveLength(1)
    expect(calls.navigate[0].params.shape_ids).toEqual(out.createdIds)
  })

  it('names an id that is not on the board', () => {
    const out = compileChanges({ changes: [{ op: 'show', ids: ['ghost'] }] }, { shapes: board() })
    expect(out.error).toMatch(/ghost/)
  })
})

// Espen, Nov 15 2026: "can you zoom to it?" moved the view, yet the turn read
// "2 edits didn't land: error" and Em said the zoom failed. A call that only
// shows items reported 0 of 0 steps, which the edit check reads as a miss.
describe('change_board show is counted as a step that landed', () => {
  const settled = (args, out) => settleEdit(describeEditCall({ name: 'change_board', arguments: args }, null), out)

  it('a show-only call has landed for the edit check', async () => {
    const { ctx } = makeCtx(board())
    const args = { changes: [{ op: 'show', ids: ['a'] }] }
    const out = await handler(args, ctx)
    expect(out).toMatchObject({ confirmed: true, requested: 1, applied: 1 })
    expect(out.errors).toBeUndefined()
    expect(settled(args, out).confirmed).toBe(true)
  })

  it('waits for the board and names a view move it refused', async () => {
    const { ctx } = makeCtx(board())
    ctx.clientBridge.navigateAndConfirm = async () => ({ action: 'navigate', success: false, error: 'Unable to frame the requested shape' })
    const out = await handler({ changes: [{ op: 'show', ids: ['a'] }] }, ctx)
    expect(out).toMatchObject({ confirmed: false, requested: 1, applied: 0 })
    expect(out.errors[0]).toMatch(/Unable to frame/)
  })

  it('a board that answers late is not a failure: the move was sent', async () => {
    const { ctx } = makeCtx(board())
    ctx.clientBridge.navigateAndConfirm = async () => ({ id: null, _synthetic: true })
    const out = await handler({ changes: [{ op: 'show', ids: ['a'] }] }, ctx)
    expect(out).toMatchObject({ confirmed: true, applied: 1 })
  })
})

// Espen, Nov 15 2026: when Em places something, the view should move gently
// to it so the person sees it land (classic builders framed new work).
describe('change_board brings new work into view', () => {
  it('asks the board for a gentle frame of new top-level items', async () => {
    const { ctx, calls } = makeCtx(board())
    const out = await handler({ changes: [{ op: 'create', type: 'note', text: 'New' }] }, ctx)
    expect(calls.navigate).toEqual([{ action: 'camera_focus_on_shape', params: { shape_id: out.createdIds[0], shape_ids: out.createdIds, gentle: true } }])
  })

  it('says so when the view moved', async () => {
    const { ctx } = makeCtx(board())
    ctx.clientBridge.navigateAndConfirm = async () => ({ success: true, moved: true })
    const out = await handler({ changes: [{ op: 'create', type: 'note', text: 'New' }] }, ctx)
    expect(out.summary).toMatch(/view moved to show the new work/)
  })

  it('does not move the view on edits, or when the call already shows something', async () => {
    const { ctx, calls } = makeCtx(board())
    await handler({ changes: [{ op: 'update', id: 'a', text: 'Changed' }] }, ctx)
    expect(calls.navigate).toEqual([])
    await handler({ changes: [{ op: 'create', type: 'note', text: 'New' }, { op: 'show', ids: ['b'] }] }, ctx)
    expect(calls.navigate).toEqual([{ action: 'camera_focus_on_shape', params: { shape_id: 'b', shape_ids: ['b'], gentle: true } }])
  })

  it('a view that cannot move never fails the change', async () => {
    const { ctx } = makeCtx(board())
    ctx.clientBridge.navigateAndConfirm = async () => { throw new Error('gone') }
    const out = await handler({ changes: [{ op: 'create', type: 'note', text: 'New' }] }, ctx)
    expect(out.confirmed).toBe(true)
  })
})

describe('change_board inline marks (multicolor highlight + underline)', () => {
  it('applies mixed highlight colors and underlines on one item in a single change', async () => {
    const shapes = {
      t1: {
        id: 't1',
        type: 'text',
        x: 100,
        y: 100,
        w: 360,
        h: 120,
        props: { content: 'Hybrid setups result in missed discussions. GenAI can act as a co-developer.' },
      },
    }
    const { ctx } = makeCtx(shapes)
    const out = await handler({
      changes: [{
        op: 'update',
        id: 't1',
        marks: [
          { text: 'missed discussions', style: 'highlight', color: 'yellow' },
          { text: 'Hybrid setups', style: 'highlight', color: 'blue' },
          { text: 'co-developer', style: 'underline' },
        ],
      }],
    }, ctx)

    expect(out.confirmed).toBe(true)
    const html = shapes.t1.props.htmlContent
    expect(html).toContain('<mark data-color="#f6d45a" style="background-color: #f6d45a; color: #1a1a1a;">missed discussions</mark>')
    expect(html).toContain('<mark data-color="#cfe8ff" style="background-color: #cfe8ff; color: #1a1a1a;">Hybrid setups</mark>')
    expect(html).toContain('<u>co-developer</u>')
  })

  it('batches clearMarks + multiple marks on one shape into a single write', async () => {
    const shapes = {
      t1: {
        id: 't1',
        type: 'text',
        x: 100,
        y: 100,
        w: 360,
        h: 120,
        props: {
          content: 'Missed discussions and fragmented understanding. GenAI acts as a co-developer.',
          htmlContent: '<p><mark>Missed discussions and fragmented understanding.</mark> <u>GenAI</u> acts as a co-developer.</p>',
        },
      },
    }
    const { ctx, calls } = makeCtx(shapes)

    const out = await handler({
      changes: [{
        op: 'update',
        id: 't1',
        clearMarks: 'highlight',
        marks: [
          { text: 'Missed discussions', style: 'highlight', color: 'yellow' },
          { text: 'fragmented understanding', style: 'highlight', color: 'yellow' },
          { text: 'GenAI acts as a co-developer', style: 'highlight', color: 'purple' },
        ],
      }],
    }, ctx)

    expect(out.confirmed).toBe(true)
    expect(calls.updates).toHaveLength(1)
    expect(shapes.t1.props.htmlContent).toContain('<mark data-color="#e5d4ff"')
    expect(shapes.t1.props.htmlContent).not.toContain('<mark>Missed discussions')
  })

  it('supports shorthand underline on update', async () => {
    const shapes = {
      t1: {
        id: 't1',
        type: 'text',
        x: 100,
        y: 100,
        w: 360,
        h: 80,
        props: { content: 'Forward-looking vision of GenAI.' },
      },
    }
    const { ctx } = makeCtx(shapes)
    const out = await handler({ changes: [{ op: 'update', id: 't1', underline: 'Forward-looking vision' }] }, ctx)
    expect(out.confirmed).toBe(true)
    expect(shapes.t1.props.htmlContent).toContain('<u>Forward-looking vision</u>')
  })
})
