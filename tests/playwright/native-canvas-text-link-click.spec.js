/**
 * Clicking a hyperlink in a text/note shape must open it — not enter edit
 * or word-select. Shared-page /canvas-bench.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const TEXT_ID = 'text-link-click-shape'
const HREF = 'https://example.com/briefing'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
}

async function seedLinkedText() {
  await page.evaluate(({ id, href }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'text',
      x: 520,
      y: 620,
      w: 360,
      h: 80,
      props: {
        content: 'Read the briefing here',
        htmlContent: `<p>Read the <a href="${href}">briefing</a> here</p>`,
        fontSize: 18,
        color: 'rgba(0,0,0,0.85)',
        fontFamily: 'sans',
        textAlign: 'left',
      },
    })
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.bringToFront?.([id])
    store.setSelection([])
    store.setEditingId(null)
    window.__openedUrls = []
    window.open = (url) => {
      window.__openedUrls.push(String(url))
      return null
    }
  }, { id: TEXT_ID, href: HREF })
}

async function linkCenter() {
  const link = page.locator(`.nce-shape[data-id="${TEXT_ID}"] a[href="${HREF}"]`)
  await expect(link).toBeVisible()
  // Auto-height can collapse the seeded box after first paint / select.
  // Wait for a stable hit target before clicking — re-querying mid-layout
  // made the second click see a null bounding box.
  await expect.poll(async () => {
    const next = await link.boundingBox()
    return Boolean(next && next.width >= 2 && next.height >= 2)
  }).toBe(true)
  const box = await link.boundingBox()
  expect(box).toBeTruthy()
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function clickLink() {
  const { x, y } = await linkCenter()
  await page.mouse.click(x, y)
}

test('single click on a text-shape link opens it and does not enter edit', async () => {
  await resetCanvas()
  await seedLinkedText()
  await clickLink()

  const state = await page.evaluate(() => ({
    opened: window.__openedUrls || [],
    editingId: window.__canvasStore().editingId,
  }))
  expect(state.opened).toContain(HREF)
  expect(state.editingId).toBeNull()
})

test('two fast clicks on a text-shape link still do not enter edit', async () => {
  await resetCanvas()
  await seedLinkedText()
  const { x, y } = await linkCenter()
  await page.mouse.click(x, y)
  await page.mouse.click(x, y)

  const state = await page.evaluate(() => ({
    opened: window.__openedUrls || [],
    editingId: window.__canvasStore().editingId,
  }))
  expect(state.opened.length).toBeGreaterThanOrEqual(1)
  expect(state.editingId).toBeNull()
})

test('double-click on non-link text still enters edit', async () => {
  await resetCanvas()
  await seedLinkedText()
  const shape = page.locator(`.nce-shape[data-id="${TEXT_ID}"]`)
  const box = await shape.boundingBox()
  // Left side of the block is the word "Read", not the link.
  await page.mouse.dblclick(box.x + 28, box.y + box.height / 2)

  await expect.poll(async () => (
    page.evaluate(() => window.__canvasStore().editingId)
  )).toBe(TEXT_ID)
})
