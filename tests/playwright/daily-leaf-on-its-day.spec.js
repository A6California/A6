/**
 * A daily board gets its calendar leaf on its own day, also when the board was
 * made before that day.
 *
 * The evening before, a person opens tomorrow's board and leaves a note where
 * the leaf usually goes. Next morning the board opens with its leaf beside
 * the note. They delete the leaf, and it stays deleted.
 *
 * The browser's clock is held still and moved by hand. The spec runs a runtime
 * of its own, so no other spec's daily boards are in its folder. No model is
 * used.
 */
import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { canvasFile } from '../../src/lib/paths.js'
import { startOwnRuntime } from './helpers/ownRuntime.js'
import { proofPath } from './helpers/proof.js'

const PORT = Number(process.env.A6_PORT || 7390) + 47
const EVENING_BEFORE = new Date('2026-12-23T21:17:00-08:00')
const THE_DAY = new Date('2026-12-24T08:30:00-08:00')
const DAY = '2026-12-24'
const NOTE = { id: 'note', type: 'note', x: 160, y: 160, w: 240, h: 240, props: { content: 'Wrap the presents', variant: 'sticky', color: 'yellow' } }

let runtime
test.beforeAll(async () => { runtime = await startOwnRuntime(PORT) })
test.afterAll(async () => { await runtime?.remove() })

async function openDay(page) {
  await page.goto(`${runtime.baseUrl}/canvas/${DAY}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
}

const leafCard = (page) => page.evaluate(() => {
  const card = Object.values(window.__canvasStore().shapes).find((shape) => shape.meta?.dailyLeaf === 'card')
  return card ? { x: card.x, y: card.y, w: card.w, h: card.h } : null
})

const boardFile = async () => JSON.parse(await readFile(canvasFile(runtime.vault, 'daily', DAY), 'utf8').catch(() => '{"shapes":{}}'))
const idsInFile = async () => Object.keys((await boardFile()).shapes)

test('A board made the evening before gets its leaf on its day, and a deleted leaf stays deleted', async ({ browser }) => {
  test.setTimeout(120_000)
  const context = await browser.newContext({ timezoneId: 'America/Los_Angeles' })
  await context.clock.setFixedTime(EVENING_BEFORE)
  const page = await context.newPage()

  // The evening before: no leaf yet, and a note where it would go.
  await openDay(page)
  expect(await leafCard(page), 'tomorrow has no leaf yet').toBeNull()
  await page.evaluate((note) => { window.__canvasStore().addShape(note) }, NOTE)
  await expect.poll(idsInFile, { timeout: 20_000 }).toEqual(['note'])
  await page.screenshot({ path: proofPath('daily-leaf-evening-before.png') })

  // The day itself: the leaf is there, beside the note, and the note has not moved.
  await context.clock.setFixedTime(THE_DAY)
  await openDay(page)
  const card = await leafCard(page)
  expect(card, 'the leaf arrived').not.toBeNull()
  expect(card.x >= NOTE.x + NOTE.w || card.x + card.w <= NOTE.x || card.y >= NOTE.y + NOTE.h || card.y + card.h <= NOTE.y, 'the leaf does not cover the note').toBe(true)
  expect(await page.evaluate(() => { const { x, y } = window.__canvasStore().shapes.note; return { x, y } })).toEqual({ x: NOTE.x, y: NOTE.y })
  await expect(page.getByText('Thursday', { exact: true })).toBeVisible()
  await page.screenshot({ path: proofPath('daily-leaf-on-its-day.png') })
  expect((await boardFile()).dailyLeaf).toBe(true)

  // Undo has nothing to take away.
  await page.keyboard.press('ControlOrMeta+z')
  expect(await leafCard(page)).toEqual(card)

  // Deleted as one item, by hand.
  const text = await page.getByText('Thursday', { exact: true }).boundingBox()
  await page.mouse.click(text.x + text.width / 2, text.y + text.height / 2)
  await page.keyboard.press('Delete')
  await expect.poll(() => leafCard(page)).toBeNull()
  await expect.poll(idsInFile, { timeout: 20_000 }).toEqual(['note'])

  // Opened again, in this browser and in one that remembers nothing: still gone.
  await openDay(page)
  expect(await leafCard(page), 'a deleted leaf stays deleted').toBeNull()
  await context.close()
  const fresh = await browser.newContext({ timezoneId: 'America/Los_Angeles' })
  await fresh.clock.setFixedTime(THE_DAY)
  const again = await fresh.newPage()
  await openDay(again)
  expect(await leafCard(again)).toBeNull()
  expect(await idsInFile()).toEqual(['note'])
  await fresh.close()
})
