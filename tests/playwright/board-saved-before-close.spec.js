/**
 * Your board is saved before any board closes.
 *
 * A6 saves a little while after you stop, not on every keystroke. So the
 * risky moment is leaving straight after a change: for another board, for
 * home, or by closing the window. In each case the change must already be in
 * your folder, not only in this window's own storage.
 *
 * "In your folder" is checked the way a person would notice it: a second
 * window with its own empty browser storage opens the same board and can
 * only show what the folder holds.
 */
import { expect, test } from '@playwright/test'

/** Longer than A6 waits after a change before it saves to the folder on its own. */
const SAVE_WAIT_MS = 4000

const boardIsOpen = (page) => page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })

async function openBoard(page, path) {
  await page.goto(path)
  await boardIsOpen(page)
}

/** Move to another place inside the app, as a click in the sidebar does. */
async function goTo(page, path) {
  await page.evaluate((p) => {
    window.history.pushState({}, '', p)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, path)
  await expect(page).toHaveURL(new RegExp(`${path.replace(/[/-]/g, '\\$&')}$`))
  await boardIsOpen(page)
}

/** Put a note on the board, the way the app does when a person adds one. */
const addNote = (page, id, text) => page.evaluate(({ id, text }) => {
  window.__canvasStore().addShape({ id, type: 'note', x: 120, y: 120, w: 200, h: 200, props: { content: text, variant: 'sticky', color: 'yellow' } })
}, { id, text })

const notesOn = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes)
  .filter((shape) => shape.type === 'note')
  .map((shape) => shape.props.content)
  .sort())

/** What a second window, with nothing remembered, shows for this board. */
async function notesInAFreshWindow(browser, path) {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await openBoard(page, path)
    return await notesOn(page)
  } finally {
    await context.close()
  }
}

/**
 * The folder holds these notes. Once a board or its window has closed, the
 * usual delayed save is cancelled with it, so only the save made on the way
 * out can have put them there. The look is repeated for a few seconds because
 * that save is still on its way when the board closes.
 */
async function expectFolderToHold(browser, path, notes) {
  await expect(async () => {
    expect(await notesInAFreshWindow(browser, path)).toEqual(notes)
  }).toPass({ timeout: 15_000 })
}

const newBoard = (name) => `/project/${name}-${Date.now()}`

test('A note added just before you open another board is saved', async ({ page, browser }) => {
  const board = newBoard('saved-on-leave')
  await openBoard(page, board)

  await addNote(page, 'last-thought', 'Written just before leaving')
  await goTo(page, newBoard('somewhere-else'))

  await expectFolderToHold(browser, board, ['Written just before leaving'])
})

test('A note added just before you go home is saved', async ({ page, browser }) => {
  const board = newBoard('saved-on-home')
  await openBoard(page, board)

  await addNote(page, 'last-thought', 'Written just before going home')
  await goTo(page, '/home')

  await expectFolderToHold(browser, board, ['Written just before going home'])
})

test('A change to a board you saved earlier is saved when you leave straight after', async ({ page, browser }) => {
  const board = newBoard('saved-twice')
  await openBoard(page, board)
  await addNote(page, 'first', 'Here from the start')
  // The first note is saved the ordinary way, after the usual wait.
  await page.waitForTimeout(SAVE_WAIT_MS)
  expect(await notesInAFreshWindow(browser, board)).toEqual(['Here from the start'])

  await addNote(page, 'second', 'Added just before leaving')
  await goTo(page, '/home')

  await expectFolderToHold(browser, board, ['Added just before leaving', 'Here from the start'])
})

test('A note added just before you close the window is saved', async ({ page, browser }) => {
  const board = newBoard('saved-on-close')
  await openBoard(page, board)

  await addNote(page, 'last-thought', 'Written just before closing')
  await page.close({ runBeforeUnload: true })

  await expectFolderToHold(browser, board, ['Written just before closing'])
})

test('When you come back to a board you left, it shows what you left', async ({ page }) => {
  const board = newBoard('come-back')
  await openBoard(page, board)

  await addNote(page, 'last-thought', 'Still here when I come back')
  await goTo(page, '/home')
  await goTo(page, board)

  // Now and then the board opens a moment before its notes arrive, so the
  // look allows a few seconds. They do arrive: nothing is lost.
  await expect.poll(() => notesOn(page)).toEqual(['Still here when I come back'])
})
