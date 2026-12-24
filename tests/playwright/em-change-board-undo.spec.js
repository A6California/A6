/**
 * One undo takes back what Em did, whatever it was.
 *
 * Undo is per action: everything Em changes in one reply is one action. The
 * city-notes spec in em-change-board.spec.js shows that for moves, words,
 * colours and deletes. These two are the cases a person would be most upset
 * to get half back: notes moved into a frame, and a document rewritten.
 *
 * How the board is opened and how Em's change list reaches it is in
 * helpers/emBoard.js.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, emChanges, undoOnce, stickyNote, frame, proofShot } from './helpers/emBoard.js'

test('One undo takes notes Em moved into a frame back out, to where they were', async ({ page }) => {
  await openBoard(page, [
    frame('done', 'Done', 760, 40, { w: 300, h: 300 }),
    stickyNote('ship', 'Ship the beta', 80, 80),
    stickyNote('fix', 'Fix the login bug', 80, 320),
    stickyNote('later', 'Plan the offsite', 360, 80),
  ])
  const before = await readBoard(page)

  await emChanges(page, [{ op: 'move', ids: ['ship', 'fix'], into: 'done' }], { goal: 'File the finished notes' })

  const moved = await readBoard(page)
  for (const note of moved.shapes(['ship', 'fix'])) {
    expect(note).toBelongTo(moved.shape('done'))
    expect(note).toSitInside(moved.shape('done'))
  }
  await proofShot(page, 'em-undo-frame-moved.png')

  await undoOnce(page)

  await expect.poll(async () => (await readBoard(page)).placesAndWords()).toEqual(before.placesAndWords())
  const undone = await readBoard(page)
  // Back out of the frame, not only back in place: the frame no longer owns them.
  expect(undone.insideFrame(undone.shape('done'))).toHaveLength(0)
  expect(undone.shape('done')).toHaveSize(300, 300)
  await proofShot(page, 'em-undo-frame-undone.png')
})

test('One undo brings back a document exactly as it was before Em rewrote it', async ({ page }) => {
  const plan = {
    id: 'plan',
    type: 'document',
    x: 80,
    y: 60,
    w: 480,
    h: 420,
    props: { title: 'Launch plan', content: '<h2>Goals</h2><ul><li><p>Ship it</p></li><li><p>Then rest</p></li></ul>' },
  }
  await openBoard(page, [plan, stickyNote('aside', 'Ask Ava about the poster', 640, 80)])
  await expect(page.locator('.nce-root li')).toHaveCount(2)
  const before = await readBoard(page)

  await emChanges(page, [{ op: 'update', id: 'plan', text: '## Risks\n\nThe launch slips a week.' }], { goal: 'Rewrite the plan' })

  await expect(page.locator('.nce-root h2', { hasText: 'Risks' })).toBeVisible()
  await expect(page.locator('.nce-root')).not.toContainText('Then rest')
  await proofShot(page, 'em-undo-document-rewritten.png')

  await undoOnce(page)

  // What the person sees: the old heading and both list items, and none of the new words.
  await expect(page.locator('.nce-root h2', { hasText: 'Goals' })).toBeVisible()
  await expect(page.locator('.nce-root li')).toHaveCount(2)
  await expect(page.locator('.nce-root')).not.toContainText('The launch slips')
  // What is stored: the same title, body and size as before, to the letter.
  const undone = await readBoard(page)
  expect(undone.shape('plan').props).toEqual(before.shape('plan').props)
  expect(undone.shape('plan')).toHaveSize(480, 420)
  expect(undone.shape('aside')).toSay('Ask Ava about the poster')
  await proofShot(page, 'em-undo-document-undone.png')
})
