/**
 * Send to back and Lock from the right-click menu each take one undo to put back.
 *
 * How the board is opened and read is in helpers/emBoard.js. Em does nothing here.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, undoOnce, stickyNote } from './helpers/emBoard.js'

/** Everything the board holds about every item. */
const everything = (board) => [...board.all].sort((a, b) => a.id.localeCompare(b.id))

/**
 * Right-click a note away from the overlap and choose a menu item. The click
 * goes by its place on the page: once the note is selected, its selection
 * outline lies over it.
 */
async function chooseFromMenu(page, id, name) {
  const box = await page.locator(`.nce-shape[data-id="${id}"]`).boundingBox()
  await page.mouse.click(box.x + 160, box.y + 160, { button: 'right' })
  const menu = page.locator('.nce-context-menu')
  await expect(menu).toBeVisible()
  await menu.getByRole('button', { name }).click()
  await expect(menu).toBeHidden()
}

test('undo takes back Send to back, and then Lock, from the right-click menu', async ({ page }) => {
  await openBoard(page, [
    stickyNote('under', 'Under', 300, 250),
    stickyNote('over', 'Over', 400, 330),
  ])
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.setCurrentTool('select')
    store.setSelection([])
  })
  await page.waitForTimeout(200)
  const before = await readBoard(page)
  expect(before.shape('over').zIndex).toBeGreaterThan(before.shape('under').zIndex)

  await chooseFromMenu(page, 'over', 'Send to back')
  const sentBack = await readBoard(page)
  expect(sentBack.shape('over').zIndex, 'the note is lowest').toBeLessThan(sentBack.shape('under').zIndex)
  await undoOnce(page)
  await expect.poll(async () => everything(await readBoard(page)), 'the whole board is as it was').toEqual(everything(before))

  await chooseFromMenu(page, 'over', 'Lock')
  expect((await readBoard(page)).shape('over').locked, 'the note is locked').toBe(true)
  await undoOnce(page)
  await expect.poll(async () => (await readBoard(page)).shape('over').locked, 'the note is not locked').toBe(false)
  expect(everything(await readBoard(page)), 'the whole board is as it was').toEqual(everything(before))
})
