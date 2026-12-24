/**
 * Native Canvas — Arrows inside frames
 *
 * Regression: ArrowLayer used to paint behind ShapeLayer, so a frame's
 * opaque fill hid every connector that crossed it.
 *
 * Run: npx playwright test tests/playwright/native-arrows-in-frames.spec.js
 */
import { test, expect } from '@playwright/test'
import { mkdirSync } from 'fs'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const SNAP_DIR = 'test-results/arrow-in-frame'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  mkdirSync(SNAP_DIR, { recursive: true })
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => { await page.close() })

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(250)
}

async function seedFrameWithArrow() {
  await resetCanvas()
  await page.evaluate(() => {
    const st = window.__canvasStore()
    Object.keys(st.shapes).forEach(id => st.deleteShape(id))
    st.setCamera({ x: 20, y: 20, z: 1 })
    st.addShape({
      id: 'af-frame',
      type: 'frame',
      x: 200,
      y: 160,
      w: 520,
      h: 280,
      props: { label: 'Frame', background: '#ffd6d6' },
    })
    st.addShape({
      id: 'af-note-a',
      type: 'note',
      parentId: 'af-frame',
      x: 230,
      y: 220,
      w: 140,
      h: 120,
      props: { content: 'A', color: '#F5CA49' },
    })
    st.addShape({
      id: 'af-note-b',
      type: 'note',
      parentId: 'af-frame',
      x: 540,
      y: 220,
      w: 140,
      h: 120,
      props: { content: 'B', color: '#7BB3D6' },
    })
    st.addShape({
      id: 'af-arrow',
      type: 'arrow',
      x: 230,
      y: 270,
      w: 450,
      h: 20,
      props: {
        startX: 0,
        startY: 10,
        endX: 450,
        endY: 10,
        startBinding: { shapeId: 'af-note-a' },
        endBinding: { shapeId: 'af-note-b' },
        color: '#111111',
        strokeWidth: 4,
        dash: 'solid',
        arrowheadEnd: 'arrow',
      },
    })
  })
  await page.waitForTimeout(250)
}

test('ArrowLayer paints after ShapeLayer so frame fills cannot cover arrows', async () => {
  await seedFrameWithArrow()

  const order = await page.evaluate(() => {
    const root = document.querySelector('.nce-root')
    const kids = [...(root?.children ?? [])]
    return {
      arrow: kids.findIndex(el => el.classList.contains('nce-arrow-layer')),
      shape: kids.findIndex(el => el.classList.contains('nce-shape-layer')),
    }
  })
  expect(order.arrow).toBeGreaterThan(-1)
  expect(order.shape).toBeGreaterThan(-1)
  expect(order.arrow).toBeGreaterThan(order.shape)
})

test('arrow between two notes inside a frame is parented and clipped', async () => {
  await seedFrameWithArrow()

  const state = await page.evaluate(() => {
    const st = window.__canvasStore()
    const arrow = st.shapes['af-arrow']
    const clip = document.querySelector('#nce-arrow-clip-af-frame')
    const arrowEl = document.querySelector('.nce-arrow-layer .nce-arrow[data-id="af-arrow"]')
    return {
      parentId: arrow?.parentId ?? null,
      hasClip: !!clip,
      hasArrow: !!arrowEl,
    }
  })
  expect(state.parentId).toBe('af-frame')
  expect(state.hasClip).toBe(true)
  expect(state.hasArrow).toBe(true)
})

test('arrow shaft is visible over the frame fill (not covered by white/pink)', async () => {
  await seedFrameWithArrow()

  const mid = await page.evaluate(() => {
    const st = window.__canvasStore()
    const a = st.shapes['af-note-a']
    const b = st.shapes['af-note-b']
    const root = document.querySelector('.nce-root')?.getBoundingClientRect()
    if (!a || !b || !root) return null
    const { x: cx, y: cy, z } = st.camera
    const pageX = (a.x + a.w + b.x) / 2
    const pageY = a.y + a.h / 2
    return {
      x: root.left + (pageX + cx) * z,
      y: root.top + (pageY + cy) * z,
    }
  })
  expect(mid).toBeTruthy()

  await page.screenshot({ path: `${SNAP_DIR}/01-arrow-in-frame.png` })

  const hit = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y)
    return {
      tag: el?.tagName ?? null,
      className: el?.className?.toString?.() ?? '',
      arrowId: el?.closest?.('.nce-arrow')?.getAttribute('data-id') ?? null,
      inArrowLayer: !!el?.closest?.('.nce-arrow-layer'),
    }
  }, mid)

  expect(hit.inArrowLayer || hit.arrowId === 'af-arrow').toBe(true)
})
