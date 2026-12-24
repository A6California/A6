/**
 * Primitive label font size must visibly apply.
 *
 * Root cause: the selection toolbar / Em style path wrote `fontSize`, but
 * PrimitiveShape only painted `labelFontSize` (or auto-fit). Selecting 12pt
 * therefore looked like a no-op.
 */
import { expect, test } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(BENCH_URL, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.waitForTimeout(400)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
}

test('toolbar label size writes labelFontSize and paints 12px', async () => {
  await resetCanvas()

  const shapeId = await page.evaluate(() => {
    const store = window.__canvasStore()
    store.deleteShapes(Object.keys(store.shapes || {}))
    const id = store.addShape({
      type: 'primitive',
      x: 120,
      y: 120,
      w: 240,
      h: 140,
      props: {
        geo: 'rectangle',
        fill: '#6E9AC9',
        label: 'intelligence + policy',
      },
    })
    store.setSelection([id])
    return id
  })

  await page.waitForSelector('[data-testid="nce-primitive-label-size"]', { timeout: 5_000 })
  await page.locator('[data-testid="nce-primitive-label-size"]').click()
  await page.getByRole('button', { name: '12', exact: true }).click()

  const result = await page.evaluate((id) => {
    const store = window.__canvasStore()
    const shape = store.shapes[id]
    const labelEl = document.querySelector('.nce-primitive__label')
    const painted = labelEl ? parseFloat(getComputedStyle(labelEl).fontSize) : null
    return {
      labelFontSize: shape?.props?.labelFontSize,
      fontSize: shape?.props?.fontSize,
      painted,
    }
  }, shapeId)

  expect(result.labelFontSize).toBe(12)
  expect(result.fontSize).toBeUndefined()
  expect(result.painted).toBeCloseTo(12, 0)
})

test('Em-style fontSize alias is painted without Undo', async () => {
  await resetCanvas()

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.deleteShapes(Object.keys(store.shapes || {}))
    const id = store.addShape({
      type: 'primitive',
      x: 160,
      y: 160,
      w: 240,
      h: 140,
      props: {
        geo: 'rectangle',
        fill: '#6E9AC9',
        label: 'intelligence + policy',
      },
    })
    // Re-read store after addShape — getState() snapshots go stale across set().
    const live = window.__canvasStore()
    live.updateShape(id, {
      props: { ...live.shapes[id].props, fontSize: 12 },
    })
    live.setSelection([id])
  })

  await page.waitForSelector('.nce-primitive__label', { timeout: 5_000 })

  const result = await page.evaluate(() => {
    const store = window.__canvasStore()
    const shape = Object.values(store.shapes || {}).find((s) => s.type === 'primitive')
    const labelEl = document.querySelector('.nce-primitive__label')
    return {
      painted: labelEl ? parseFloat(getComputedStyle(labelEl).fontSize) : null,
      labelFontSize: shape?.props?.labelFontSize,
      fontSize: shape?.props?.fontSize,
    }
  })

  expect(result.fontSize).toBe(12)
  expect(result.labelFontSize).toBeUndefined()
  expect(result.painted).toBeCloseTo(12, 0)
})
