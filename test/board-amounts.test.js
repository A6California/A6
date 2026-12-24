import { describe, expect, it } from 'vitest'
import { amountsInText, describeBoardAmounts, findSumProblems, formatAmount, parseNumber } from '../server/agent-v2/scene/boardAmounts.js'
import { buildEditResult, createEditResultTracker, editResultLines, findEditProblems } from '../server/agent-v2/scene/editResult.js'

// Test run 2026-11-21, S10: nine expense notes, two of them the same groceries.
const EXPENSES = [
  ['rent', 'Rent $1200'], ['groc1', 'Groceries $85.50'], ['groc2', 'Groceries $85.50'],
  ['dinner', 'Dinner out $62'], ['net', 'Internet $60'], ['gym', 'Gym $45'],
  ['taxi', 'Taxi $23.40'], ['netflix', 'Netflix $15.99'], ['coffee', 'Coffee $4.75'],
]

function expenseBoard() {
  const shapes = {}
  EXPENSES.forEach(([id, content], i) => {
    shapes[id] = { id, type: 'note', x: 40 + (i % 3) * 280, y: 40 + Math.floor(i / 3) * 280, w: 240, h: 240, props: { content: `<p>${content}</p>`, variant: 'sticky' } }
  })
  return shapes
}

/** The S10-2 board: three columns as frames, a subtotal in each frame's label. */
function groupedBoard(housingLabel) {
  const shapes = expenseBoard()
  const frame = (id, x, label) => ({ id, type: 'frame', x, y: 800, w: 304, h: 896, props: { label } })
  shapes.housing = frame('housing', -350, housingLabel)
  shapes.food = frame('food', -6, 'Food & drink ($152.25)')
  shapes.fun = frame('fun', 338, 'Fun & transport ($68.40)')
  for (const id of ['rent', 'net', 'netflix']) shapes[id].parentId = 'housing'
  for (const id of ['groc1', 'coffee', 'dinner']) shapes[id].parentId = 'food'
  for (const id of ['gym', 'taxi']) shapes[id].parentId = 'fun'
  return shapes
}

describe('amounts on the board are added up in code (S10)', () => {
  it('reads amounts with their currency, in the forms people write them', () => {
    expect(amountsInText('Rent $1,200.00')).toEqual([{ value: 1200, currency: '$' }])
    expect(amountsInText('Middag 1 250,50 kr')).toEqual([{ value: 1250.5, currency: 'kr' }])
    expect(amountsInText('NOK 300 and €3,5')).toEqual([{ value: 300, currency: 'kr' }, { value: 3.5, currency: '€' }])
    expect(amountsInText('5 apples, 12% tip, day 2')).toEqual([])
    expect(parseNumber('1,582.14')).toBe(1582.14)
    expect(formatAmount(1582.14, '$')).toBe('$1,582.14')
    expect(formatAmount(1200, 'kr')).toBe('1,200 kr')
  })

  it('gives the scene the true total of the nine expense notes, each one listed', () => {
    const lines = describeBoardAmounts(expenseBoard())
    expect(lines[0]).toBe('### Amounts on the board (added up by A6)')
    expect(lines[1]).toContain('9 items show one amount each, $1,582.14 in all')
    expect(lines[1]).toContain('Groceries $85.50; Groceries $85.50')
  })

  it('adds up each frame, and keeps a written total out of the sum', () => {
    const shapes = groupedBoard('Housing & bills')
    shapes.total = { id: 'total', type: 'note', x: 0, y: 2000, w: 240, h: 240, props: { content: 'Total $1,496.64' } }
    const lines = describeBoardAmounts(shapes)
    expect(lines).toContain('In "Housing & bills": 3 items, $1,275.99.')
    expect(lines).toContain('Not in a frame: 1 item, $85.50.')
    expect(lines).toContain('"Total $1,496.64" calls itself a total; it is not added in.')
    expect(lines[1]).toContain('$1,582.14 in all')
  })

  it('says nothing for a board with fewer than two amounts', () => {
    expect(describeBoardAmounts({ a: { id: 'a', type: 'note', props: { content: 'Rent $1200' } } })).toEqual([])
    expect(describeBoardAmounts({})).toEqual([])
  })

  it('finds a frame label whose subtotal its own items do not add up to (S10-2)', () => {
    const [problem] = findSumProblems(groupedBoard('Housing & bills ($1,320.99)'))
    expect(problem.rule).toBe('sum')
    expect(problem.message).toBe('housing "Housing & bills ($1,320.99)" says $1,320.99, but the 3 amounts inside it add up to $1,275.99')
    expect(findSumProblems(groupedBoard('Housing & bills ($1,275.99)'))).toEqual([])
  })

  it('finds a written total that the items beside it do not add up to', () => {
    const shapes = expenseBoard()
    shapes.total = { id: 'total', type: 'text', x: 0, y: 900, w: 200, h: 40, props: { content: 'Total: $1,517.14' } }
    const [problem] = findSumProblems(shapes)
    expect(problem.message).toContain('says $1,517.14, but the 9 amounts beside it add up to $1,582.14')
  })
})

describe('an edit answer names the sum it got wrong', () => {
  it('reports the wrong subtotal the edit wrote, not one that was there before', () => {
    const before = expenseBoard()
    const after = groupedBoard('Housing & bills ($1,320.99)')
    const touched = ['housing', 'food', 'fun', ...EXPENSES.map(([id]) => id)]
    const problems = findEditProblems(before, after, touched)
    expect(problems.map(p => p.rule)).toContain('sum')
    // Already wrong before an unrelated edit: not this edit's problem.
    expect(findEditProblems(after, { ...after, extra: { id: 'extra', type: 'note', x: 3000, y: 3000, w: 100, h: 100, props: { content: 'hi' } } }, ['extra'])).toEqual([])
    const lines = editResultLines(buildEditResult({ before, after, receipt: { ids: touched } }))
    expect(lines.some(line => line.startsWith('problem housing "Housing & bills ($1,320.99)" says $1,320.99'))).toBe(true)
  })
})

describe('an edit answer says how much the board changed (S4-2, B2)', () => {
  const steps = () => ({
    a: { id: 'a', type: 'primitive', x: 100, y: 100, w: 180, h: 80, props: { label: 'Start' } },
    b: { id: 'b', type: 'primitive', x: 100, y: 220, w: 180, h: 80, props: { label: 'Enter email' } },
  })

  it('says how many items moved and the largest move', () => {
    const before = steps()
    const after = steps()
    after.b.y = 400
    const result = buildEditResult({ before, after, receipt: { ids: ['a', 'b'] } })
    expect(result.moved).toEqual({ count: 1, largest: 180 })
    expect(editResultLines(result)).toContain('moved 1 item, the largest move 180px')
    expect(result.problems).toBeUndefined()
  })

  it('calls a few-pixel nudge what it is: the board looks the same', () => {
    const before = steps()
    const after = steps()
    after.a.x = 103
    after.b.y = 224
    const result = buildEditResult({ before, after, receipt: { ids: ['a', 'b'] } })
    expect(result.problems.map(p => p.rule)).toEqual(['barelyChanged'])
    expect(editResultLines(result)).toContain('problem this edit barely changed the board: no item moved more than 4px, so it looks the same as before')
  })

  it('does not call a small move barely changed when something else changed too', () => {
    const before = steps()
    const after = steps()
    after.a.x = 103
    after.b.props = { label: 'Enter email & password' }
    expect(buildEditResult({ before, after, receipt: { ids: ['a', 'b'] } }).problems).toBeUndefined()
  })

  it('answers an edit that left the board as it was with "did not change", but not a show', async () => {
    const board = steps()
    const tracker = createEditResultTracker({ readBoard: async () => structuredClone(board), startShapes: board })
    const call = { name: 'change_board', arguments: { changes: [{ op: 'arrange', ids: ['a', 'b'] }] } }
    const answer = await tracker.run(call, async () => ({ success: true, applied: 2, confirmed: true, summary: '2 moved; shown to the person. One undo step.' }))
    expect(answer.result).toEqual({ layout: 'settled', items: [], unchanged: true })
    expect(answer.summary).toBe('Accepted, but the board did not change: everything was already where this edit put it.')
    expect(editResultLines(answer.result)).toContain('the board did not change: nothing was made, moved, edited or deleted')
    const show = { name: 'change_board', arguments: { changes: [{ op: 'show', ids: ['a'], how: 'highlight' }] } }
    const shown = await tracker.run(show, async () => ({ success: true, confirmed: true, summary: 'shown to the person.' }))
    expect(shown.result).toBeUndefined()
    expect(shown.summary).toBe('shown to the person.')
    const zoom = { name: 'change_board', arguments: { changes: [{ op: 'zoom', ids: ['a'] }] } }
    const zoomed = await tracker.run(zoom, async () => ({ success: true, confirmed: true, summary: 'no changes; shown to the person.' }))
    expect(zoomed.result).toBeUndefined()
    expect(zoomed.summary).toBe('no changes; shown to the person.')
  })
})
