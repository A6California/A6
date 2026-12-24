/**
 * Deleting a frame deletes everything inside it. One undo brings the frame and
 * its notes back, with the notes still inside. One redo deletes them again.
 *
 * How the board is opened and read is in helpers/emBoard.js. Em does nothing here.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, undoOnce, stickyNote, frame, inFrame } from './helpers/emBoard.js'

/** Everything the board holds about every item. */
const everything = (board) => [...board.all].sort((a, b) => a.id.localeCompare(b.id))

const idsOn = async (page) => (await readBoard(page)).all.map((s) => s.id).sort()

async function clickFrameLabel(page, id) {
  const box = await page.locator(`.nce-shape[data-id="${id}"] .nce-frame__label`).boundingBox()
  await page.mouse.click(box.x + Math.min(20, box.width / 2), box.y + box.height / 2)
}

test('Delete on a frame takes the notes in it, and one undo brings all three back', async ({ page }) => {
  await openBoard(page, [
    frame('plan', 'Plan', 500, 200, { w: 560, h: 400 }),
    inFrame('plan', stickyNote('first', 'First idea', 540, 280)),
    inFrame('plan', stickyNote('second', 'Second idea', 800, 280)),
    stickyNote('outside', 'Not in the plan', 200, 250),
  ])
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.setCurrentTool('select')
    store.setSelection([])
  })
  await expect(page.locator('.nce-shape[data-id="second"]')).toBeVisible()
  await clickFrameLabel(page, 'plan')
  const selected = () => page.evaluate(() => [...window.__canvasStore().selectedIds])
  await expect.poll(selected, 'the frame is selected, alone').toEqual(['plan'])
  const before = await readBoard(page)

  await page.keyboard.press('Delete')
  await expect.poll(() => idsOn(page), 'the frame and both its notes are gone').toEqual(['outside'])
  await expect(page.locator('.nce-shape[data-id="first"]')).toHaveCount(0)

  await undoOnce(page)
  await expect.poll(() => idsOn(page), 'all three are back').toEqual(['first', 'outside', 'plan', 'second'])
  const undone = await readBoard(page)
  expect(undone.insideFrame(undone.shape('plan')).map((s) => s.id).sort(), 'the notes are inside the frame').toEqual(['first', 'second'])
  expect(everything(undone), 'the whole board is as it was').toEqual(everything(before))
  expect(await selected(), 'the frame is selected again').toEqual(['plan'])

  await page.keyboard.press('Control+Shift+Z')
  await expect.poll(() => idsOn(page), 'redo deletes all three again').toEqual(['outside'])
})
