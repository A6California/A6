/**
 * Floating writing toolbar must keep its natural width when the selected
 * shape sits against the left/right canvas edge (beside sidebars / Em).
 *
 * Root cause: absolute + left-only shrink-to-fit used available width =
 * viewportWidth - left, crushing labels to “S…” / “1…”.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.goto(BENCH_PATH)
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

async function placeTextAtPage(x, y, content = 'System Thinker & Scaled Problem') {
  await page.evaluate(({ x, y, content }) => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 20, y: 20, z: 1 })
    const id = 'text-edge-toolbar'
    store.addShape({
      id,
      type: 'text',
      x,
      y,
      w: 310,
      h: 51,
      props: {
        content,
        fontSize: 18,
        color: 'rgba(0,0,0,0.85)',
        fontFamily: 'sans',
        textAlign: 'left',
      },
    })
    store.setSelection([id])
    store.setEditingId(null)
  }, { x, y, content })
  await page.waitForTimeout(150)
}

async function assertToolbarFitsCanvas() {
  const toolbar = page.locator('[data-testid="nce-writing-toolbar"] .nce-rich-text-toolbar')
  await expect(toolbar).toBeVisible({ timeout: 5000 })

  const metrics = await page.evaluate(() => {
    const root = document.querySelector('.nce-root')
    const wrap = document.querySelector('[data-testid="nce-writing-toolbar"]')
    const bar = wrap?.querySelector('.nce-rich-text-toolbar')
    const label = bar?.querySelector('.nce-rtb__picker-label')
    if (!root || !wrap || !bar) return null
    const rr = root.getBoundingClientRect()
    const wr = wrap.getBoundingClientRect()
    const br = bar.getBoundingClientRect()
    return {
      root: { left: rr.left, right: rr.right, width: rr.width },
      wrap: { left: wr.left, right: wr.right, width: wr.width },
      bar: { width: br.width },
      labelText: label?.textContent?.trim() ?? '',
    }
  })

  expect(metrics).not.toBeNull()
  // Natural inline bar is well above the crushed ~80–120px state
  expect(metrics.bar.width).toBeGreaterThan(200)
  expect(metrics.wrap.width).toBeGreaterThan(200)
  // Fully inside canvas (1px subpixel tolerance)
  expect(metrics.wrap.left).toBeGreaterThanOrEqual(metrics.root.left - 1)
  expect(metrics.wrap.right).toBeLessThanOrEqual(metrics.root.right + 1)
  // Font family label must not be ellipsized to a single letter
  expect(metrics.labelText.length).toBeGreaterThan(2)
  expect(metrics.labelText).not.toMatch(/^\w\.\.\.$/)
  return metrics
}

test('toolbar keeps full width when text is against the right canvas edge', async () => {
  await resetCanvas()
  // Far right: shape center would put the bar past the canvas edge without clamp
  // (camera x=20 → screen center ≈ x + w/2 + 20).
  await placeTextAtPage(1120, 220)
  const m = await assertToolbarFitsCanvas()
  console.log(`  Right-edge toolbar width: ${m.bar.width.toFixed(1)}px, label="${m.labelText}"`)
})

test('toolbar keeps full width when text is against the left canvas edge', async () => {
  await resetCanvas()
  await placeTextAtPage(40, 220)
  const m = await assertToolbarFitsCanvas()
  console.log(`  Left-edge toolbar width: ${m.bar.width.toFixed(1)}px, label="${m.labelText}"`)
})
