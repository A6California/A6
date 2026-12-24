/**
 * Settings → Canvas → "Start each day's board with".
 *
 * A person picks "Nothing": today's board opens with no calendar sheet and its
 * file carries no mark. They pick "Calendar sheet" while that board is open:
 * the open board does not change, and it has its sheet the next time it opens.
 * Picking "Nothing" again leaves the sheet that is there.
 *
 * The browser's clock is held still. The spec runs a runtime of its own, so no
 * other spec's boards or settings are in its folders. No model is used.
 */
import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { canvasFile } from '../../src/lib/paths.js'
import { startOwnRuntime } from './helpers/ownRuntime.js'
import { proofPath } from './helpers/proof.js'

const PORT = Number(process.env.A6_PORT || 7390) + 57
const DAY = '2026-12-24'
const NOTE = { id: 'note', type: 'note', x: 900, y: 160, w: 240, h: 240, props: { content: 'Wrap the presents', variant: 'sticky', color: 'yellow' } }

let runtime
test.beforeAll(async () => { runtime = await startOwnRuntime(PORT) })
test.afterAll(async () => { await runtime?.remove() })

async function openDay(page) {
  await page.goto(`${runtime.baseUrl}/canvas/${DAY}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
}

/** From the gear in the top bar, over whatever board is open. */
async function openCanvasSettings(page) {
  await page.getByTestId('settings-toggle').click()
  await page.getByTestId('settings-nav-canvas').click()
  await expect(page.getByTestId('settings-canvas')).toBeVisible()
}

async function closeSettings(page) {
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('settings-canvas')).toHaveCount(0)
}

const choice = (page) => page.getByTestId('canvas-default-daily-start')
const savedChoice = async (page) => (await (await page.request.get(`${runtime.baseUrl}/api/canvas/defaults`)).json()).defaults.board?.dailyStart ?? null
const sheets = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes).filter((shape) => shape.meta?.dailyLeaf === 'card').length)
const boardFile = async () => JSON.parse(await readFile(canvasFile(runtime.vault, 'daily', DAY), 'utf8').catch(() => '{"shapes":{}}'))
const boardsSection = (page) => page.locator('.settings-section').filter({ has: choice(page) })

test('The person picks what a new day starts with, and an open board never changes', async ({ browser }) => {
  test.setTimeout(120_000)
  const context = await browser.newContext({ timezoneId: 'America/Los_Angeles', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })
  await context.clock.setFixedTime(new Date('2026-12-24T08:30:00-08:00'))
  const page = await context.newPage()

  await page.goto(`${runtime.baseUrl}/settings/canvas`)
  await expect(choice(page)).toHaveValue('calendar')
  await expect(choice(page).locator('option')).toHaveText(['Calendar sheet (A6 default)', 'Nothing'])
  await boardsSection(page).screenshot({ path: proofPath('daily-start-setting-calendar.png') })
  await choice(page).selectOption('none')
  await expect.poll(() => savedChoice(page)).toBe('none')
  await boardsSection(page).screenshot({ path: proofPath('daily-start-setting-nothing.png') })

  // Today's board opens empty. A note saves the file, and the file has no mark.
  await openDay(page)
  expect(await sheets(page), 'no sheet').toBe(0)
  await page.evaluate((note) => { window.__canvasStore().addShape(note) }, NOTE)
  await expect.poll(async () => Object.keys((await boardFile()).shapes), { timeout: 20_000 }).toEqual(['note'])
  expect(await boardFile()).not.toHaveProperty('dailyLeaf')

  // Switched back with the board open: nothing lands on it now.
  await openCanvasSettings(page)
  await expect(choice(page)).toHaveValue('none')
  await choice(page).selectOption('calendar')
  await expect.poll(() => savedChoice(page)).toBeNull()
  await closeSettings(page)
  expect(await sheets(page), 'the open board is left alone').toBe(0)

  // Opened again the same day: the sheet is there, and the file says so.
  await openDay(page)
  expect(await sheets(page), 'the sheet arrived').toBe(1)
  await expect(page.getByText('Thursday', { exact: true })).toBeVisible()
  expect((await boardFile()).dailyLeaf).toBe(true)

  // "Nothing" never takes away a sheet that is on a board.
  await openCanvasSettings(page)
  await choice(page).selectOption('none')
  await expect.poll(() => savedChoice(page)).toBe('none')
  await closeSettings(page)
  expect(await sheets(page)).toBe(1)
  await openDay(page)
  expect(await sheets(page)).toBe(1)
  await context.close()
})
