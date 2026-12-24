/**
 * Arrows Em draws between two shapes stay drawn when the person zooms in on
 * them, far from the board's origin. Before, Em's connect saved the arrow at
 * 0,0 → 200,200 and the viewport cull read that box, so the arrow vanished
 * above ~50% zoom or once the origin left the screen.
 *
 * How the board is opened and how Em's change list reaches it is in
 * helpers/emBoard.js.
 */
import { test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'
import { expect, openBoard, readBoard, emChanges } from './helpers/emBoard.js'

const box = (id, label, x, y) => ({ id, type: 'primitive', x, y, w: 200, h: 120, props: { geo: 'rectangle', label } })
// Far from the origin, so a 0,0 box can never be on screen with them.
const SHAPES = [box('far-a', 'Plan', 3000, 2000), box('far-b', 'Ship', 3600, 2360)]

/** Centre the camera on a page point at a zoom, the way a pinch would leave it. */
async function lookAt(page, { x, y }, z) {
  await page.evaluate(({ x, y, z }) => {
    const store = window.__canvasStore()
    store.setCamera({ x: window.innerWidth / 2 / z - x, y: window.innerHeight / 2 / z - y, z })
  }, { x, y, z })
  await expect.poll(() => page.evaluate(() => window.__canvasStore().camera.z)).toBe(z)
}

const arrowOnScreen = (page, id) => page.locator(`.nce-arrow-layer .nce-arrow[data-id="${id}"] path`).first()
const between = { x: 3400, y: 2240 }

test('An arrow Em connects stays drawn at 125% zoom far from the origin', async ({ page }) => {
  await openBoard(page, [])
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]')

  // Em makes both boxes and joins them in one reply, as in the session where arrows vanished.
  await emChanges(page, [
    { op: 'create', type: 'shape', ref: 'plan', text: 'Plan', x: 3000, y: 2000, w: 200, h: 120 },
    { op: 'create', type: 'shape', ref: 'ship', text: 'Ship', x: 3600, y: 2360, w: 200, h: 120 },
    { op: 'connect', from: 'plan', to: 'ship', routing: 'elbow' },
  ], { goal: 'Link plan to ship' })
  const [arrow] = (await readBoard(page)).arrows()
  expect(arrow).toBeTruthy()
  // Stored where it is drawn, as a person's arrow is: not the 0,0 placeholder.
  expect(arrow.x).toBeGreaterThan(2900)
  expect(arrow.y).toBeGreaterThan(1900)

  for (const z of [1, 1.25, 2]) {
    await lookAt(page, between, z)
    await expect(arrowOnScreen(page, arrow.id)).toBeVisible()
  }
  await lookAt(page, between, 1.25)
  await page.screenshot({ path: proofPath('em-arrows-stay-on-zoom.png') })
})

test('An arrow saved with the old placeholder box still draws between its shapes', async ({ page }) => {
  // What boards saved before this fix hold for an Em arrow.
  const saved = {
    id: 'old-em-arrow', type: 'arrow', x: 0, y: 0, w: 200, h: 100,
    props: { startX: 0, startY: 0, endX: 200, endY: 200, startBinding: { shapeId: 'far-a' }, endBinding: { shapeId: 'far-b' }, strokeWidth: 1, routing: 'elbow', color: '#2A2929', arrowheadEnd: 'arrow' },
  }
  await openBoard(page, [...SHAPES, saved])
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]')

  await lookAt(page, between, 1.25)
  await expect(arrowOnScreen(page, 'old-em-arrow')).toBeVisible()
  await page.screenshot({ path: proofPath('em-arrows-old-board-on-zoom.png') })
})
