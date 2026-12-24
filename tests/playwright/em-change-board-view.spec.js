/**
 * New work from Em lands where you can see it, and an edit leaves your view alone.
 *
 * When Em makes something out of sight, the view moves to it, so "Done" never
 * points at an empty screen. When she only edits what is already there, or
 * makes something you can already see, the view stays where you put it.
 *
 * Em's change list goes through the real change tool to the real board
 * (helpers/emBoard.js). No model is called.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, emSends, stickyNote, viewOfBoard, proofShot } from './helpers/emBoard.js'

// Two notes in view, and one far off to the right and down, out of sight.
const board = () => [
  stickyNote('budget', 'Budget', 80, 80),
  stickyNote('timeline', 'Timeline', 320, 80),
  stickyNote('far-risk', 'Risk: supplier', 4200, 2600),
]

const onScreen = (page, id) => page.locator(`.nce-shape[data-id="${id}"]`)
const newNote = (board, text) => board.notes().find((note) => note.props.content.includes(text))

test('A note Em makes out of sight brings the view to it', async ({ page }) => {
  await openBoard(page, board())
  const viewBefore = await viewOfBoard(page)

  const { told } = await emSends(page, [{ op: 'create', type: 'note', text: 'Risk: launch date', x: 4440, y: 2600 }])

  expect(told.error).toBeUndefined()
  const made = newNote(await readBoard(page), 'Risk: launch date')
  expect(made).toBeAt(4440, 2600)
  await expect(onScreen(page, made.id)).toBeInViewport()
  expect(await viewOfBoard(page)).not.toEqual(viewBefore)
  await proofShot(page, 'em-view-new-work-out-of-sight.png')
})

test('A note Em makes where you are already looking does not move the view', async ({ page }) => {
  await openBoard(page, board())
  await expect(onScreen(page, 'budget')).toBeInViewport()
  const viewBefore = await viewOfBoard(page)

  const { told } = await emSends(page, [{ op: 'create', type: 'note', text: 'Owners', x: 560, y: 80 }])

  expect(told.error).toBeUndefined()
  const made = newNote(await readBoard(page), 'Owners')
  await expect(onScreen(page, made.id)).toBeInViewport()
  // Long enough for a view move to have run its course, had one started.
  await page.waitForTimeout(800)
  expect(await viewOfBoard(page)).toEqual(viewBefore)
})

test('An edit to a note out of sight changes the note and leaves the view where it was', async ({ page }) => {
  await openBoard(page, board())
  await expect(onScreen(page, 'far-risk')).not.toBeInViewport()
  const viewBefore = await viewOfBoard(page)

  const { told } = await emSends(page, [{ op: 'update', id: 'far-risk', text: 'Risk: supplier is late', color: 'pink' }])

  expect(told.error).toBeUndefined()
  expect((await readBoard(page)).shape('far-risk')).toSay('Risk: supplier is late')
  await page.waitForTimeout(800)
  expect(await viewOfBoard(page)).toEqual(viewBefore)
  await expect(onScreen(page, 'far-risk')).not.toBeInViewport()
  await expect(onScreen(page, 'budget')).toBeInViewport()
})
