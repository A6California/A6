/**
 * Your edits survive the background service stopping.
 *
 * A6's window talks to a small service on your machine that writes boards to
 * your folder. If that service stops, the window keeps working, and what you
 * did meanwhile is written to the folder when the service is back. Nothing
 * you did while it was down is lost, and you do not have to do anything.
 *
 * "In the folder" is checked the way a person would notice it: a second
 * window with empty browser storage opens the same board and can only show
 * what the folder holds. This spec runs a runtime of its own so that stopping
 * it does not disturb the other specs.
 */
import { test, expect } from '@playwright/test'
import { startOwnRuntime } from './helpers/ownRuntime.js'

const PORT = Number(process.env.A6_PORT || 7390) + 21

let runtime
test.beforeAll(async () => { runtime = await startOwnRuntime(PORT) })
test.afterAll(async () => { await runtime?.remove() })

const ready = (page) => page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

const addNote = (page, id, text, x) => page.evaluate(({ id, text, x }) => {
  window.__canvasStore().addShape({ id, type: 'note', x, y: 120, w: 200, h: 200, props: { content: text, variant: 'sticky', color: 'yellow' } })
}, { id, text, x })

const notesOn = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes)
  .filter((shape) => shape.type === 'note').map((shape) => shape.props.content).sort())

/** What a second window, with nothing remembered, shows for this board: only what the folder holds. */
async function notesInTheFolder(browser, url) {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await page.goto(url)
    await ready(page)
    return await notesOn(page)
  } finally {
    await context.close()
  }
}

test('Notes you add while the background service is stopped are in your folder once it is back', async ({ page, browser }) => {
  test.setTimeout(180_000)
  const board = `${runtime.baseUrl}/project/service-stops-${Date.now()}`
  await page.goto(board)
  await ready(page)

  // Before: one note, saved the ordinary way.
  await addNote(page, 'before', 'Written while all was well', 120)
  await expect.poll(() => notesInTheFolder(browser, board), { timeout: 20_000 }).toEqual(['Written while all was well'])

  // The service stops. The window says so, and keeps working.
  await runtime.stop()
  await expect(page.getByTestId('runtime-down-banner')).toBeVisible({ timeout: 20_000 })
  await addNote(page, 'during-1', 'Written while the service was down', 360)
  await addNote(page, 'during-2', 'And one more', 600)
  expect(await notesOn(page)).toEqual(['And one more', 'Written while all was well', 'Written while the service was down'])

  // The service comes back. Nobody reloads or clicks anything.
  await runtime.start()
  await expect(page.getByTestId('runtime-down-banner')).toBeHidden({ timeout: 20_000 })

  // The folder now holds all three notes.
  await expect.poll(() => notesInTheFolder(browser, board), { timeout: 30_000 })
    .toEqual(['And one more', 'Written while all was well', 'Written while the service was down'])
  // And the window you were working in still shows them.
  expect(await notesOn(page)).toEqual(['And one more', 'Written while all was well', 'Written while the service was down'])
})
