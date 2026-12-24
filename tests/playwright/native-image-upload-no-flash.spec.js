/**
 * Native canvas image drop — no placeholder flash on src upgrades.
 *
 * Places an image with a data URL, waits until ready, then swaps src to a
 * second data URL (simulating compress → Blob upgrade). The shape must stay
 * data-nce-image-ready="1" across the swap (no blank / placeholder flash).
 *
 * Also covers the batch-upload failure mode: blob preview revoked while a slow
 * HTTPS upgrade is still decoding — paint must hold.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'

test.describe.configure({ mode: 'serial' })

let page

// 1×1 PNG
const PNG_A =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
// 1×1 PNG with different bytes
const PNG_B =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_PATH, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.waitForTimeout(500)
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

test('image src swap keeps ready paint (no placeholder flash)', async () => {
  await resetCanvas()

  const shapeId = await page.evaluate(({ pngA }) => {
    const store = window.__canvasStore()
    return store.addShape({
      type: 'image',
      x: 500,
      y: 600,
      w: 200,
      h: 200,
      props: { src: pngA, alt: 'flash-test', naturalW: 1, naturalH: 1 },
    })
  }, { pngA: PNG_A })

  await expect(page.locator('.nce-image[data-nce-image-ready="1"]')).toBeVisible({ timeout: 5000 })

  const samples = await page.evaluate(async ({ id, pngB }) => {
    const store = window.__canvasStore()
    const shape = store.shapes[id]
    store.updateShape(id, { props: { ...shape.props, src: pngB } })

    const out = []
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => requestAnimationFrame(r))
      const el = document.querySelector('.nce-image')
      out.push({
        ready: el?.getAttribute('data-nce-image-ready') ?? null,
        loading: el?.classList.contains('nce-image--loading') ?? null,
        placeholder: Boolean(el?.querySelector('.nce-image__placeholder')),
      })
    }
    return out
  }, { id: shapeId, pngB: PNG_B })

  expect(samples.length).toBeGreaterThan(0)
  expect(samples.every((v) => v.ready === '1')).toBe(true)
  expect(samples.every((v) => v.loading === false)).toBe(true)
  expect(samples.every((v) => v.placeholder === false)).toBe(true)

  await expect(page.locator('.nce-image[data-nce-image-ready="1"]')).toBeVisible()
})

test('object-URL preview then data-URL upgrade stays ready', async () => {
  await resetCanvas()

  const result = await page.evaluate(async ({ pngA, pngB }) => {
    const store = window.__canvasStore()
    const bin = Uint8Array.from(atob(pngA.split(',')[1]), (c) => c.charCodeAt(0))
    const blob = new Blob([bin], { type: 'image/png' })
    const previewUrl = URL.createObjectURL(blob)

    const id = store.addShape({
      type: 'image',
      x: 520,
      y: 620,
      w: 180,
      h: 180,
      props: { src: previewUrl, alt: 'preview', naturalW: 1, naturalH: 1 },
    })

    for (let i = 0; i < 60; i++) {
      const el = document.querySelector('.nce-image')
      if (el?.getAttribute('data-nce-image-ready') === '1') break
      await new Promise((r) => requestAnimationFrame(r))
    }

    const live = window.__canvasStore()
    const shape = live.shapes[id]
    if (!shape) return { samples: [], finalReady: null, error: 'shape missing after add' }
    live.updateShape(id, { props: { ...shape.props, src: pngB } })

    const samples = []
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => requestAnimationFrame(r))
      const el = document.querySelector('.nce-image')
      samples.push({
        ready: el?.getAttribute('data-nce-image-ready') ?? null,
        placeholder: Boolean(el?.querySelector('.nce-image__placeholder')),
      })
    }

    URL.revokeObjectURL(previewUrl)
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => requestAnimationFrame(r))
      const el = document.querySelector('.nce-image')
      samples.push({
        ready: el?.getAttribute('data-nce-image-ready') ?? null,
        placeholder: Boolean(el?.querySelector('.nce-image__placeholder')),
      })
    }

    return {
      samples,
      finalReady: document.querySelector('.nce-image')?.getAttribute('data-nce-image-ready'),
    }
  }, { pngA: PNG_A, pngB: PNG_B })

  expect(result.samples.every((v) => v.ready === '1')).toBe(true)
  expect(result.samples.every((v) => v.placeholder === false)).toBe(true)
  expect(result.finalReady).toBe('1')
})

test('slow https upgrade after early blob revoke keeps ready paint', async () => {
  await resetCanvas()

  const result = await page.evaluate(async ({ pngA, pngB }) => {
    const store = window.__canvasStore()
    const bin = Uint8Array.from(atob(pngA.split(',')[1]), (c) => c.charCodeAt(0))
    const blob = new Blob([bin], { type: 'image/png' })
    const previewUrl = URL.createObjectURL(blob)

    const id = store.addShape({
      type: 'image',
      x: 540,
      y: 640,
      w: 160,
      h: 160,
      props: { src: previewUrl, alt: 'slow-upgrade', naturalW: 1, naturalH: 1 },
    })

    for (let i = 0; i < 60; i++) {
      if (document.querySelector('.nce-image')?.getAttribute('data-nce-image-ready') === '1') break
      await new Promise((r) => requestAnimationFrame(r))
    }

    const live = window.__canvasStore()
    const shape = live.shapes[id]
    live.updateShape(id, { props: { ...shape.props, src: pngA } })

    for (let i = 0; i < 12; i++) await new Promise((r) => requestAnimationFrame(r))

    URL.revokeObjectURL(previewUrl)

    const samples = []
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => requestAnimationFrame(r))
      const el = document.querySelector('.nce-image')
      samples.push(el?.getAttribute('data-nce-image-ready') ?? null)
    }

    const again = window.__canvasStore()
    const s2 = again.shapes[id]
    again.updateShape(id, { props: { ...s2.props, src: pngB } })

    for (let i = 0; i < 16; i++) {
      await new Promise((r) => requestAnimationFrame(r))
      samples.push(document.querySelector('.nce-image')?.getAttribute('data-nce-image-ready') ?? null)
    }

    return {
      samples,
      paint: document.querySelector('.nce-image')?.getAttribute('data-nce-image-paint'),
      placeholder: Boolean(document.querySelector('.nce-image .nce-image__placeholder')),
    }
  }, { pngA: PNG_A, pngB: PNG_B })

  expect(result.samples.every((v) => v === '1')).toBe(true)
  expect(result.placeholder).toBe(false)
  expect(result.paint).toBe('data')
})
