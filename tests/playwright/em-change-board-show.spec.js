/**
 * Em shows you what she means. Showing changes nothing on the board.
 *
 * How the board is opened and how Em's change list reaches it is in
 * helpers/emBoard.js. No model is called.
 */
import { test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'
import { expect, openBoard, readBoard, emChanges, stickyNote, viewOfBoard, selectedItems, outlineOnBoard } from './helpers/emBoard.js'

// Two notes in view, and two far off to the right, out of sight.
const board = () => [
  stickyNote('near-1', 'Budget', 80, 80),
  stickyNote('near-2', 'Timeline', 320, 80),
  stickyNote('far-1', 'Risk: supplier', 4200, 2600),
  stickyNote('far-2', 'Risk: launch date', 4440, 2600),
]

test('Em brings items into view by zooming to them, and nothing on the board changes', async ({ page }) => {
  await openBoard(page, board())
  const before = await readBoard(page)
  const viewBefore = await viewOfBoard(page)
  await expect(page.locator('.nce-shape[data-id="far-1"]')).not.toBeInViewport()

  await emChanges(page, [{ op: 'show', ids: ['far-1', 'far-2'] }])

  // The far notes were out of sight; now the person can see both.
  expect(await viewOfBoard(page)).not.toEqual(viewBefore)
  await expect(page.locator('.nce-shape[data-id="far-1"]')).toBeInViewport()
  await expect(page.locator('.nce-shape[data-id="far-2"]')).toBeInViewport()
  expect((await readBoard(page)).all).toEqual(before.all)
})

test('Em outlines the group she is talking about, with a label, and nothing on the board changes', async ({ page }) => {
  await openBoard(page, board())
  const before = await readBoard(page)

  await emChanges(page, [{ op: 'show', ids: ['near-1', 'near-2'], how: 'highlight', label: 'Planning' }])

  await expect(outlineOnBoard(page)).toBeVisible()
  await expect(outlineOnBoard(page)).toContainText('Planning')
  await page.screenshot({ path: proofPath('em-change-board-show-outline.png') })
  expect((await readBoard(page)).all).toEqual(before.all)
})

test('Em selects the items she means, and nothing on the board changes', async ({ page }) => {
  await openBoard(page, board())
  const before = await readBoard(page)

  await emChanges(page, [{ op: 'show', ids: ['near-1', 'near-2'], how: 'select' }])

  expect(await selectedItems(page)).toEqual(['near-1', 'near-2'])
  expect((await readBoard(page)).all).toEqual(before.all)
})

test('Showing an item does not let a change to it slip by: Em renames one note and shows another', async ({ page }) => {
  await openBoard(page, board())
  const before = await readBoard(page)

  await emChanges(page, [
    { op: 'update', id: 'near-1', text: 'Budget 2027' },
    { op: 'show', ids: ['near-2'], how: 'select' },
  ])

  const after = await readBoard(page)
  expect(after.shape('near-1')).toSay('Budget 2027')
  expect(after.shape('near-2')).toEqual(before.shape('near-2'))
  expect(await selectedItems(page)).toEqual(['near-2'])
})
