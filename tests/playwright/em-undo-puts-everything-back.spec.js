/**
 * One undo of an Em reply puts back more than places and words.
 *
 * The session spec (em-a-day-on-one-board) holds that items, places and words
 * come back. This one holds the three things around them that a person also
 * sees: what they had selected, which item sits on top of which, and the box
 * of a group Em broke up.
 *
 * How the board is opened and how Em's change list reaches it is in
 * helpers/emBoard.js. No model is called.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, emChanges, planEmChanges, applyAsOneBatch, undoOnce, selectedItems, stickyNote, frame, inFrame } from './helpers/emBoard.js'

/** Which item sits on top of which, lowest first. */
const stack = (board) => [...board.all].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0)).map((s) => `${s.id}@${s.zIndex ?? 0}`)

/** Everything the board holds about every item. */
const everything = (board) => [...board.all].sort((a, b) => a.id.localeCompare(b.id))

test('Em deletes a note the person had selected: undo brings the note back and selects it again', async ({ page }) => {
  await openBoard(page, [
    stickyNote('keep', 'Keep this', 80, 80),
    stickyNote('drop', 'Old idea', 340, 80),
    stickyNote('other', 'Something else', 600, 80),
  ])
  await page.evaluate(() => window.__canvasStore().setSelection(['keep', 'drop']))
  expect(await selectedItems(page)).toEqual(['drop', 'keep'])

  await emChanges(page, [{ op: 'delete', ids: ['drop'] }], { goal: 'Remove the old idea' })
  expect((await readBoard(page)).has('drop')).toBe(false)
  expect(await selectedItems(page)).toEqual(['keep'])

  await undoOnce(page)
  await expect.poll(async () => (await readBoard(page)).has('drop')).toBe(true)
  expect(await selectedItems(page), 'the person has the same two notes selected as before the reply').toEqual(['drop', 'keep'])
})

test('Em lifts a frame to the top: undo puts the frame and the notes in it back where they were in the stack', async ({ page }) => {
  await openBoard(page, [
    frame('ideas', 'Ideas', 60, 60, { w: 520, h: 300 }),
    inFrame('ideas', stickyNote('poster', 'Poster', 84, 120)),
    inFrame('ideas', stickyNote('stall', 'Stall', 320, 120)),
    stickyNote('over', 'Sits on top of the frame', 400, 200),
    stickyNote('far', 'Elsewhere', 900, 80),
  ])
  const before = await readBoard(page)

  const result = await applyAsOneBatch(page, [
    { id: 'op-front', actionType: 'manipulate', params: { operation: 'bringToFront', targets: ['ideas'] } },
  ], 'Bring the ideas frame forward')
  expect(result.success, JSON.stringify(result).slice(0, 800)).toBe(true)
  const lifted = await readBoard(page)
  const top = Math.max(lifted.shape('over').zIndex ?? 0, lifted.shape('far').zIndex ?? 0)
  for (const id of ['ideas', 'poster', 'stall']) expect(lifted.shape(id).zIndex, `${id} is above the loose notes`).toBeGreaterThan(top)

  await undoOnce(page)
  await expect.poll(async () => stack(await readBoard(page)), 'every item is back at its own height in the stack').toEqual(stack(before))
})

test('Em deletes one of two grouped notes: undo brings the note back, in the same group, with the same box', async ({ page }) => {
  await openBoard(page, [
    stickyNote('a', 'First', 80, 80),
    stickyNote('b', 'Second', 340, 80),
    stickyNote('loose', 'Not in the group', 700, 80),
  ])
  await page.evaluate(() => window.__canvasStore().groupShapes(['a', 'b'], { id: 'pair' }))
  await page.evaluate(() => window.__canvasStore().setSelection(['pair']))
  const before = await readBoard(page)
  expect(before.shape('a').parentId).toBe('pair')

  // A group of one is no group: deleting one of the pair also lets the other note out.
  const plan = await planEmChanges(page, [{ op: 'delete', ids: ['b'] }], { goal: 'Remove the second note' })
  const result = await applyAsOneBatch(page, plan.operations, 'Remove the second note')
  expect(result.success, JSON.stringify(result).slice(0, 800)).toBe(true)
  expect((await readBoard(page)).has('b')).toBe(false)

  await undoOnce(page)
  await expect.poll(async () => (await readBoard(page)).has('b')).toBe(true)
  const after = await readBoard(page)
  expect(everything(after), 'every item, the group included, is exactly as it was').toEqual(everything(before))
  expect(await selectedItems(page), 'the group is selected again').toEqual(['pair'])
})
