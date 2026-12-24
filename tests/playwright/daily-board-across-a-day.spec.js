/**
 * Each day has its own board, and yesterday's is where you left it.
 *
 * A person opens today's board from Home and writes on it. The night goes by
 * with A6 left open. In the morning Home shows that board under yesterday's
 * day, with what was written on it, and today has a new board of its own,
 * empty until written on. Both are files in the folder, and a browser that
 * remembers nothing finds each where it was left.
 *
 * The browser's clock is held still and moved by hand, so "today" is the
 * same on every run. The spec runs a runtime of its own, so no other spec's
 * daily boards are in its folder. No model is used.
 */
import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { canvasFile } from '../../src/lib/paths.js'
import { startOwnRuntime } from './helpers/ownRuntime.js'

const PORT = Number(process.env.A6_PORT || 7390) + 31
const TIME_ZONE = 'America/Los_Angeles'

// Wednesday 18 November 2026, ten to midnight in California, and the next morning.
const WEDNESDAY_LATE = new Date('2026-11-18T23:50:00-08:00')
const THURSDAY_MORNING = new Date('2026-11-19T08:30:00-08:00')
const WEDNESDAY = '2026-11-18'
const THURSDAY = '2026-11-19'

let runtime
test.beforeAll(async () => { runtime = await startOwnRuntime(PORT) })
test.afterAll(async () => { await runtime?.remove() })

// ── Reading the app ─────────────────────────────────────────────────────────
const ready = (page) => page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

const notesOn = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes)
  .filter((shape) => shape.type === 'note').map((shape) => shape.props.content).sort())

const dayOnHome = (page, key) => page.getByTestId(`desk-day-${key}`)

/** A browser that remembers nothing, its clock held at `when`, in the same time zone. */
async function freshBrowserAt(browser, when) {
  const context = await browser.newContext({ timezoneId: TIME_ZONE })
  await context.clock.setFixedTime(when)
  return context
}

/** The notes on a board, read by a browser that remembers nothing. */
async function notesInAFreshBrowser(browser, when, path) {
  const context = await freshBrowserAt(browser, when)
  try {
    const page = await context.newPage()
    await page.goto(`${runtime.baseUrl}${path}`)
    await ready(page)
    return await notesOn(page)
  } finally {
    await context.close()
  }
}

/** The notes in a daily board's file in the folder. */
async function notesInTheFile(key) {
  const text = await readFile(canvasFile(runtime.vault, 'daily', key), 'utf8').catch(() => null)
  if (text === null) return null
  const board = JSON.parse(text)
  const shapes = Object.values(board.shapes || board.snapshot?.shapes || {})
  return shapes.filter((shape) => shape.type === 'note').map((shape) => shape.props.content).sort()
}

function writeANote(page, id, text) {
  return page.evaluate(({ id, text }) => {
    window.__canvasStore().addShape({ id, type: 'note', x: 160, y: 140, w: 220, h: 200, props: { content: text, variant: 'sticky', color: 'yellow' } })
  }, { id, text })
}

test('Today\'s board is found under yesterday the next day, and the new day has a board of its own', async ({ browser }) => {
  test.setTimeout(180_000)
  const context = await freshBrowserAt(browser, WEDNESDAY_LATE)
  const page = await context.newPage()

  // Wednesday, late. Home offers today's board, and it opens on Wednesday's date.
  await page.goto(`${runtime.baseUrl}/`)
  await page.getByTestId('desk-door-today').click()
  await expect(page).toHaveURL(new RegExp(`/canvas/${WEDNESDAY}$`))
  await ready(page)
  expect(await notesOn(page), 'a new day starts with an empty board').toEqual([])

  // The person writes on it, and it reaches the folder.
  await writeANote(page, 'wed', 'Call the printer about the poster')
  await expect.poll(() => notesInTheFile(WEDNESDAY), { timeout: 20_000 }).toEqual(['Call the printer about the poster'])

  // Home shows it as today, with what was written on it.
  await page.getByTestId('sidebar-toggle').click()
  await page.getByTestId('sidebar-desk').click()
  await expect(dayOnHome(page, WEDNESDAY)).toHaveClass(/desk-day--today/)
  await expect(dayOnHome(page, WEDNESDAY)).toContainText('Call the printer about the poster')

  // Back to the board, and A6 is left open on it overnight.
  await dayOnHome(page, WEDNESDAY).click()
  await expect(page).toHaveURL(new RegExp(`/canvas/${WEDNESDAY}$`))
  await ready(page)
  await page.clock.setFixedTime(THURSDAY_MORNING)

  // Next morning, the person goes to Home.
  await page.getByTestId('sidebar-desk').click()

  // Wednesday is yesterday now: no longer today, and still holding the note.
  const yesterday = dayOnHome(page, WEDNESDAY)
  await expect(yesterday).not.toHaveClass(/desk-day--today/)
  await expect(yesterday.locator('.desk-day__weekday')).toHaveText('Wed')
  await expect(yesterday).toContainText('Call the printer about the poster')
  // Thursday is today, and has no board until something is written on it.
  const today = dayOnHome(page, THURSDAY)
  await expect(today).toHaveClass(/desk-day--today/)
  await expect(today).toHaveClass(/desk-day--blank/)
  await expect(today).toContainText('Start today')

  // Today's board is Thursday's, and it is empty: yesterday's note stayed on yesterday's board.
  await page.getByTestId('desk-door-today').click()
  await expect(page).toHaveURL(new RegExp(`/canvas/${THURSDAY}$`))
  await ready(page)
  expect(await notesOn(page), 'the new day has its own board').toEqual([])
  await writeANote(page, 'thu', 'Pick up the proofs')
  await expect.poll(() => notesInTheFile(THURSDAY), { timeout: 20_000 }).toEqual(['Pick up the proofs'])

  // Yesterday's board, opened from its day on Home, is as it was left.
  await page.getByTestId('sidebar-desk').click()
  await dayOnHome(page, WEDNESDAY).click()
  await expect(page).toHaveURL(new RegExp(`/canvas/${WEDNESDAY}$`))
  await ready(page)
  expect(await notesOn(page)).toEqual(['Call the printer about the poster'])
  await context.close()

  // Two days, two files, each with its own note.
  expect(await notesInTheFile(WEDNESDAY)).toEqual(['Call the printer about the poster'])
  expect(await notesInTheFile(THURSDAY)).toEqual(['Pick up the proofs'])

  // A browser that remembers nothing, on Thursday morning, finds both where they were left.
  expect(await notesInAFreshBrowser(browser, THURSDAY_MORNING, `/canvas/${WEDNESDAY}`)).toEqual(['Call the printer about the poster'])
  expect(await notesInAFreshBrowser(browser, THURSDAY_MORNING, `/canvas/${THURSDAY}`)).toEqual(['Pick up the proofs'])
  const fresh = await freshBrowserAt(browser, THURSDAY_MORNING)
  try {
    const home = await fresh.newPage()
    await home.goto(`${runtime.baseUrl}/`)
    await expect(dayOnHome(home, WEDNESDAY)).not.toHaveClass(/desk-day--today/)
    await expect(dayOnHome(home, WEDNESDAY)).toContainText('Call the printer about the poster')
    await expect(dayOnHome(home, THURSDAY)).toHaveClass(/desk-day--today/)
    await expect(dayOnHome(home, THURSDAY)).toContainText('Pick up the proofs')
  } finally {
    await fresh.close()
  }
})
