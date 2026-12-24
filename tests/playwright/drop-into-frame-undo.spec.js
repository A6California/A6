/**
 * A note dragged into a frame belongs to the frame. One undo takes it back out:
 * back in its old place, and no longer the frame's. One redo puts it in again,
 * and then moving the frame takes the note along.
 *
 * How the board is opened and read is in helpers/emBoard.js. Em does nothing here.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, undoOnce, stickyNote, frame } from './helpers/emBoard.js'

/** Everything the board holds about every item. */
const everything = (board) => [...board.all].sort((a, b) => a.id.localeCompare(b.id))

async function dragBy(page, from, dx, dy) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 10 })
  await page.mouse.up()
}

async function middleOfNote(page, id) {
  const box = await page.locator(`.nce-shape[data-id="${id}"]`).boundingBox()
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function frameLabel(page, id) {
  const box = await page.locator(`.nce-shape[data-id="${id}"] .nce-frame__label`).boundingBox()
  return { x: box.x + Math.min(20, box.width / 2), y: box.y + box.height / 2 }
}

test('a note dragged into a frame: undo takes it back out of the frame, redo puts it in again', async ({ page }) => {
  await openBoard(page, [
    frame('plan', 'Plan', 600, 200, { w: 480, h: 400 }),
    stickyNote('idea', 'An idea', 200, 250),
  ])
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.setCurrentTool('select')
    store.setSelection([])
  })
  await page.waitForTimeout(200)
  const before = await readBoard(page)
  expect(before.shape('idea').parentId).toBe(null)

  await dragBy(page, await middleOfNote(page, 'idea'), 520, 60)
  await expect.poll(async () => (await readBoard(page)).shape('idea').parentId, 'the note is in the frame').toBe('plan')
  const dropped = await readBoard(page)
  expect(dropped.shape('idea').x).toBeGreaterThan(before.shape('idea').x + 400)

  await undoOnce(page)
  await expect.poll(async () => (await readBoard(page)).shape('idea').x, 'the note is back in its place').toBe(before.shape('idea').x)
  const undone = await readBoard(page)
  expect(undone.shape('idea').parentId, 'the note is no longer in the frame').toBe(null)
  expect(everything(undone), 'the whole board is as it was').toEqual(everything(before))

  await page.keyboard.press('Control+Shift+Z')
  await expect.poll(async () => (await readBoard(page)).shape('idea').parentId, 'the note is in the frame again').toBe('plan')
  expect(everything(await readBoard(page)), 'the whole board is as it was after the drop').toEqual(everything(dropped))

  await dragBy(page, await frameLabel(page, 'plan'), 70, 90)
  await expect.poll(async () => (await readBoard(page)).shape('plan').x).not.toBe(dropped.shape('plan').x)
  const moved = await readBoard(page)
  const shift = (id) => [moved.shape(id).x - dropped.shape(id).x, moved.shape(id).y - dropped.shape(id).y]
  expect(shift('idea')[0], 'the note moved as far across as the frame').toBeCloseTo(shift('plan')[0], 3)
  expect(shift('idea')[1], 'and as far down').toBeCloseTo(shift('plan')[1], 3)
})
