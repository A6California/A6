/**
 * A working session with Em on one board: she makes things, moves a frame,
 * lines notes up, tidies and deletes, and the person takes each of those back
 * with one undo.
 *
 * Each of Em's replies is one change list, applied as one undo step. After
 * every undo the board must be where it was before that reply: the same
 * items, in the same places, with the same words, inside the same frames. At
 * the end, undoing everything in turn must leave the board as it started.
 *
 * The other change_board specs each prove one kind of change. This one
 * proves they hold together in the order a person would meet them, on a
 * board that already has a frame with notes in it. It is written against
 * the board's behaviour, not against how a change is carried out, so it
 * stays the same when the code that applies Em's changes is replaced.
 *
 * How the board is opened and how Em's change list reaches it is in
 * helpers/emBoard.js. No model is called.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, emChanges, undoOnce, stickyNote, frame, inFrame, proofShot } from './helpers/emBoard.js'

const START = [
  frame('ideas', 'Ideas', 60, 60, { w: 520, h: 300 }),
  inFrame('ideas', stickyNote('poster', 'Poster for the fair', 84, 120)),
  inFrame('ideas', stickyNote('stall', 'Book the stall', 320, 120)),
  stickyNote('budget', 'Budget: 400', 700, 80),
  stickyNote('helpers', 'Ask for helpers', 960, 140),
  stickyNote('old', 'Last year: rained', 760, 420),
]

/** Which frame or group every item sits in: undo must put items back in, or back out. */
const homes = (board) => board.all.map((s) => `${s.id}:${s.parentId ?? 'board'}`).sort()

/** Em replies once; one undo must take all of it back. */
async function replyThenUndo(page, changes, goal, check) {
  const before = await readBoard(page)
  await emChanges(page, changes, { goal })
  await check(await readBoard(page), before)
  await undoOnce(page)
  await expect.poll(async () => (await readBoard(page)).placesAndWords(), `undo of "${goal}"`).toEqual(before.placesAndWords())
  expect(homes(await readBoard(page)), `homes after undo of "${goal}"`).toEqual(homes(before))
  // Back on the board for the next reply, as if the person had redone it.
  await page.keyboard.press('Control+Shift+Z')
  await expect.poll(async () => (await readBoard(page)).placesAndWords(), `redo of "${goal}"`).not.toEqual(before.placesAndWords())
}

const offsetIn = (board, id, host) => [board.shape(id).x - board.shape(host).x, board.shape(id).y - board.shape(host).y]

test('A session of Em changes on one board: each reply lands, and each undo takes exactly that reply back', async ({ page }) => {
  await openBoard(page, START)
  const start = await readBoard(page)

  // 1. Em adds two notes to the loose ones.
  await replyThenUndo(page, [
    { op: 'create', type: 'note', text: 'Print flyers', x: 700, y: 640 },
    { op: 'create', type: 'note', text: 'Bring change', x: 960, y: 640 },
  ], 'Add two more to-dos', (after, before) => {
    expect(after.notes()).toHaveLength(before.notes().length + 2)
  })

  // 2. Em moves the frame: the notes inside keep their place in it.
  await replyThenUndo(page, [{ op: 'move', ids: ['ideas'], dx: 0, dy: 500 }], 'Move the ideas frame down', (after, before) => {
    expect(after.shape('ideas').y).toBe(before.shape('ideas').y + 500)
    expect(offsetIn(after, 'poster', 'ideas')).toEqual(offsetIn(before, 'poster', 'ideas'))
    expect(offsetIn(after, 'stall', 'ideas')).toEqual(offsetIn(before, 'stall', 'ideas'))
  })

  // 3. Em lines the loose notes up in a row.
  await replyThenUndo(page, [{ op: 'arrange', ids: ['budget', 'helpers', 'old'], layout: 'row', gap: 40 }], 'Line up the loose notes', (after) => {
    const [a, b, c] = after.shapes(['budget', 'helpers', 'old'])
    expect(a.y).toBe(b.y)
    expect(b.y).toBe(c.y)
  })

  // 4. Em files a loose note into the frame and rewrites another.
  await replyThenUndo(page, [
    { op: 'move', ids: ['helpers'], into: 'ideas' },
    { op: 'update', id: 'budget', text: 'Budget: 450' },
  ], 'File a note and fix the budget', (after) => {
    expect(after.shape('helpers')).toBelongTo(after.shape('ideas'))
    expect(after.shape('budget')).toSay('Budget: 450')
  })

  // 5. Em deletes the frame and the notes in it.
  await replyThenUndo(page, [{ op: 'delete', ids: ['ideas', 'poster', 'stall', 'helpers'] }], 'Clear the ideas frame', (after) => {
    expect(after.has('ideas')).toBe(false)
    expect(after.has('poster')).toBe(false)
    expect(after.has('helpers')).toBe(false)
    expect(after.has('budget')).toBe(true)
  })
  await proofShot(page, 'em-a-day-all-replies.png')

  // The person takes the whole session back, one reply at a time.
  for (let i = 0; i < 5; i += 1) await undoOnce(page)
  await expect.poll(async () => (await readBoard(page)).placesAndWords()).toEqual(start.placesAndWords())
  const end = await readBoard(page)
  expect(homes(end)).toEqual(homes(start))
  expect(end.insideFrame(end.shape('ideas')).map((s) => s.id).sort()).toEqual(['poster', 'stall'])
  await proofShot(page, 'em-a-day-all-undone.png')
})
