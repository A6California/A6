/**
 * A6-302 — large Em move batches must land every expected coordinate.
 *
 * Uses /canvas-bench + window.__executeEmAction (shared-page pattern).
 */
import { test, expect } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'

const BENCH_URL = benchUrl('test=1')

const CLUSTER_ORIGINS = [
  { x: 80, y: 80 },
  { x: 520, y: 80 },
  { x: 80, y: 420 },
  { x: 520, y: 420 },
]

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForFunction(() => typeof window.__executeEmAction === 'function', { timeout: 20000 })
  await page.waitForTimeout(300)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
}

function expectedPositions() {
  return Array.from({ length: 27 }, (_, i) => {
    const cluster = CLUSTER_ORIGINS[i % CLUSTER_ORIGINS.length]
    const slot = Math.floor(i / CLUSTER_ORIGINS.length)
    return {
      id: `sketch-${i}`,
      x: cluster.x + (slot % 3) * 70,
      y: cluster.y + Math.floor(slot / 3) * 70,
    }
  })
}

test('Em batch moves 27 image shapes into four clusters with exact coordinates', async () => {
  await resetCanvas()

  await page.evaluate(() => {
    const store = window.__canvasStore()
    for (let i = 0; i < 27; i += 1) {
      store.addShape({
        id: `sketch-${i}`,
        type: 'image',
        x: 40 + (i % 9) * 40,
        y: 40 + Math.floor(i / 9) * 40,
        w: 60,
        h: 60,
        props: {
          src: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
          label: `Sketch ${i + 1}`,
        },
      })
    }
  })

  const targets = expectedPositions()
  const batchResult = await page.evaluate((positions) => {
    return window.__executeEmAction('batch', {
      batch: {
        id: 'em-tx-a6-302-clusters',
        transactionId: 'em-tx-a6-302-clusters',
        goal: 'Cluster 27 sketches',
        operations: positions.map((pos, index) => ({
          id: `move-${index}`,
          actionType: 'manipulate',
          params: {
            operation: 'move',
            targets: [pos.id],
            params: { toX: pos.x, toY: pos.y },
          },
        })),
      },
    })
  }, targets)

  expect(batchResult?.success).toBe(true)
  expect(batchResult?.applied).toBe(27)
  expect(batchResult?.undo?.available).toBe(true)

  const coords = await page.evaluate(() => {
    const shapes = window.__canvasStore().shapes
    return Object.keys(shapes)
      .filter((id) => id.startsWith('sketch-'))
      .sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1]))
      .map((id) => ({ id, x: shapes[id].x, y: shapes[id].y }))
  })

  expect(coords).toEqual(targets)

  const clusterCount = await page.evaluate((origins) => {
    const shapes = Object.values(window.__canvasStore().shapes).filter((s) => String(s.id).startsWith('sketch-'))
    const occupied = new Set()
    for (const shape of shapes) {
      let best = 0
      let bestDist = Infinity
      origins.forEach((origin, index) => {
        const dist = Math.hypot((shape.x || 0) - origin.x, (shape.y || 0) - origin.y)
        if (dist < bestDist) {
          bestDist = dist
          best = index
        }
      })
      occupied.add(best)
    }
    return occupied.size
  }, CLUSTER_ORIGINS)

  expect(clusterCount).toBeGreaterThanOrEqual(4)

  // One batch undo restores the original scatter (human undo preserved).
  await page.keyboard.press('Control+Z')
  await expect.poll(async () => {
    return page.evaluate(() => window.__canvasStore().shapes['sketch-0']?.x)
  }).toBe(40)
})

test('relative move transport retry does not apply twice for the same actionId', async () => {
  await resetCanvas()

  await page.waitForFunction(() => typeof window.__executeEmActionIdempotent === 'function', {
    timeout: 10000,
  })

  await page.evaluate(() => {
    window.__canvasStore().addShape({
      id: 'retry-note',
      type: 'note',
      x: 100,
      y: 100,
      w: 150,
      h: 150,
      props: { content: 'Retry me', color: 'black', variant: 'sticky' },
    })
  })

  const outcome = await page.evaluate(async () => {
    const actionId = `v2_playwright_relative_retry_${Date.now()}`
    const params = { operation: 'move', targets: ['retry-note'], params: { dx: 50, dy: 25 } }
    const first = await window.__executeEmActionIdempotent(actionId, 'manipulate', params)
    const second = await window.__executeEmActionIdempotent(actionId, 'manipulate', params)
    const shape = window.__canvasStore().shapes['retry-note']
    return {
      firstReplay: first.idempotentReplay,
      secondReplay: second.idempotentReplay,
      x: shape.x,
      y: shape.y,
    }
  })

  expect(outcome.firstReplay).toBe(false)
  expect(outcome.secondReplay).toBe(true)
  expect(outcome.x).toBe(150)
  expect(outcome.y).toBe(125)
})
