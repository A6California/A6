/**
 * Sticky richness tier — simple toolbar + no heading schema (canvas richness tiers).
 *
 * The hosted Em-update regression (legacy note without variant) is omitted:
 * local /canvas-bench does not expose window.__executeEmAction.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const STICKY_ID = 'sticky-richness-shape'
const CARD_ID = 'card-richness-shape'
const HEADING_HTML =
  '<h2><strong>What "relationship configuration" means:</strong></h2><p></p><p>A relationship configuration brings together people and context.</p>'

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

test('sticky toolbar omits Heading controls; card toolbar includes them', async () => {
  await resetCanvas()
  await page.evaluate(({ stickyId, cardId, html }) => {
    const store = window.__canvasStore()
    store.addShape({
      id: stickyId,
      type: 'note',
      x: 200,
      y: 160,
      w: 200,
      h: 200,
      props: {
        variant: 'sticky',
        color: 'yellow',
        content: 'What "relationship configuration" means:',
        htmlContent: html,
        fontSize: 36,
        fontFamily: 'serif',
        textAlign: 'center',
      },
    })
    store.addShape({
      id: cardId,
      type: 'note',
      x: 480,
      y: 160,
      w: 260,
      h: 200,
      props: {
        variant: 'card',
        color: 'white',
        content: 'What "relationship configuration" means:',
        htmlContent: html,
        fontSize: 14,
        fontFamily: 'sans',
        textAlign: 'left',
      },
    })
    store.setSelection([stickyId])
    store.setEditingId(stickyId)
  }, { stickyId: STICKY_ID, cardId: CARD_ID, html: HEADING_HTML })

  await expect(page.locator(`.nce-shape[data-id="${STICKY_ID}"] .ProseMirror`)).toBeVisible()
  // Sticky schema: no h2 node in the editor (stripped / disabled).
  await expect(page.locator(`.nce-shape[data-id="${STICKY_ID}"] .ProseMirror h2`)).toHaveCount(0)
  await expect(page.locator('#nce-writing-toolbar-root button[aria-label="Heading 2"]')).toHaveCount(0)
  await expect(page.locator('#nce-writing-toolbar-root button[aria-label="Bullet List"]')).toHaveCount(0)
  await expect(page.locator('#nce-writing-toolbar-root button[aria-label="Bold"]')).toBeVisible()

  // Finish the sticky edit as a distinct render before mounting the card
  // editor. Batching both schema transitions into one evaluate can reuse the
  // outgoing sticky TipTap state on slower CI runners.
  await page.evaluate(() => window.__canvasStore().setEditingId(null))
  await expect(page.locator(`.nce-shape[data-id="${STICKY_ID}"] .ProseMirror`)).toHaveCount(0)
  await page.evaluate((id) => {
    const store = window.__canvasStore()
    store.setSelection([id])
    store.setEditingId(id)
  }, CARD_ID)

  await expect(page.locator(`.nce-shape[data-id="${CARD_ID}"] .ProseMirror h2`)).toBeVisible()
  await expect(page.locator('#nce-writing-toolbar-root button[aria-label="Heading 2"]')).toBeVisible()
  await expect(page.locator('#nce-writing-toolbar-root button[aria-label="Bullet List"]')).toBeVisible()
})

test('sticky view mode does not render h2 for legacy stored HTML', async () => {
  await resetCanvas()
  await page.evaluate(({ id, html }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'note',
      x: 220,
      y: 180,
      w: 200,
      h: 200,
      props: {
        variant: 'sticky',
        color: 'yellow',
        content: 'Legacy heading sticky',
        htmlContent: html,
        fontSize: 36,
      },
    })
    store.setSelection([id])
  }, { id: STICKY_ID, html: HEADING_HTML })

  await expect(page.locator(`.nce-shape[data-id="${STICKY_ID}"] .nce-note__body--rich`)).toBeVisible()
  await expect(page.locator(`.nce-shape[data-id="${STICKY_ID}"] .nce-note__body--rich h2`)).toHaveCount(0)
  await expect(page.locator(`.nce-shape[data-id="${STICKY_ID}"] .nce-note__body--rich strong`)).toBeVisible()
})
