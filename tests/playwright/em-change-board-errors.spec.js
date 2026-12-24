/**
 * What happens when a change Em sends has an error.
 *
 * "Error" means a change the board cannot carry out: an item that is not on
 * the board, or a change missing something it needs. It does not mean Em
 * misread what the person asked for; no test without a model can catch that.
 *
 * These specs run the real change tool against the real board (emSends in
 * helpers/emBoard.js), so the tool itself decides whether anything is sent.
 * No model is called.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, emSends, stickyNote } from './helpers/emBoard.js'

const board = () => [
  stickyNote('budget', 'Budget', 80, 80),
  stickyNote('timeline', 'Timeline', 400, 80),
  { id: 'box', type: 'primitive', x: 720, y: 80, w: 200, h: 120, props: { geo: 'rectangle', label: 'Owner', fill: '#ffffff' } },
]

test('If any part of a change Em sends has an error, none of that change lands', async ({ page }) => {
  await openBoard(page, board())
  const before = await readBoard(page)

  // The first change is fine. The second names a note that is not there.
  const { told, timesBoardWasAsked } = await emSends(page, [
    { op: 'update', id: 'budget', text: 'Budget 2027' },
    { op: 'move', ids: ['a-note-that-is-not-there'], x: 40, y: 40 },
  ])

  expect(told.error).toContain('Nothing was changed')
  expect(timesBoardWasAsked).toBe(0)
  // Not even the good part landed.
  expect((await readBoard(page)).all).toEqual(before.all)
})

test('Em is told every error at once, each by the number of the change it is in', async ({ page }) => {
  await openBoard(page, board())

  const { told } = await emSends(page, [
    { op: 'update', id: 'budget', text: 'Budget 2027' },
    { op: 'move', ids: ['a-note-that-is-not-there'], x: 40, y: 40 },
    { op: 'create', type: 'note' },
  ])

  expect(told.problems.map((problem) => problem.change)).toEqual([2, 3])
  expect(told.error).toContain('change 2')
  expect(told.error).toContain('is not on the board')
  expect(told.error).toContain('change 3')
  expect(told.error).toContain('a new note needs "text"')
})

test('Once Em fixes the list and sends it again, all of it lands', async ({ page }) => {
  await openBoard(page, board())
  await emSends(page, [
    { op: 'update', id: 'budget', text: 'Budget 2027' },
    { op: 'move', ids: ['a-note-that-is-not-there'], x: 40, y: 40 },
  ])

  const { told, timesBoardWasAsked } = await emSends(page, [
    { op: 'update', id: 'budget', text: 'Budget 2027' },
    { op: 'move', ids: ['timeline'], x: 400, y: 400 },
  ])

  expect(told.error).toBeUndefined()
  expect(told.confirmed).toBe(true)
  expect(timesBoardWasAsked).toBe(1)
  const after = await readBoard(page)
  expect(after.shape('budget')).toSay('Budget 2027')
  expect(after.shape('timeline')).toBeAt(400, 400)
})

test('When the board itself cannot carry out one change, the rest stays and Em is told which one', async ({ page }) => {
  await openBoard(page, board())

  // The list is well formed, so it is sent. The board cannot draw the second change.
  const { told, timesBoardWasAsked } = await emSends(page, [
    { op: 'update', id: 'budget', text: 'Budget 2027' },
    { op: 'update', id: 'box', stroke: 'not-a-colour' },
    { op: 'update', id: 'timeline', text: 'Timeline, revised' },
  ])

  expect(timesBoardWasAsked).toBe(1)
  // Em is not told it is done, and is told which change did not land.
  expect(told.confirmed).toBe(false)
  expect(told.errors).toHaveLength(1)
  expect(told.errors[0]).toContain('change 2')
  // The count agrees with the errors: two landed, one did not.
  expect(told.summary).toContain('2 of 3 steps landed; 1 did not')
  // The changes around it landed and stay.
  const after = await readBoard(page)
  expect(after.shape('budget')).toSay('Budget 2027')
  expect(after.shape('timeline')).toSay('Timeline, revised')
})
