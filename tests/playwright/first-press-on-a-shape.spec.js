/**
 * The first press on a shape is one press, however soon it comes.
 *
 * A shape opens its label for typing on a double-tap: two presses within half
 * a second. The time of the last press used to start at zero, and a press is
 * timed from when the page started. So a single press in the page's first half
 * second counted as the second of two: it opened the shape's label, and a
 * sticky you meant to place there was never placed.
 *
 * A test cannot reliably click inside the first half second, so this one sets
 * the time a press reports, which is the only thing the double-tap rule reads.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'

/** Every press on this page reports that it happened `ms` after the page started. */
const pressesAreTimedAt = (page, ms) => page.addInitScript((stamp) => {
  window.__pressTime = stamp
  Object.defineProperty(Event.prototype, 'timeStamp', { configurable: true, get() { return window.__pressTime } })
}, ms)

const setPressTime = (page, ms) => page.evaluate((stamp) => { window.__pressTime = stamp }, ms)

/** The middle of the bench board, where a green sample shape sits. */
const MIDDLE = { x: 640, y: 400 }

async function openBenchWithStickyTool(page) {
  await page.goto(BENCH_PATH)
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBeGreaterThan(0)
  await page.evaluate(() => window.__canvasStore().setCurrentTool('sticky'))
  await expect(page.getByRole('button', { name: 'Sticky', pressed: true })).toBeVisible()
}

const whatIsOpenForTyping = (page) => page.evaluate(() => {
  const store = window.__canvasStore()
  const shape = store.editingId ? store.shapes[store.editingId] : null
  if (!shape) return 'nothing'
  return shape.props?.variant === 'sticky' ? 'a new sticky' : `the ${shape.type} that was already there`
})

for (const ms of [50, 300, 499]) {
  test(`A sticky placed on a shape ${ms} ms after the board opens is placed, not swallowed`, async ({ page }) => {
    await pressesAreTimedAt(page, ms)
    await openBenchWithStickyTool(page)

    await page.mouse.click(MIDDLE.x, MIDDLE.y)

    await expect.poll(() => whatIsOpenForTyping(page)).toBe('a new sticky')
  })
}

test('Two presses on a shape within half a second still open its label', async ({ page }) => {
  await pressesAreTimedAt(page, 5000)
  await page.goto(BENCH_PATH)
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBeGreaterThan(0)

  await page.mouse.click(MIDDLE.x, MIDDLE.y)
  await setPressTime(page, 5300)
  await page.mouse.click(MIDDLE.x, MIDDLE.y)

  await expect.poll(() => whatIsOpenForTyping(page)).toBe('the primitive that was already there')
})
