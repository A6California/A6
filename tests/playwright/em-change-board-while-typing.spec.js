/**
 * You are typing in a note while Em changes other things on the board.
 * Your words are not lost, and you are still typing in the same note.
 *
 * How the board is opened and how Em's change list reaches it is in
 * helpers/emBoard.js. No model is called.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, emChanges, stickyNote, startTypingIn, noteBeingTyped, wordsShowingIn } from './helpers/emBoard.js'

test('Your typing survives while Em changes other items on the board', async ({ page }) => {
  await openBoard(page, [
    stickyNote('mine', 'Call the', 80, 80, { w: 240, h: 240 }),
    stickyNote('idea-1', 'Pricing', 600, 80),
    stickyNote('idea-2', 'Launch date', 900, 300),
    stickyNote('idea-3', 'Old plan', 620, 500),
  ])

  await startTypingIn(page, 'mine')
  await page.keyboard.type(' supplier')

  // Em tidies, renames, removes and adds, none of it on the note being typed in.
  await emChanges(page, [
    { op: 'arrange', ids: ['idea-1', 'idea-2'], layout: 'row', x: 600, y: 80 },
    { op: 'update', id: 'idea-1', text: 'Pricing tiers', color: 'blue' },
    { op: 'delete', ids: ['idea-3'] },
    { op: 'create', type: 'note', text: 'Next step', ref: 'next' },
    { op: 'connect', from: 'idea-1', to: 'next' },
  ])

  // Still typing in the same note, and what was typed is still there.
  expect(await noteBeingTyped(page)).toBe('mine')
  expect(await wordsShowingIn(page, 'mine')).toContain('Call the supplier')

  // The next keystrokes land in the same place.
  await page.keyboard.type(' today')
  expect(await wordsShowingIn(page, 'mine')).toContain('Call the supplier today')

  // Once you stop typing, the board has kept every word.
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await readBoard(page)).shape('mine').props.content).toContain('Call the supplier today')
})
