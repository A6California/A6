/**
 * Thin primitives — the drawn shape must sit where its box (and selection) is.
 *
 * The primitive's <svg> was an inline element, so it sat on the text baseline
 * of its wrapper. Any shape shorter than the line's ascent (roughly under 20px
 * tall) was pushed down by the gap, and a 1px rectangle drew well below its
 * selection outline. Shapes taller than the line box hid the bug.
 *
 * Run: npx playwright test tests/playwright/native-primitive-thin-offset.spec.js
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => { await page?.close() })

async function offsetFor(size) {
  return page.evaluate(async (s) => {
    const store = window.__canvasStore()
    store.deleteShapes(Object.keys(store.shapes || {}))
    store.addShape({
      id: 'thin',
      type: 'primitive',
      pageId: store.currentPageId,
      parentId: null,
      rotation: 0,
      x: 100, y: 100, w: s.w, h: s.h,
      props: { geo: 'rectangle', fill: '#888888', stroke: 'none' },
    })
    await new Promise(r => setTimeout(r, 250))
    const box = document.querySelector('[data-id="thin"]').getBoundingClientRect()
    const svg = document.querySelector('[data-id="thin"] svg').getBoundingClientRect()
    return { dx: svg.left - box.left, dy: svg.top - box.top }
  }, size)
}

for (const size of [{ w: 313, h: 1 }, { w: 1, h: 313 }, { w: 120, h: 6 }, { w: 200, h: 200 }]) {
  test(`${size.w}×${size.h} rectangle draws inside its own box`, async () => {
    const { dx, dy } = await offsetFor(size)
    expect(Math.abs(dx)).toBeLessThan(0.5)
    expect(Math.abs(dy)).toBeLessThan(0.5)
  })
}
