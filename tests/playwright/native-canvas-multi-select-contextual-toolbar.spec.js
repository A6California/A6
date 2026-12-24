/**
 * Multi-select must not show per-shape floating format toolbars (only bottom NativeToolbar).
 *
 * @see NoteShape, TextShape, PrimitiveShape — portals under #nce-writing-toolbar-root
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(400)
})

test.afterAll(async () => {
  await page.close()
})

async function resetCanvas() {
  await page.evaluate(() => {
    if (typeof window.__resetCanvas === 'function') window.__resetCanvas()
  })
  await page.waitForTimeout(250)
}

function floatingToolbarWrappers() {
  return page.locator('#nce-writing-toolbar-root .nce-rich-text-toolbar-wrapper')
}

test('multi-select hides floating contextual toolbars', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const s = window.__canvasStore()
    s.setEditingId(null)
    s.setSelection(['bench-note-yellow', 'bench-note-blue', 'bench-rect-1'])
  })
  await page.waitForTimeout(200)
  await expect(floatingToolbarWrappers()).toHaveCount(0)
})

test('single-select still shows one floating toolbar for a note', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const s = window.__canvasStore()
    s.setEditingId(null)
    s.setSelection(['bench-note-yellow'])
  })
  await page.waitForTimeout(200)
  await expect(floatingToolbarWrappers()).toHaveCount(1)
})
