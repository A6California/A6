/**
 * Native Canvas — Connectors (arrows, lines, hit layer)
 * Run: npx playwright test tests/playwright/native-connectors.spec.js
 */
import { test, expect } from '@playwright/test'
import { mkdirSync } from 'fs'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const SNAP_DIR = 'test-results/native-connectors'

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

test('native line shape renders in the shape layer', async () => {
  await resetCanvas()

  await page.evaluate(() => {
    window.__canvasStore?.().addShape({
      id: 'line-test-1',
      type: 'line',
      x: 516,
      y: 616,
      w: 328,
      h: 68,
      props: {
        points: [
          { x: 4, y: 4 },
          { x: 164, y: 64 },
          { x: 324, y: 4 },
        ],
        spline: 'cubic',
        color: '#4465e9',
        strokeWidth: 4,
        dash: 'solid',
      },
    })
  })
  await page.waitForTimeout(300)

  const storeLine = await page.evaluate(() => {
    const shapes = window.__canvasStore?.().shapes || {}
    return Object.values(shapes).filter(s => s.type === 'line').length
  })
  expect(storeLine).toBeGreaterThan(0)

  const lineLayerVisible = await page.locator('.nce-shape-layer .nce-line-slot path').count()
  expect(lineLayerVisible).toBeGreaterThan(0)
})

test('bound arrow between two notes', async () => {
  await resetCanvas()

  await page.evaluate(() => {
    const store = window.__canvasStore?.()
    store.addShape({
      id: 'test-note-a',
      type: 'note',
      x: 500,
      y: 600,
      w: 150,
      h: 150,
      props: { content: 'A', color: '#F5CA49' },
    })
    store.addShape({
      id: 'test-note-b',
      type: 'note',
      x: 780,
      y: 600,
      w: 150,
      h: 150,
      props: { content: 'B', color: '#7BB3D6' },
    })
    store.addShape({
      id: 'arrow-bound-test',
      type: 'arrow',
      x: 500,
      y: 600,
      w: 280,
      h: 1,
      props: {
        startX: 0,
        startY: 0,
        endX: 280,
        endY: 0,
        startBinding: { shapeId: 'test-note-a' },
        endBinding: { shapeId: 'test-note-b' },
        label: 'flow',
        color: '#2A2928',
        strokeWidth: 4,
        arrowheadEnd: 'arrow',
      },
    })
  })
  await page.waitForTimeout(200)

  const arrow = await page.evaluate(() => {
    const shapes = window.__canvasStore?.().shapes || {}
    return Object.values(shapes).find(s =>
      s.type === 'arrow' &&
      s.props.startBinding?.shapeId === 'test-note-a' &&
      s.props.endBinding?.shapeId === 'test-note-b'
    )
  })
  expect(arrow).toBeTruthy()
  expect(arrow.props.label).toBe('flow')
})

test('moving bound note keeps arrow binding', async () => {
  await page.evaluate(() => {
    window.__canvasStore?.().updateShape('test-note-b', { y: 720 })
  })
  await page.waitForTimeout(200)

  const noteY = await page.evaluate(() => window.__canvasStore?.().shapes['test-note-b']?.y)
  expect(noteY).toBe(720)

  const stillBound = await page.evaluate(() => {
    const arrow = window.__canvasStore?.().shapes['arrow-bound-test']
    return arrow?.props?.endBinding?.shapeId === 'test-note-b'
  })
  expect(stillBound).toBe(true)
})

test('line body drag translates without changing angle', async () => {
  await resetCanvas()

  await page.evaluate(() => {
    window.__canvasStore?.().addShape({
      id: 'move-line-test',
      type: 'line',
      x: 500,
      y: 600,
      w: 200,
      h: 1,
      props: {
        points: [{ x: 0, y: 0 }, { x: 200, y: 0 }],
        spline: 'line',
        color: '#2A2928',
        strokeWidth: 1,
        dash: 'solid',
      },
    })
  })
  await page.waitForTimeout(200)

  const clickPt = await page.evaluate(() => {
    const store = window.__canvasStore?.()
    const line = store?.shapes?.['move-line-test']
    const root = document.querySelector('.nce-root')?.getBoundingClientRect()
    if (!line || !root) return null
    const { x: cx, y: cy, z } = store.camera
    const pageX = line.x + 100
    const pageY = line.y
    return {
      x: root.left + (pageX + cx) * z,
      y: root.top + (pageY + cy) * z,
    }
  })
  expect(clickPt).toBeTruthy()

  await page.mouse.move(clickPt.x, clickPt.y)
  await page.mouse.down()
  await page.mouse.move(clickPt.x, clickPt.y + 40, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const after = await page.evaluate(() => {
    const line = window.__canvasStore?.().shapes?.['move-line-test']
    return line ? { y: line.y, endY: line.props.points[1].y } : null
  })
  expect(after).toBeTruthy()
  expect(after.y).toBeGreaterThan(600)
  expect(after.endY).toBe(0)
})

test('connector hit layer selects arrow over note body', async () => {
  // Local __resetCanvas re-applies fixtures and pans the camera; seed a clean
  // centered scene so the click lands on the arrow, not the bottom toolbar.
  await page.evaluate(() => {
    const store = window.__canvasStore?.()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'hit-note',
      type: 'note',
      x: 360,
      y: 220,
      w: 200,
      h: 200,
      props: { content: 'Under', color: '#F5CA49' },
    })
    store.addShape({
      id: 'hit-arrow',
      type: 'arrow',
      x: 360,
      y: 320,
      w: 200,
      h: 1,
      props: {
        startX: 0,
        startY: 0,
        endX: 200,
        endY: 0,
        color: '#2A2928',
        strokeWidth: 4,
        arrowheadEnd: 'arrow',
      },
    })
  })
  await page.waitForTimeout(200)

  const clickPt = await page.evaluate(() => {
    const store = window.__canvasStore?.()
    const arrow = store?.shapes?.['hit-arrow']
    const root = document.querySelector('.nce-root')?.getBoundingClientRect()
    if (!arrow || !root) return null
    const { x: cx, y: cy, z } = store.camera
    const pageX = arrow.x + (arrow.props.endX || 0) / 2
    const pageY = arrow.y + (arrow.props.endY || 0) / 2
    return {
      x: root.left + (pageX + cx) * z,
      y: root.top + (pageY + cy) * z,
    }
  })
  expect(clickPt).toBeTruthy()

  await page.mouse.click(clickPt.x, clickPt.y)
  await page.waitForTimeout(200)

  const selected = await page.evaluate(() => {
    const ids = [...(window.__canvasStore?.().selectedIds || [])]
    return ids
  })
  expect(selected).toContain('hit-arrow')
})

test('elbow routing renders three-segment path', async () => {
  await resetCanvas()

  await page.evaluate(() => {
    window.__canvasStore?.().addShape({
      id: 'elbow-arrow',
      type: 'arrow',
      x: 400,
      y: 400,
      w: 200,
      h: 200,
      props: {
        startX: 0,
        startY: 0,
        endX: 200,
        endY: 200,
        routing: 'elbow',
        color: '#e03131',
        strokeWidth: 4,
        arrowheadEnd: 'triangle',
      },
    })
  })
  await page.waitForTimeout(300)

  const pathD = await page.evaluate(() => {
    const layer = document.querySelector('.nce-arrow-layer')
    const path = layer?.querySelector('[data-id="elbow-arrow"] path[stroke="#e03131"]')
    return path?.getAttribute('d') || ''
  })
  expect(pathD).toMatch(/M .+ L .+ L .+/i)
})

test('connector manipulate sets arrow label', async () => {
  await resetCanvas()

  await page.evaluate(async () => {
    window.__canvasStore?.().addShape({
      id: 'label-arrow',
      type: 'arrow',
      x: 500,
      y: 500,
      w: 150,
      h: 0,
      props: {
        startX: 0,
        startY: 0,
        endX: 150,
        endY: 0,
        label: '',
        arrowheadEnd: 'arrow',
      },
    })
    window.__canvasStore().updateShape('label-arrow', { props: { label: 'go' } })
  })
  await page.waitForTimeout(200)

  const label = await page.evaluate(() =>
    window.__canvasStore?.().shapes?.['label-arrow']?.props?.label
  )
  expect(label).toBe('go')
})
