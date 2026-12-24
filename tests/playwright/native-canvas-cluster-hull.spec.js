/**
 * Native Canvas — cluster hull highlight (Phase 2 spatial semantics).
 *
 * Hosted Em `navigate(highlight_group)` is rewritten to the same
 * `a6:highlight-regions` event ClusterHullLayer listens for. Local bench
 * does not expose window.__executeEmAction.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_PATH)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.waitForTimeout(800)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
  await page.waitForTimeout(200)
}

const LEFT = ['hull-l1', 'hull-l2', 'hull-l3']
const RIGHT = ['hull-r1', 'hull-r2']

async function seedTwoClusters() {
  await page.evaluate(({ left, right }) => {
    const store = window.__canvasStore()
    const mk = (id, x, y) => store.addShape({
      id, type: 'note', x, y, w: 160, h: 120,
      props: { content: id, color: '#F5CA49', variant: 'card' },
    })
    mk(left[0], 200, 200)
    mk(left[1], 380, 220)
    mk(left[2], 290, 360)
    mk(right[0], 1000, 240)
    mk(right[1], 1180, 260)
  }, { left: LEFT, right: RIGHT })
  await page.waitForTimeout(100)
}

function highlightGroup(shapeIds, { label, tone } = {}) {
  return page.evaluate(({ memberIds, label, tone }) => {
    window.dispatchEvent(new CustomEvent('a6:highlight-regions', {
      detail: {
        regions: [{ memberIds, label, tone }],
      },
    }))
  }, { memberIds: shapeIds, label, tone })
}

function hullRect() {
  return page.evaluate(() => {
    const el = document.querySelector('.nce-cluster-hull')
    if (!el) return null
    return {
      left: parseFloat(el.style.left),
      top: parseFloat(el.style.top),
      width: parseFloat(el.style.width),
      height: parseFloat(el.style.height),
      label: el.querySelector('.nce-cluster-hull__label')?.textContent || null,
    }
  })
}

function memberBounds(ids) {
  return page.evaluate((memberIds) => {
    const store = window.__canvasStore()
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const id of memberIds) {
      const s = store.shapes[id]
      if (!s) continue
      x0 = Math.min(x0, s.x); y0 = Math.min(y0, s.y)
      x1 = Math.max(x1, s.x + s.w); y1 = Math.max(y1, s.y + s.h)
    }
    return { x0, y0, x1, y1 }
  }, ids)
}

test('highlight_group draws a labeled hull that encloses exactly the referenced shapes', async () => {
  await resetCanvas()
  await seedTwoClusters()

  await highlightGroup(LEFT, { label: 'Foundation', tone: 'cool' })

  await expect.poll(hullRect, { timeout: 3000 }).not.toBeNull()

  const hull = await hullRect()
  const members = await memberBounds(LEFT)

  expect(hull.left).toBeLessThanOrEqual(members.x0)
  expect(hull.top).toBeLessThanOrEqual(members.y0)
  expect(hull.left + hull.width).toBeGreaterThanOrEqual(members.x1)
  expect(hull.top + hull.height).toBeGreaterThanOrEqual(members.y1)

  const right = await memberBounds(RIGHT)
  expect(hull.left + hull.width).toBeLessThan(right.x0)

  expect(hull.label).toBe('Foundation')

  await expect(page.locator('.nce-cluster-hull')).toHaveCount(1)
})

test('a new highlight replaces the previous one (single active read)', async () => {
  await resetCanvas()
  await seedTwoClusters()

  await highlightGroup(LEFT, { label: 'Left' })
  await expect.poll(hullRect, { timeout: 3000 }).not.toBeNull()

  await highlightGroup(RIGHT, { label: 'Right' })

  await expect(page.locator('.nce-cluster-hull')).toHaveCount(1)
  const hull = await hullRect()
  const right = await memberBounds(RIGHT)
  expect(hull.left).toBeLessThanOrEqual(right.x0)
  expect(hull.left + hull.width).toBeGreaterThanOrEqual(right.x1)
  expect(hull.label).toBe('Right')
})

test('dispatching an empty highlight set clears the hull', async () => {
  await resetCanvas()
  await seedTwoClusters()

  await highlightGroup(LEFT)
  await expect(page.locator('.nce-cluster-hull')).toHaveCount(1)

  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('a6:highlight-regions', { detail: { regions: [] } }))
  })
  await expect(page.locator('.nce-cluster-hull')).toHaveCount(0)
})
