/**
 * Two promises of the Apply card's count.
 *
 * Redrawing a page: the parts A6 drew are changed, and an item of the person's
 * that the redraw takes off the board counts as deleted, whatever the step
 * calls itself. Each redraw is compiled by the real compiler and applied by
 * the board engine, and the count is held to what is really gone.
 *
 * Counting is a trial: it leaves nothing behind in what the board rules
 * remember for undo.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { compileCanvasProgram } from '../server/agent-v2/canvas-program/compile.js'
import { compileChanges } from '../server/agent-v2/tools/changeBoard.js'
import { applyBoardBatch } from '../src/canvas-engine/core/boardEngine.js'
import { forgetGroupMemory } from '../src/canvas-engine/core/boardRules.js'
import { needsApproval, summarizeBatch } from '../src/runtime/bulk-approval.js'
import { buildStoreState } from '../src/runtime/store-state.js'

const item = (id, more = {}) => ({ id, type: 'note', x: 0, y: 0, w: 100, h: 100, zIndex: 1, pageId: 'page-1', parentId: null, props: { content: `Words ${id}` }, ...more })
const holder = (type, id, more = {}) => item(id, { type, w: 900, h: 700, zIndex: 0, props: { label: id }, ...more })
const inside = (parentId, ...ids) => ids.map((id) => item(id, { parentId }))
const boardOf = (list) => ({ shapes: Object.fromEntries(list.map((shape) => [shape.id, shape])), currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null })
const withItems = (board, ...list) => ({ ...board, shapes: { ...board.shapes, ...boardOf(list).shapes } })
const manipulate = (operation, targets, params) => ({ actionType: 'manipulate', params: { operation, targets, params } })
const update = (id, config) => ({ actionType: 'update', params: { id, config } })

beforeEach(() => forgetGroupMemory())

/** Count the steps, then apply them: the summary, the board after, and the ids that are gone from it. */
function countAndApply(board, operations, options) {
  const summary = summarizeBatch({ operations }, board, options)
  const { board: after, receipt } = applyBoardBatch(board, { operations })
  return { summary, after, receipt, gone: Object.keys(board.shapes).filter((id) => !after.shapes[id]).toSorted() }
}

const STEPS = [{ label: 'Mon', items: ['One', 'Two'] }, { label: 'Tue', items: ['Three'] }, { label: 'Wed', items: ['Four'] }]
const EMPTY = boardOf([])

function compose(board, change) {
  const compiled = compileChanges({ changes: [{ op: 'compose', recipe: 'timeline', ...change }] }, { shapes: board.shapes })
  expect(compiled.error).toBeUndefined()
  return compiled.operations
}

/** A timeline Em drew in an earlier turn, and the id of its page. */
function timeline() {
  const { after } = countAndApply(EMPTY, compose(EMPTY, { inputs: { title: 'Trip', steps: STEPS } }))
  const page = Object.values(after.shapes).find((shape) => !shape.parentId)
  return { board: after, page: page.id }
}

describe('a page redrawn in place', () => {
  it('a frame of the person\'s with four notes: the notes are gone, so the card asks', () => {
    const board = boardOf([holder('frame', 'plan'), ...inside('plan', 'a', 'b', 'c', 'd')])
    const { summary, gone, after } = countAndApply(board, compose(board, { replace: 'plan', inputs: { title: 'Trip', steps: STEPS } }))
    expect(gone).toEqual(['a', 'b', 'c', 'd'])
    expect(after.shapes.plan.type).toBe('frame')
    expect(summary.counts).toMatchObject({ delete: 4, update: 1 })
    expect(needsApproval(summary, 'deletes')).toBe(true)
  })

  it('a page Em drew: only the parts she drew change, also the ones the new page has no place for', () => {
    const { board, page } = timeline()
    const { summary, gone } = countAndApply(board, compose(board, { replace: page, inputs: { steps: STEPS.slice(0, 1) } }))
    expect(gone.length).toBeGreaterThan(2)
    expect(summary.counts).toMatchObject({ delete: 0, update: Object.keys(board.shapes).length })
    expect(needsApproval(summary, 'deletes')).toBe(false)
  })

  it('a page Em drew, with four notes the person put on it: the notes count, and are named first', () => {
    const { board: drawn, page } = timeline()
    const box = Object.values(drawn.shapes).find((shape) => shape.type === 'frame' && shape.parentId === page).id
    const board = withItems(drawn, ...inside(page, 'a', 'b'), ...inside(box, 'c', 'd'))
    const operations = compose(board, { replace: page, inputs: { steps: STEPS.slice(0, 2) } })
    const { summary, after } = countAndApply(board, operations)
    expect(['a', 'b', 'c', 'd'].filter((id) => after.shapes[id])).toEqual([])
    expect(summary.counts.delete).toBe(4)
    expect(summary.labels.toSorted()).toEqual(['Words a', 'Words b', 'Words c', 'Words d'])
    expect(needsApproval(summary, 'deletes')).toBe(true)
    // Notes Em made this turn are hers, in a redraw as in a plain delete.
    expect(summarizeBatch({ operations }, board, { isOwn: (id) => ['a', 'b'].includes(id) }).counts.delete).toBe(2)
  })

  it('groups count with what is in them, a locked note does not', () => {
    const { board: drawn, page } = timeline()
    const board = withItems(drawn, holder('group', 'g', { parentId: page }), ...inside('g', 'a', 'b'), item('pinned', { parentId: page, locked: true }))
    const { summary, after } = countAndApply(board, [manipulate('delete', [page], { reason: 'replace-layout-template' })])
    expect(after.shapes.pinned).toBeTruthy()
    expect(summary.counts.delete).toBe(3)
  })

  it('a text whose id the new page takes over is changed, not deleted, and once deleted stays deleted', () => {
    const board = boardOf([holder('frame', 'plan'), item('title', { type: 'text', parentId: 'plan' }), ...inside('plan', 'a')])
    const redraw = [
      manipulate('delete', ['plan', 'title', 'a'], { reason: 'replace-layout-template' }),
      { actionType: 'create', params: { type: 'frame', config: { id: 'plan', label: 'Plan' } } },
      { actionType: 'create', params: { type: 'text', config: { id: 'title', parentId: 'plan', content: 'Trip' } } },
    ]
    expect(countAndApply(board, redraw).summary.counts).toEqual({ create: 2, update: 2, move: 0, delete: 1 })
    expect(countAndApply(board, [...redraw, manipulate('delete', ['title'])]).summary.counts).toMatchObject({ update: 1, delete: 2 })
  })

  it('a tray staged again: its own parts change, the notes it took in from the person count', () => {
    const stage = (board, step) => {
      const compiled = compileCanvasProgram({ mode: 'commit', storeState: buildStoreState(board), program: { version: 1, steps: [{ op: 'stageArtifacts', ...step }] } })
      expect(compiled.errors || []).toEqual([])
      return compiled.operations
    }
    const start = boardOf([item('a'), item('b'), item('c')])
    const { after: board } = countAndApply(start, stage(start, { idPrefix: 'tray', adopt: ['a', 'b', 'c'], items: [{ kind: 'note', text: 'Hers' }, { kind: 'note', text: 'Also hers' }] }))
    const frame = Object.values(board.shapes).find((shape) => shape.type === 'frame').id
    const again = (step) => countAndApply(board, stage(board, { replaceFrameId: frame, items: [{ kind: 'note', text: 'Fresh' }], ...step }))
    expect(again({}).summary.counts.delete).toBe(3)
    // Deleting the old tray's frame takes the notes in it along, also ones named to stay: the count says what the board does.
    const { summary, gone } = again({ adopt: ['a', 'b', 'c'] })
    expect(summary.counts.delete).toBe(['a', 'b', 'c'].filter((id) => gone.includes(id)).length)
  })

  it('a template redrawn over its own page: the three notes the person put on it count, its own parts do not', () => {
    const template = (board, step) => {
      const compiled = compileCanvasProgram({ mode: 'commit', storeState: buildStoreState(board), program: { version: 1, steps: [{ op: 'applyTemplate', templateId: 'briefing-poster', ...step }] } })
      expect(compiled.ok).toBe(true)
      return compiled.operations
    }
    const content = { title: 'Atlas', thesis: 'Start small.', insight1: 'One thing to know.', insight2: 'Another thing.' }
    const { after } = countAndApply(EMPTY, template(EMPTY, { content }))
    const frame = Object.values(after.shapes).find((shape) => shape.type === 'frame').id
    const board = withItems(after, ...inside(frame, 'a', 'b', 'c'))
    const { summary } = countAndApply(board, template(board, { replaceFrameId: frame, content: { title: 'Atlas' } }))
    expect(summary.counts.delete).toBe(3)
  })
})

describe('items with no page on them', () => {
  const pageless = (list) => list.map(({ pageId: _pageId, ...rest }) => rest)

  it.each([
    ['a frame', pageless([holder('frame', 'plan'), ...inside('plan', 'a', 'b', 'c')])],
    ['a group', pageless([holder('group', 'plan'), ...inside('plan', 'a', 'b', 'c')])],
    ['a group with a page, its notes with none', [holder('group', 'plan'), ...pageless(inside('plan', 'a', 'b', 'c'))]],
    ['a group in a frame', [holder('frame', 'plan'), holder('group', 'g', { parentId: 'plan' }), ...pageless(inside('g', 'a', 'b', 'c'))]],
    ['a frame with a page, its notes with none', [holder('frame', 'plan'), ...pageless(inside('plan', 'a', 'b', 'c'))]],
  ])('%s: the count is what the engine takes', (_name, list) => {
    const { summary, gone } = countAndApply(boardOf(list), [manipulate('delete', ['plan'])])
    expect(summary.counts.delete).toBe(gone.length)
  })
})

describe('counting is a trial that leaves nothing behind', () => {
  const pair = (group) => [holder('group', group), ...inside(group, `${group}-1`, `${group}-2`)]
  const joining = (group) => applyBoardBatch(EMPTY, { operations: [{ actionType: 'create', params: { type: 'note', config: { id: 'new', content: 'x', parentId: group } } }] }).board

  it('a cancelled delete does not bring its group back on another board', () => {
    const board = boardOf(pair('g2'))
    expect(summarizeBatch({ operations: [manipulate('delete', ['g2-1'])] }, board).counts.delete).toBe(1)
    summarizeBatch({ operations: [manipulate('delete', ['g2'])] }, board)
    expect(Object.keys(joining('g2').shapes)).toEqual(['new'])
  })

  it('does not use up what a real undo needs, nor push it out', () => {
    const board = boardOf(pair('g2'))
    const { board: after } = applyBoardBatch(board, { operations: [manipulate('delete', ['g2-1'])] })
    expect(after.shapes.g2).toBeUndefined()
    // Reads it back, on trial.
    summarizeBatch({ operations: [update('g2-2', { parentId: 'g2' })] }, after)
    // Fills the memory well past its limit, on trial.
    const many = Array.from({ length: 250 }, (_, i) => `m${i}`)
    summarizeBatch({ operations: many.map((group) => manipulate('delete', [`${group}-1`])) }, boardOf(many.flatMap(pair)))
    const undone = applyBoardBatch(after, { operations: [update('g2-2', { parentId: 'g2' })] }).board
    expect(undone.shapes.g2?.type).toBe('group')
    expect(undone.shapes['g2-2'].parentId).toBe('g2')
  })

  it('keeps the memory when a step cannot be read', () => {
    applyBoardBatch(boardOf(pair('g2')), { operations: [manipulate('delete', ['g2-1'])] })
    const unreadable = { actionType: 'update', get params() { throw new Error('unreadable') } }
    expect(() => summarizeBatch({ operations: [manipulate('delete', ['x']), unreadable] }, boardOf(pair('x')))).toThrow('unreadable')
    expect(joining('g2').shapes.g2?.type).toBe('group')
  })
})

describe('steps with no effect on a later count', () => {
  it('the count is the receipt with moving, arranging, restyling and rewording in between, on 1,500 made-up boards', () => {
    let seed = 11
    const upTo = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n) }
    let deleted = 0
    for (let round = 0; round < 1500; round += 1) {
      forgetGroupMemory()
      const list = Array.from({ length: 14 }, (_, i) => {
        const more = { zIndex: i, x: upTo(900), y: upTo(900), locked: upTo(8) === 0, parentId: i && upTo(3) ? `s${upTo(Math.min(i, 5))}` : null }
        return i < 5 ? holder(upTo(2) ? 'frame' : 'group', `s${i}`, more) : item(`s${i}`, more)
      })
      let board = boardOf(list)
      const live = () => { const ids = Object.keys(board.shapes); return ids[upTo(ids.length)] }
      const some = () => [...new Set(Array.from({ length: 1 + upTo(4) }, live))]
      const makers = [
        () => manipulate('delete', some().slice(0, 2)),
        () => update(`s${5 + upTo(9)}`, { parentId: board.shapes[`s${upTo(5)}`]?.id ?? null }),
        () => manipulate('style', [`s${5 + upTo(9)}`], { parentId: board.shapes[`s${upTo(5)}`]?.id ?? null }),
        () => manipulate('move', some(), { dx: upTo(300), dy: upTo(300) }),
        () => manipulate('align', some(), { alignment: 'left' }),
        () => manipulate('distribute', some(), { axis: 'horizontal', spacing: 30 }),
        () => manipulate('layout', some(), { layout: 'grid', columns: 2, gap: 20 }),
        () => manipulate('bringToFront', some()),
        () => manipulate('style', some(), { fill: 'red' }),
        () => update(live(), { content: 'New words', x: upTo(900) }),
      ]
      const operations = []
      for (let left = 2 + upTo(6); left && Object.keys(board.shapes).length; left -= 1) {
        operations.push(makers[upTo(makers.length)]())
        board = applyBoardBatch(board, { operations: operations.slice(-1) }).board
      }
      forgetGroupMemory()
      const { summary, receipt } = countAndApply(boardOf(list), operations)
      expect({ round, count: summary.counts.delete }).toEqual({ round, count: receipt.deletedIds.length })
      deleted += receipt.deletedIds.length
    }
    expect(deleted).toBeGreaterThan(300)
  })
})
