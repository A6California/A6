/**
 * Text shape — Enter at end of content must not flash / shrink the box.
 *
 * Repro: edit a text shape, type a line, press Enter at the end. Before the
 * fix, auto-height remeasure (contentKey teardown + style thrash + overflow
 * clip) made the text above visibly flash as if content reset.
 *
 * Uses /canvas-bench shared-page pattern.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

test.describe.configure({ mode: 'serial' })

const TEXT_ID = 'bench-text-1'

let page

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.waitForTimeout(500)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
}

async function enterEditOnText() {
  const text = page.locator(`.nce-shape[data-id="${TEXT_ID}"]`)
  await expect(text).toBeVisible()
  const box = await text.boundingBox()
  expect(box).toBeTruthy()
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(120)
  expect(await page.evaluate(() => window.__canvasStore().editingId)).toBe(TEXT_ID)
}

test('Enter at end of text grows height monotonically (no shrink flash)', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    // Seed multi-line content so "text above" exists when pressing Enter at end.
    store.updateShape('bench-text-1', {
      props: {
        content: 'Line one of the brief\nLine two stays visible',
        htmlContent: '<p>Line one of the brief</p><p>Line two stays visible</p>',
        fontSize: 18,
        color: 'rgba(0,0,0,0.85)',
      },
    })
  })
  await page.waitForTimeout(80)

  await enterEditOnText()

  // Move caret to end of document, then press Enter several times while sampling h.
  await page.keyboard.press('ControlOrMeta+End')
  await page.waitForTimeout(40)

  const hStart = await page.evaluate(() => window.__canvasStore().shapes['bench-text-1'].h)
  let hFloor = hStart

  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Enter')
    // Sample height for a few frames after each Enter
    const frameHeights = await page.evaluate(async () => {
      const id = 'bench-text-1'
      const out = []
      const pm = document.querySelector(`.nce-shape[data-id="${id}"] .ProseMirror`)
      for (let f = 0; f < 6; f++) {
        await new Promise((r) => requestAnimationFrame(r))
        const store = window.__canvasStore()
        out.push({
          h: store.shapes[id].h,
          text: (pm?.innerText || '').replace(/\n+$/, ''),
        })
      }
      return out
    })

    for (const sample of frameHeights) {
      // Existing lines must remain continuously present (no content reset flash).
      expect(sample.text).toContain('Line one of the brief')
      expect(sample.text).toContain('Line two stays visible')
      // Height must never drop below the pre-Enter floor (shrink was the flash).
      expect(sample.h).toBeGreaterThanOrEqual(hFloor - 0.5)
    }

    hFloor = Math.max(hFloor, ...frameHeights.map((s) => s.h))
  }

  const finalH = await page.evaluate(() => window.__canvasStore().shapes['bench-text-1'].h)
  expect(finalH).toBeGreaterThanOrEqual(hStart)
})

test('Enter in middle of text also preserves content and does not shrink', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.updateShape('bench-text-1', {
      props: {
        content: 'Alpha line\nOmega line at the end',
        htmlContent: '<p>Alpha line</p><p>Omega line at the end</p>',
        fontSize: 18,
      },
    })
  })
  await page.waitForTimeout(80)

  await enterEditOnText()

  // Place caret at end of first line, then Enter (mid-document split).
  await page.keyboard.press('ControlOrMeta+Home')
  await page.keyboard.press('End')
  const hBefore = await page.evaluate(() => window.__canvasStore().shapes['bench-text-1'].h)

  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)

  const after = await page.evaluate(() => {
    const store = window.__canvasStore()
    const pm = document.querySelector('.nce-shape[data-id="bench-text-1"] .ProseMirror')
    return {
      h: store.shapes['bench-text-1'].h,
      text: pm?.innerText || '',
    }
  })

  expect(after.text).toContain('Alpha line')
  expect(after.text).toContain('Omega line at the end')
  expect(after.h).toBeGreaterThanOrEqual(hBefore - 0.5)
})

test('Shift+Enter keeps text height stable across edit, deselect and re-edit', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.updateShape('bench-text-1', {
      props: { content: 'First line', htmlContent: '<p>First line</p>', fontSize: 18 },
    })
  })
  await enterEditOnText()
  await page.keyboard.press('ControlOrMeta+End')
  const height = () => page.evaluate(() => window.__canvasStore().shapes['bench-text-1'].h)
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Shift+Enter')
    await page.waitForTimeout(100)
    const editingHeight = await height()
    if (i === 0) await page.screenshot({ path: proofPath('text-soft-break-editing.png') })
    const authoredHtml = await page.evaluate(() => window.__canvasStore().shapes['bench-text-1'].props.htmlContent)
    await page.keyboard.press('Escape')
    await page.locator('.nce-root').click({ position: { x: 30, y: 30 } })
    await expect.poll(height).toBeCloseTo(editingHeight, 0)
    if (i === 0) await page.screenshot({ path: proofPath('text-soft-break-deselected.png') })
    await enterEditOnText()
    await expect.poll(height).toBeCloseTo(editingHeight, 0)
    expect(await page.evaluate(() => window.__canvasStore().shapes['bench-text-1'].props.htmlContent)).toBe(authoredHtml)
    await page.keyboard.press('ControlOrMeta+End')
  }
})
