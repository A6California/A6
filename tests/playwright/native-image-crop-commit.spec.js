/**
 * Native canvas — exiting crop mode must bake world-anchor into legacy pan/scale.
 *
 * Regression: deselecting (click outside) cleared imageFramingShapeId without calling
 * legacyPropsFromImageWorld, so stale pan/scale made the image look re-centered.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'

test.describe.configure({ mode: 'serial' })

let page

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_PATH, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.waitForTimeout(300)
})

test.afterAll(async () => {
  await page.close()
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

test('clearSelection commits image world anchor to pan/fill (no stale centering)', async () => {
  await resetCanvas()

  const result = await page.evaluate(() => {
    const store = window.__canvasStore()
    const pageId = store.currentPageId
    const sid = store.addShape({
      type: 'image',
      pageId,
      x: 100,
      y: 100,
      w: 200,
      h: 200,
      props: {
        src: '',
        alt: '',
        naturalW: 400,
        naturalH: 400,
        imageFillScale: 1,
        imagePanX: 0,
        imagePanY: 0,
        imageWorldCX: 250,
        imageWorldCY: 200,
        imageWorldW: 400,
        imageWorldH: 400,
      },
    })
    store.setImageFramingShapeId(sid)
    store.updateShape(sid, { x: 50, y: 100 })
    store.clearSelection()
    const sh = window.__canvasStore().shapes[sid]
    return {
      hasWorldCX: sh.props.imageWorldCX != null,
      imagePanX: sh.props.imagePanX,
      imagePanY: sh.props.imagePanY,
      imageFillScale: sh.props.imageFillScale,
    }
  })

  expect(result.hasWorldCX).toBe(false)
  expect(result.imagePanX).toBeCloseTo(100, 5)
  expect(result.imagePanY).toBeCloseTo(0, 5)
  expect(result.imageFillScale).toBeCloseTo(2, 5)
})

test('resizing a cropped image keeps the same subject (no slide)', async () => {
  await resetCanvas()

  const result = await page.evaluate(async () => {
    const { scaleImageFillForResize, imagePointAtViewportCenter } = await import('/src/canvas-engine/utils/imageFill.js')
    const store = window.__canvasStore()
    const sid = store.addShape({
      type: 'image',
      pageId: store.currentPageId,
      x: 100,
      y: 100,
      w: 200,
      h: 200,
      props: {
        src: '',
        naturalW: 400,
        naturalH: 400,
        imageFillScale: 2,
        imagePanX: 50,
        imagePanY: 0,
      },
    })
    const before = window.__canvasStore().shapes[sid]
    const centerBefore = imagePointAtViewportCenter(before)
    const fill = scaleImageFillForResize(before, 400, 400)
    store.updateShape(sid, { w: 400, h: 400, props: fill })
    const after = window.__canvasStore().shapes[sid]
    const centerAfter = imagePointAtViewportCenter(after)
    return {
      panX: after.props.imagePanX,
      nxBefore: centerBefore.nx,
      nxAfter: centerAfter.nx,
    }
  })

  expect(result.panX).toBeCloseTo(100, 5)
  expect(result.nxAfter).toBeCloseTo(result.nxBefore, 5)
})

test('Option-inset crop keeps the frame center', async () => {
  await resetCanvas()

  const result = await page.evaluate(async () => {
    const { computeResizeBbox } = await import('/src/canvas-engine/utils/resizeMath.js')
    return computeResizeBbox({
      anchor: 'se',
      origBbox: { x: 100, y: 100, w: 200, h: 200 },
      totalDx: -40,
      totalDy: -40,
      fromCenter: true,
    })
  })

  expect(result.w).toBe(120)
  expect(result.h).toBe(120)
  expect(result.x + result.w / 2).toBe(200)
  expect(result.y + result.h / 2).toBe(200)
})
