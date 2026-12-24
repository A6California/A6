/**
 * The Apply card reads each step on the board the steps before it really leave.
 * These lists once gave a count below what the board engine then did, because
 * a step was left out of the trial or could not be read. Each is held to the
 * board engine's own result.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyBoardBatch } from '../src/canvas-engine/core/boardEngine.js'
import { forgetGroupMemory } from '../src/canvas-engine/core/boardRules.js'
import { needsApproval, summarizeBatch, withBulkApproval } from '../src/runtime/bulk-approval.js'

const base = (id, more) => ({ id, type: 'note', x: 0, y: 0, w: 100, h: 100, zIndex: 1, pageId: 'page-1', parentId: null, props: { content: `Words ${id}` }, ...more })
const frame = (id, more = {}) => base(id, { type: 'frame', w: 900, h: 700, zIndex: 0, props: { label: id }, ...more })
const node = (id, parentId, more = {}) => base(id, { type: 'mindnode', w: 168, h: 44, meta: { mindmap: { mapId: 'map', parentId, order: 1000 } }, ...more })
const boardOf = (list) => ({ shapes: Object.fromEntries(list.map((shape) => [shape.id, shape])), currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null })
const manipulate = (operation, targets, params) => ({ actionType: 'manipulate', params: { operation, targets, params } })
const update = (id, config) => ({ actionType: 'update', params: { id, config } })
const create = (type, config) => ({ actionType: 'create', params: { type, config } })
const clear = (id) => manipulate('delete', [id], { reason: 'replace-layout-template' })

function countAndApply(list, operations) {
  const board = boardOf(list)
  const summary = summarizeBatch({ operations }, board)
  const { board: after, receipt } = applyBoardBatch(board, { operations })
  return { summary, after, receipt, gone: Object.keys(board.shapes).filter((id) => !after.shapes[id]).toSorted() }
}

beforeEach(() => forgetGroupMemory())

describe('a step with no params', () => {
  const notes = ['n1', 'n2', 'n3', 'n4', 'n5'].map((id) => base(id))
  const operations = [{ actionType: 'update', params: null }, manipulate('delete', notes.map((n) => n.id))]

  it('does not stop the count of the steps after it', () => {
    const { summary, gone } = countAndApply(notes, operations)
    expect(gone).toHaveLength(5)
    expect(summary.counts.delete).toBe(5)
  })

  it('the card is shown before the board gets the list', async () => {
    const board = boardOf(notes)
    const applyCanvasBatch = vi.fn(async () => ({ success: true }))
    const asked = vi.fn()
    const sseWriter = { write: vi.fn() }
    const signal = AbortSignal.abort()
    const wrapped = withBulkApproval(async () => ({}), { toolCtx: { getStoreState: () => board }, sseWriter, signal, rule: 'deletes', onAsk: asked })
    const result = await wrapped.guardBridge({ applyCanvasBatch }).applyCanvasBatch({ operations })
    expect(asked).toHaveBeenCalledTimes(1)
    expect(applyCanvasBatch).not.toHaveBeenCalled()
    expect(result.declined).toBe(true)
  })
})

describe('a redraw followed by a mind map step', () => {
  it('a group the redraw drew again, taken apart by the branch that goes last, counts as gone', () => {
    const list = [frame('plan'), base('g', { type: 'group', parentId: 'plan', props: {} }), base('n1', { parentId: 'g' }), base('n2', { parentId: 'g' }), node('m1', null)]
    const operations = [
      clear('plan'),
      create('frame', { id: 'plan', label: 'Plan' }),
      create('group', { id: 'g', parentId: 'plan' }),
      create('note', { id: 'n1', parentId: 'g', content: 'One' }),
      update('m1', { parentId: 'g' }),
      { actionType: 'mindmap', params: { action: 'confirm_delete', nodeId: 'm1' } },
    ]
    const { summary, gone } = countAndApply(list, operations)
    expect(summary.counts.delete).toBe(gone.length)
    expect(gone).toContain('m1')
    expect(gone).toContain('n2')
  })
})

describe('a frame given a layout, then moved', () => {
  const locked = Array.from({ length: 8 }, (_, i) => base(`k${i}`, { parentId: 'f', locked: true }))
  const layout = { mode: 'stack', direction: 'column', gap: 16 }
  const move = manipulate('move', ['f', ...locked.map((k) => k.id)], { dx: 100, dy: 0 })

  it.each([
    ['by an update', update('f', { layout })],
    ['by a style step', manipulate('style', ['f'], { layout })],
  ])('%s: what the frame carries along is counted', (_name, first) => {
    const { summary, after } = countAndApply([frame('f'), ...locked], [first, move])
    const moved = locked.filter((k) => after.shapes[k.id].x !== k.x || after.shapes[k.id].y !== k.y).length
    expect(summary.counts.move).toBeGreaterThanOrEqual(moved)
    expect(summary.total).toBeGreaterThanOrEqual(moved + 1)
  })
})

describe('a mark an earlier step puts on the person\'s notes', () => {
  it('does not make them A6\'s own when the page is cleared for a redraw', () => {
    const list = [frame('plan'), ...['n1', 'n2', 'n3'].map((id) => base(id, { parentId: 'plan' }))]
    const operations = [...['n1', 'n2', 'n3'].map((id) => update(id, { meta: { source: 'layout:x' } })), clear('plan'), create('frame', { id: 'plan', label: 'Plan' })]
    const { summary, gone } = countAndApply(list, operations)
    expect(gone).toEqual(['n1', 'n2', 'n3'])
    expect(summary.counts.delete).toBe(3)
    expect(needsApproval(summary, 'deletes')).toBe(true)
  })
})

describe('new items named by an id beside their type', () => {
  it('rewording them in the same list is not a change to the person\'s board', () => {
    const operations = Array.from({ length: 8 }, (_, i) => [
      { actionType: 'create', params: { type: 'note', id: `new-${i}`, content: 'Draft' } },
      update(`new-${i}`, { content: 'Final' }),
    ]).flat()
    const { summary } = countAndApply([], operations)
    expect(summary.counts).toMatchObject({ create: 8, update: 0, move: 0, delete: 0 })
    expect(needsApproval(summary, 'bulk')).toBe(false)
  })
})
