/**
 * What Em is told about a change, on the real board.
 *
 * Two promises. When Em cannot do something, she is told so and it is not
 * reported as done. After a change, she is told what landed and what
 * problems it caused, so she can check her own work before she says done.
 *
 * `emSends` runs the real change tool against the board and reads back what
 * the app would tell Em afterwards (helpers/emBoard.js). No model is called.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, emSends, stickyNote, frame, inFrame } from './helpers/emBoard.js'

// A frame with two notes in it, and one note on its own.
const board = () => [
  frame('plan', 'Plan', 0, 0, { w: 600, h: 400 }),
  inFrame('plan', stickyNote('alpha', 'Alpha', 40, 80)),
  inFrame('plan', stickyNote('beta', 'Beta', 320, 80)),
  stickyNote('gamma', 'Gamma', 800, 80),
]

// ── When Em cannot do something ─────────────────────────────────────────────

test('A look that does not fit the kind of item: Em is told why, and nothing changes', async ({ page }) => {
  await openBoard(page, board())
  const before = await readBoard(page)

  // Routing is how an arrow bends. A note has none.
  const { told, timesBoardWasAsked } = await emSends(page, [{ op: 'update', id: 'gamma', routing: 'elbow' }])

  expect(told.confirmed).toBe(false)
  expect(told.error).toContain('change 1')
  expect(told.error).toContain('routing and arrowheads are for arrows')
  expect(timesBoardWasAsked).toBe(0)
  expect((await readBoard(page)).shape('gamma')).toEqual(before.shape('gamma'))
})

test('A colour A6 cannot draw: Em is told which colour, and the note keeps its own', async ({ page }) => {
  await openBoard(page, board())
  const before = await readBoard(page)

  const { told } = await emSends(page, [{ op: 'update', id: 'gamma', color: 'not-a-colour' }])

  // Em is not told it is done, and is told what was wrong.
  expect(told.confirmed).toBe(false)
  expect(told.errors).toHaveLength(1)
  expect(told.errors[0]).toContain('change 1')
  expect(told.errors[0]).toContain('"not-a-colour" is not a colour A6 can draw')
  expect((await readBoard(page)).shape('gamma')).toHaveSameColourAs(before.shape('gamma'))
})

test('Words that are not in the text: Em is told they are not there, and the text is untouched', async ({ page }) => {
  await openBoard(page, board())

  // Gamma's text has no "Zebra" to make bold.
  const { told } = await emSends(page, [{ op: 'update', id: 'gamma', bold: 'Zebra' }])

  expect(told.confirmed).toBe(false)
  expect(told.errors).toEqual(['change 1 (bold on "gamma"): "Zebra" is not in its text'])
  expect((await readBoard(page)).shape('gamma')).toSay('Gamma')
})

// ── After a change ──────────────────────────────────────────────────────────

test('After a change, Em is told what landed and where', async ({ page }) => {
  await openBoard(page, board())

  const { told, afterwards } = await emSends(page, [
    { op: 'create', type: 'note', text: 'Delta' },
    { op: 'update', id: 'gamma', text: 'Gamma, revised' },
  ])

  expect(told.confirmed).toBe(true)
  const after = await readBoard(page)
  const [delta] = told.created
  // Both items are named, each with the place the board really gave it.
  expect(afterwards.landed).toEqual([delta.id, 'gamma'])
  const place = (shape) => `at ${Math.round(shape.x)},${Math.round(shape.y)}`
  expect(afterwards.lines.find((line) => line.includes('"Delta"'))).toContain(place(after.shape(delta.id)))
  expect(afterwards.lines.find((line) => line.includes('"Gamma, revised"'))).toContain(place(after.shape('gamma')))
  // A change that caused no trouble reports none.
  expect(afterwards.problems).toEqual([])
})

test('When a change leaves one item covering another, Em is told which two', async ({ page }) => {
  await openBoard(page, board())

  // Gamma is moved onto Alpha.
  const { told, afterwards } = await emSends(page, [{ op: 'move', ids: ['gamma'], x: 60, y: 100 }])

  // The move itself landed.
  expect(told.confirmed).toBe(true)
  expect(afterwards.problems).toEqual(['alpha note "Alpha" and gamma note "Gamma" cover each other'])
  // And she is asked to deal with it before she says done.
  expect(afterwards.lines.at(-1)).toBe('fix these in your next change, or say why they are as meant')
})

test('When a change leaves a note sticking out of its frame, Em is told which note and which frame', async ({ page }) => {
  await openBoard(page, board())

  // Beta is pushed past the right edge of the Plan frame.
  const { told, afterwards } = await emSends(page, [{ op: 'move', ids: ['beta'], dx: 200 }])

  expect(told.confirmed).toBe(true)
  expect(afterwards.problems).toEqual(['beta note "Beta" sticks out of plan frame "Plan", so the frame hides part of it'])
})

test('A problem that was already on the board is not blamed on the change', async ({ page }) => {
  // Alpha and Beta already overlap before Em does anything.
  await openBoard(page, [stickyNote('alpha', 'Alpha', 40, 80), stickyNote('beta', 'Beta', 120, 120), stickyNote('gamma', 'Gamma', 800, 80)])

  const { told, afterwards } = await emSends(page, [{ op: 'update', id: 'gamma', text: 'Gamma, revised' }])

  expect(told.confirmed).toBe(true)
  expect(afterwards.landed).toEqual(['gamma'])
  expect(afterwards.problems).toEqual([])
})
