/**
 * Squircle — continuous-curvature rounded square.
 *
 * The squircle shipped in the toolbar but the native engine had no case for it,
 * so it silently fell through to a plain rounded <rect>. These tests pin the
 * shape to a real path and check the property that makes it a squircle rather
 * than a rounded rectangle: the corner starts easing well before a circular arc
 * would, so the outline sits outside the circular one along the diagonal.
 *
 * Run: npx playwright test tests/playwright/native-squircle.spec.js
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

/** Draw one primitive and hand back measurements of its rendered outline. */
async function renderPrimitive(props, size = { w: 200, h: 200 }, probes = []) {
  return page.evaluate(async ({ props: p, size: s, probes }) => {
    const store = window.__canvasStore()
    store.deleteShapes(Object.keys(store.shapes || {}))
    store.addShape({
      id: 'probe',
      type: 'primitive',
      pageId: store.currentPageId,
      parentId: null,
      rotation: 0,
      x: 100, y: 100, w: s.w, h: s.h,
      props: p,
    })
    await new Promise(r => setTimeout(r, 250))

    const el = document.querySelector('[data-id="probe"] svg > *')
    if (!el) return null
    const box = el.getBBox?.() ?? null
    return {
      tag: el.tagName,
      d: el.getAttribute('d'),
      bbox: box ? { x: box.x, y: box.y, w: box.width, h: box.height } : null,
      ...(typeof el.isPointInFill === 'function' ? (() => {
        const svg = el.ownerSVGElement
        const inFill = (x, y) => {
          const pt = svg.createSVGPoint()
          pt.x = x
          pt.y = y
          return el.isPointInFill(pt)
        }
        // Height of the top boundary at a given x, by bisection. On a straight
        // edge this is 0; inside a corner it is how far the outline has curved
        // away from that edge.
        const topEdgeAt = (x) => {
          if (inFill(x, 0.001)) return 0
          let lo = 0
          let hi = s.h / 2
          for (let i = 0; i < 40; i += 1) {
            const mid = (lo + hi) / 2
            if (inFill(x, mid)) hi = mid
            else lo = mid
          }
          return hi
        }
        // Coarse area sample, for "how much material the corners keep".
        let hits = 0
        const N = 160
        for (let i = 0; i < N; i += 1) {
          for (let j = 0; j < N; j += 1) {
            if (inFill(((i + 0.5) * s.w) / N, ((j + 0.5) * s.h) / N)) hits += 1
          }
        }
        return { topEdgeAt: probes.map(topEdgeAt), areaFraction: hits / (N * N) }
      })() : { topEdgeAt: null, areaFraction: null }),
    }
  }, { props, size, probes })
}

test('a squircle renders as a path, not a rounded rect', async () => {
  const squircle = await renderPrimitive({ geo: 'squircle', fill: '#1877F2' })
  expect(squircle.tag).toBe('path')
  expect(squircle.d).toMatch(/^M /)
  // Cubic smoothing segments either side of each shortened arc.
  expect((squircle.d.match(/c /g) || []).length).toBe(8)
  expect((squircle.d.match(/a /g) || []).length).toBe(4)

  const rounded = await renderPrimitive({ geo: 'rectangle', borderRadius: 50, fill: '#1877F2' })
  expect(rounded.tag).toBe('rect')
})

test('the squircle fills its box exactly, like the rect it replaces', async () => {
  const squircle = await renderPrimitive({ geo: 'squircle', fill: '#1877F2' })
  expect(squircle.bbox.x).toBeCloseTo(0, 1)
  expect(squircle.bbox.y).toBeCloseTo(0, 1)
  expect(squircle.bbox.w).toBeCloseTo(200, 1)
  expect(squircle.bbox.h).toBeCloseTo(200, 1)
})

test('its corner begins twice as far along the edge as a circular one', async () => {
  // Both shapes use r = 50 on a 200 box, so both corners end up in nearly the
  // same place — near the diagonal the two outlines agree to within a
  // thousandth of a pixel. What differs is where the corner *starts*: a
  // circular one leaves the top edge r from the end and turns immediately; a
  // fully smoothed one leaves it 2r out and eases in from zero curvature.
  // That longer, gentler run is what stops the corner reading as a pinch.
  const probes = [95, 110, 125, 160]
  const squircle = await renderPrimitive({ geo: 'squircle', fill: '#1877F2' }, undefined, probes)
  const rounded = await renderPrimitive(
    { geo: 'rectangle', borderRadius: 50, fill: '#1877F2' }, undefined, probes,
  )

  // Squircle: flat until 2r from the end (x = 100), curving after it.
  expect(squircle.topEdgeAt[0]).toBeCloseTo(0, 3)
  expect(squircle.topEdgeAt[1]).toBeGreaterThan(0)
  expect(squircle.topEdgeAt[2]).toBeGreaterThan(squircle.topEdgeAt[1])

  // Rounded rect: still perfectly flat there, and only turns at r (x = 150).
  expect(rounded.topEdgeAt[1]).toBeCloseTo(0, 3)
  expect(rounded.topEdgeAt[2]).toBeCloseTo(0, 3)
  expect(rounded.topEdgeAt[3]).toBeGreaterThan(0)

  // Both remain the same family of shape — neither loses meaningful area.
  expect(squircle.areaFraction).toBeGreaterThan(0.9)
  expect(Math.abs(squircle.areaFraction - rounded.areaFraction)).toBeLessThan(0.01)
})

test('holds its shape at extreme aspect ratios', async () => {
  for (const size of [{ w: 520, h: 90 }, { w: 90, h: 520 }, { w: 60, h: 60 }]) {
    const squircle = await renderPrimitive({ geo: 'squircle', fill: '#1877F2' }, size)
    expect(squircle.tag).toBe('path')
    expect(squircle.bbox.w).toBeCloseTo(size.w, 1)
    expect(squircle.bbox.h).toBeCloseTo(size.h, 1)
  }
})

test('an unfilled shape keeps its label readable against the page', async () => {
  // A dark outline used to give white text on a white canvas.
  await renderPrimitive({
    geo: 'squircle', fill: 'none', stroke: '#1877F2', strokeWidth: 4, label: 'Outlined',
  })
  const color = await page.evaluate(() =>
    getComputedStyle(document.querySelector('.nce-primitive__label')).color)
  expect(color).not.toBe('rgb(255, 255, 255)')
  expect(color).not.toMatch(/rgba\(255, 255, 255/)
})
