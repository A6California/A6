/**
 * After a change, Em is told when an item's text is cut off.
 *
 * The promise (docs/EM_POLICY.md, P7): an edit's answer lists the problems
 * that edit made, text that doesn't fit among them, so Em can check her own
 * work before she says done. A6-618: on 17 Nov a card with a locked size got
 * a long text, the text was cut off, and Em was told nothing.
 *
 * One test per kind of item that can show cut-off text, and one for each kind
 * that grows to its text instead, so Em is not told about a problem that is
 * not there. `emSends` runs the real change tool against the board and reads
 * back what the app would tell Em (helpers/emBoard.js). No model is called.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, emSends, stickyNote, card } from './helpers/emBoard.js'

const LONG = 'We met the team on Tuesday and agreed to ship the first version of the planner by the end of the month, '
  + 'with the calendar view, the shared notes, the reminders and the export to a printable page, and to test it with five families first.'

// A note that keeps the size it was given: the person resized it by hand.
const resizedByHand = (shape) => ({ ...shape, props: { ...shape.props, fixedHeight: true } })

// A shape with words on it.
const box = (id, label, x, y, { w = 160, h = 80, ...props } = {}) => ({
  id, type: 'primitive', x, y, w, h, props: { geo: 'rectangle', fill: '#7BB3D6', label, ...props },
})

const cutOff = (id, words) => `${id} ${words} has more text than its box can show`

// ── Notes ───────────────────────────────────────────────────────────────────

test('A card with a locked size gets more text than it can show: Em is told', async ({ page }) => {
  // The 17 Nov case.
  await openBoard(page, [card('plan', 'Plan', 0, 0, 240, 120)])

  const { told, afterwards } = await emSends(page, [{ op: 'update', id: 'plan', text: LONG }])

  expect(told.confirmed).toBe(true)
  // The card kept its size, so the words do not fit.
  expect((await readBoard(page)).shape('plan')).toMatchObject({ w: 240, h: 120 })
  expect(afterwards.problems).toEqual([cutOff('plan', 'note "We met the team on Tuesday an…"')])
  expect(afterwards.lines.at(-1)).toBe('fix these in your next change, or say why they are as meant')
})

test('A card the person resized by hand gets a long text from Em: A6 fits it again, and Em is told of no problem', async ({ page }) => {
  await openBoard(page, [resizedByHand({ id: 'plan', type: 'note', x: 0, y: 0, w: 240, h: 120, props: { content: 'Plan', variant: 'card', color: 'white' } })])

  const { afterwards } = await emSends(page, [{ op: 'update', id: 'plan', text: LONG }])

  // Em's own edit refits the card: it grows and its type steps down until the words fit.
  const after = (await readBoard(page)).shape('plan')
  expect(after.w).toBe(240)
  expect(after.h).toBeGreaterThan(120)
  expect(afterwards.problems).toEqual([])
})

test('A sticky note with a locked size gets more text than it can show: Em is told', async ({ page }) => {
  await openBoard(page, [stickyNote('idea', 'Idea', 0, 0, { fitPolicy: 'fixed' })].map((s) => ({ ...s, meta: { fitPolicy: 'fixed' } })))

  const { afterwards } = await emSends(page, [{ op: 'update', id: 'idea', text: LONG }])

  expect((await readBoard(page)).shape('idea')).toMatchObject({ w: 200, h: 200 })
  expect(afterwards.problems).toEqual([cutOff('idea', 'note "We met the team on Tuesday an…"')])
})

test('A card that can grow gets a long text: it grows, and Em is told of no problem', async ({ page }) => {
  await openBoard(page, [{ id: 'plan', type: 'note', x: 0, y: 0, w: 240, h: 120, props: { content: 'Plan', variant: 'card', color: 'white' } }])

  const { afterwards } = await emSends(page, [{ op: 'update', id: 'plan', text: LONG }])

  expect((await readBoard(page)).shape('plan').h).toBeGreaterThan(120)
  expect(afterwards.problems).toEqual([])
})

test('A card that grows as tall as A6 lets it and still cannot show its text: Em is told', async ({ page }) => {
  await openBoard(page, [{ id: 'plan', type: 'note', x: 0, y: 0, w: 240, h: 120, props: { content: 'Plan', variant: 'card', color: 'white' } }])

  const { afterwards } = await emSends(page, [{ op: 'update', id: 'plan', text: Array(8).fill(LONG).join('\n\n') }])

  // 800px is the tallest a card grows (src/canvas-engine/utils/noteContentFit.js).
  expect((await readBoard(page)).shape('plan').h).toBe(800)
  expect(afterwards.problems).toEqual([cutOff('plan', 'note "We met the team on Tuesday an…"')])
})

test('A short text in a card with a locked size: Em is told of no problem', async ({ page }) => {
  await openBoard(page, [card('plan', 'Plan', 0, 0, 240, 120)])

  const { afterwards } = await emSends(page, [{ op: 'update', id: 'plan', text: 'Ship the planner' }])

  expect(afterwards.problems).toEqual([])
})

// ── Shapes ──────────────────────────────────────────────────────────────────

test('A shape whose words are set at a size too big for it: Em is told', async ({ page }) => {
  await openBoard(page, [box('step', 'Plan', 0, 0, { labelFontSize: 24 })])

  const { afterwards } = await emSends(page, [{ op: 'update', id: 'step', text: 'Agree the first version with the families' }])

  expect(afterwards.problems).toEqual([cutOff('step', 'primitive "Agree the first version with …"')])
})

test('A shape that sizes its own words gets a longer label: they shrink to fit, and Em is told of no problem', async ({ page }) => {
  await openBoard(page, [box('step', 'Plan', 0, 0)])

  const { afterwards } = await emSends(page, [{ op: 'update', id: 'step', text: 'Agree the first version' }])

  expect(afterwards.problems).toEqual([])
})

test('A shape that sizes its own words gets more than fit even at the smallest size: Em is told', async ({ page }) => {
  await openBoard(page, [box('step', 'Plan', 0, 0)])

  const { afterwards } = await emSends(page, [{ op: 'update', id: 'step', text: LONG }])

  expect(afterwards.problems).toEqual([cutOff('step', 'primitive "We met the team on Tuesday an…"')])
})

// ── Text boxes ──────────────────────────────────────────────────────────────

test('A text box with a set height gets more text than it holds: A6 grows it, and Em is told of no problem', async ({ page }) => {
  await openBoard(page, [{ id: 'memo', type: 'text', x: 0, y: 0, w: 240, h: 40, props: { content: 'Memo', fontSize: 18, fixedHeight: true } }])

  const { afterwards } = await emSends(page, [{ op: 'update', id: 'memo', text: LONG }])
  await page.waitForTimeout(300)

  // The canvas unlocks a text box whose words overflow it (A6-317).
  const after = (await readBoard(page)).shape('memo')
  expect(after.h).toBeGreaterThan(40)
  expect(afterwards.problems).toEqual([])
})
