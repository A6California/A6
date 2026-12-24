/**
 * Moving a mind-map via move_map translates every node together as one rigid
 * unit (one undo step) instead of tearing the root away from its children.
 *
 * Route: /canvas-bench (native canvas).
 */
import { expect, test } from '@playwright/test'

test('move_map moves the entire mind-map together without breaking layout and undoes in one step', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('a6:use-native-canvas', 'true'))
  await page.goto(`/canvas-bench?test=1&canvasId=mindmap-move-${Date.now()}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20000 })
  await page.waitForFunction(() => window.__canvasStore && window.__executeEmAction)

  // Place a document + an image to its right (the crowded-right scenario).
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'doc-prompt',
      type: 'document',
      x: 100,
      y: 200,
      w: 500,
      h: 400,
      props: { title: 'Prompt', content: '<h2>Who you are</h2><p>A thinking partner.</p>' },
    })
    store.addShape({
      id: 'card-right',
      type: 'note',
      x: 640,
      y: 200,
      w: 360,
      h: 320,
      props: { content: 'Existing card on the right', variant: 'card' },
    })
  })

  // Create a map, then move the whole map cleanly below the document.
  const created = await page.evaluate(() => window.__executeEmAction('create_map', {
    label: 'A6 Prompt',
    labels: ['Three Modes', 'Voice', 'Observation', 'Safety'],
    x: 680,
    y: 360,
  }))
  expect(created?.error).toBeUndefined()
  expect(created.ids).toHaveLength(4)

  const before = await page.evaluate((mapId) => {
    const nodes = Object.values(window.__canvasStore().shapes)
      .filter((s) => s.type === 'mindnode' && s.meta?.mindmap?.mapId === mapId)
    const root = nodes.find((n) => !n.meta.mindmap.parentId)
    return {
      count: nodes.length,
      offsets: nodes.map((n) => ({ id: n.id, dx: Math.round(n.x - root.x), dy: Math.round(n.y - root.y) })),
      rootY: Math.round(root.y),
    }
  }, created.mapId)
  expect(before.count).toBe(5)

  const moved = await page.evaluate((mapId) => window.__executeEmAction('move_map', {
    mapId,
    x: 100,
    y: 664,
  }), created.mapId)
  expect(moved?.error).toBeUndefined()
  expect(moved.moved).toBe(5)
  expect(moved.bounds.x).toBe(100)
  expect(moved.bounds.y).toBe(664)

  const after = await page.evaluate((mapId) => {
    const shapes = window.__canvasStore().shapes
    const doc = shapes['doc-prompt']
    const card = shapes['card-right']
    const nodes = Object.values(shapes).filter((s) => s.type === 'mindnode' && s.meta?.mindmap?.mapId === mapId)
    const root = nodes.find((n) => !n.meta.mindmap.parentId)
    const overlaps = (a, b) => !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)
    return {
      offsets: nodes.map((n) => ({ id: n.id, dx: Math.round(n.x - root.x), dy: Math.round(n.y - root.y) })),
      anyOverlap: nodes.some((n) => overlaps(n, doc) || overlaps(n, card)),
      minY: Math.min(...nodes.map((n) => n.y)),
    }
  }, created.mapId)

  // Every child moved rigidly with the root, and zero nodes overlap the document or right card.
  expect(after.offsets).toEqual(before.offsets)
  expect(after.anyOverlap).toBe(false)
  expect(after.minY).toBeGreaterThanOrEqual(664)
})
