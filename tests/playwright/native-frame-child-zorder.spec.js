/**
 * Native Canvas — Frame child z-order (flat render model)
 *
 * Regression for: a circle dropped on a note that sits in front of a frame
 * would drop BEHIND the note once it became the frame's child (it was DOM-nested
 * inside the frame's stacking context). Frame children now render as flat
 * siblings with a global z-index and are clipped to the frame via clip-path,
 * so a child keeps its true page-level stacking.
 *
 * Run: npx playwright test tests/playwright/native-frame-child-zorder.spec.js
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'


let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => { await page.close() })

// Clear the bench fixtures and seed the exact bug scenario with deterministic z.
async function seedScenario() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(300)
  await page.evaluate(() => {
    const st = window.__canvasStore()
    Object.keys(st.shapes).forEach(id => st.deleteShape(id))
    st.addShape({ id: 'zt-frame', type: 'frame', x: 540, y: 360, w: 320, h: 260, zIndex: 1, props: { label: 'Z', background: '#ffffff' } })
    st.addShape({ id: 'zt-note', type: 'note', x: 580, y: 400, w: 240, h: 170, zIndex: 5, props: { content: 'Note in front of frame' } })
    st.addShape({ id: 'zt-circle', type: 'primitive', x: 690, y: 450, w: 56, h: 56, zIndex: 10, props: { geo: 'ellipse', fill: '#333333' } })
    // Adopt the circle into the frame, exactly like dropping it inside.
    st.setParent('zt-circle', 'zt-frame')
  })
  await page.waitForTimeout(250)
}

test('adopted frame child keeps a higher zIndex than the note in front of the frame', async () => {
  await seedScenario()
  const z = await page.evaluate(() => {
    const s = window.__canvasStore().shapes
    return { circle: s['zt-circle'].zIndex, note: s['zt-note'].zIndex, parent: s['zt-circle'].parentId }
  })
  expect(z.parent).toBe('zt-frame')
  expect(z.circle).toBeGreaterThan(z.note)
})

test('frame children render as flat siblings (not DOM-nested) with a clip-path', async () => {
  await seedScenario()

  // The child is a direct child of the shape layer, not nested in the frame.
  const flatChildCount = await page.locator('.nce-shape-layer > .nce-shape[data-id="zt-circle"]').count()
  expect(flatChildCount).toBe(1)

  // Legacy nested container should no longer be used.
  const nestedContainers = await page.locator('.nce-frame__children').count()
  expect(nestedContainers).toBe(0)

  // Frame child is clipped to its frame via clip-path.
  const clipPath = await page.evaluate(() => {
    const el = document.querySelector('.nce-shape-layer > .nce-shape[data-id="zt-circle"]')
    return el ? getComputedStyle(el).clipPath : null
  })
  expect(clipPath).toContain('inset')
})

test('circle paints on top of the note (elementFromPoint resolves to the child)', async () => {
  await seedScenario()

  const box = await page.locator('.nce-shape[data-id="zt-circle"]').boundingBox()
  expect(box).not.toBeNull()
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2

  const topId = await page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x, y)
    return el?.closest?.('.nce-shape[data-id]')?.dataset?.id ?? null
  }, [cx, cy])

  expect(topId).toBe('zt-circle')
})

test('bringToFront on the child does NOT lift the frame to the front', async () => {
  await seedScenario()

  const frameZBefore = await page.evaluate(() => window.__canvasStore().shapes['zt-frame'].zIndex)
  await page.evaluate(() => window.__canvasStore().bringToFront(['zt-circle']))
  await page.waitForTimeout(150)

  const after = await page.evaluate(() => {
    const s = window.__canvasStore().shapes
    return { circle: s['zt-circle'].zIndex, note: s['zt-note'].zIndex, frame: s['zt-frame'].zIndex }
  })
  expect(after.circle).toBeGreaterThan(after.note)
  expect(after.frame).toBe(frameZBefore)
})
