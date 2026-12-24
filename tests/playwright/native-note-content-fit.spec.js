/**
 * Em note content-fit — grow sticky box (then font) so text is readable.
 *
 * Route: /canvas-bench?test=1. Creates via window.__executeEmAction.
 */
import { test, expect } from '@playwright/test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { benchUrl } from './helpers/bench.js'

const BENCH_URL = benchUrl('test=1')
const ARTIFACTS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../.artifacts/note-content-fit',
)

const SHORT = 'CFO opener'
const LONG =
  'Lead with the 3-week cost-avoidance window — pilot shows finance can defer the Q3 hire without slowing the launch.'
const CONSTELLATION = 'Use the board for constellation rather than prose.'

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

async function emCreateNote({ id, text, w = 150, h = 150, fitPolicy } = {}) {
  return page.evaluate(async (args) => {
    const res = await window.__executeEmAction('create', {
      type: 'note',
      config: {
        id: args.id,
        x: 120,
        y: 100,
        w: args.w,
        h: args.h,
        text: args.text,
        color: 'yellow',
        ...(args.fitPolicy ? { meta: { fitPolicy: args.fitPolicy } } : {}),
      },
    })
    const shape = window.__canvasStore().shapes[args.id] || window.__NCE_EDITOR__?.getShape?.(res?.id)
    return {
      id: res?.id || args.id,
      w: shape?.w,
      h: shape?.h,
      fontSize: shape?.props?.fontSize,
      variant: shape?.props?.variant,
      contentFit: shape?.meta?.contentFit,
      content: shape?.props?.content,
    }
  }, { id, text, w, h, fitPolicy })
}

test('before: fixed 150×150 sticky clips long Em copy (fitPolicy fixed)', async () => {
  await resetCanvas()
  const before = await emCreateNote({
    id: 'note-fit-before',
    text: LONG,
    fitPolicy: 'fixed',
  })

  expect(before.w).toBe(150)
  expect(before.h).toBe(150)
  // Without auto-fit, sticky still gets design font — content overflows the box.
  expect(before.fontSize).toBe(36)

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
  await page.waitForTimeout(150)

  const shot = page.locator('.nce-shape[data-id="note-fit-before"]')
  await expect(shot).toBeVisible()
  await shot.screenshot({ path: path.join(ARTIFACTS, 'before-clipped-150.png') })
})

test('after: Em sticky grows so the long sentence is readable', async () => {
  await resetCanvas()
  const after = await emCreateNote({
    id: 'note-fit-after',
    text: LONG,
  })

  expect(after.variant).toBe('sticky')
  expect(after.fontSize).toBeGreaterThanOrEqual(20)
  // Height-only: width stays at the create floor; height absorbs the copy.
  expect(after.w).toBe(150)
  expect(after.h).toBeGreaterThan(150)
  expect(after.contentFit?.overflow).toBe(false)

  // Visible text should include the distinctive phrase (not clipped away).
  const body = page.locator('.nce-shape[data-id="note-fit-after"] .nce-note__body')
  await expect(body).toContainText('cost-avoidance', { timeout: 5000 })

  await page.evaluate(() => {
    window.__canvasStore().setCamera({ x: 0, y: 0, z: 1 })
  })
  await page.waitForTimeout(150)

  const shot = page.locator('.nce-shape[data-id="note-fit-after"]')
  await shot.screenshot({ path: path.join(ARTIFACTS, 'after-fitted.png') })

  // Full-canvas comparison strip: short vs long side by side
  await resetCanvas()
  await page.evaluate(async () => {
    await window.__executeEmAction('create', {
      type: 'note',
      config: { id: 'note-fit-short', x: 80, y: 120, w: 150, h: 150, text: 'CFO opener', color: 'yellow' },
    })
    await window.__executeEmAction('create', {
      type: 'note',
      config: {
        id: 'note-fit-long',
        x: 320,
        y: 100,
        w: 150,
        h: 150,
        text:
          'Lead with the 3-week cost-avoidance window — pilot shows finance can defer the Q3 hire without slowing the launch.',
        color: 'yellow',
      },
    })
    window.__canvasStore().setCamera({ x: 0, y: 0, z: 1 })
  })
  await page.waitForTimeout(200)

  const short = await page.evaluate(() => {
    const s = window.__canvasStore().shapes['note-fit-short']
    return { w: s.w, h: s.h, fontSize: s.props.fontSize }
  })
  const long = await page.evaluate(() => {
    const s = window.__canvasStore().shapes['note-fit-long']
    return { w: s.w, h: s.h, fontSize: s.props.fontSize }
  })
  expect(short.fontSize).toBe(36)
  expect(long.w).toBe(short.w)
  expect(long.h).toBeGreaterThan(short.h)

  await page.locator('.nce-root').screenshot({
    path: path.join(ARTIFACTS, 'side-by-side-short-vs-long.png'),
  })
})

test('short Em sticky stays Post-it sized at 36px', async () => {
  await resetCanvas()
  const short = await emCreateNote({ id: 'note-fit-tiny', text: SHORT })
  expect(short.fontSize).toBe(36)
  expect(short.w).toBeGreaterThanOrEqual(150)
  expect(short.h).toBeGreaterThanOrEqual(150)
  // Height-only growth (A6-375): short labels keep the starting width.
  expect(short.w).toBe(150)
  expect(short.h).toBeLessThanOrEqual(240)
})

test('8-word constellation sticky shrinks type so the last line is not clipped', async () => {
  await resetCanvas()
  const note = await emCreateNote({
    id: 'note-fit-constellation',
    text: CONSTELLATION,
  })

  expect(note.fontSize).toBeLessThan(36)
  expect(note.fontSize).toBeGreaterThanOrEqual(20)
  expect(note.contentFit?.overflow).toBe(false)

  const body = page.locator('.nce-shape[data-id="note-fit-constellation"] .nce-note__body')
  await expect(body).toContainText('prose', { timeout: 5000 })

  // Last line must be fully inside the shape box (no descender clip).
  const metrics = await page.evaluate(() => {
    const shapeEl = document.querySelector('.nce-shape[data-id="note-fit-constellation"]')
    const bodyEl = shapeEl?.querySelector('.nce-note__body')
    if (!shapeEl || !bodyEl) return null
    const shape = shapeEl.getBoundingClientRect()
    const bodyBox = bodyEl.getBoundingClientRect()
    return {
      bodyBottom: bodyBox.bottom,
      shapeBottom: shape.bottom,
      overflowPx: bodyBox.bottom - shape.bottom,
      text: bodyEl.innerText,
    }
  })
  expect(metrics?.text || '').toMatch(/prose/i)
  expect(metrics.overflowPx).toBeLessThanOrEqual(1)

  await page.evaluate(() => {
    window.__canvasStore().setCamera({ x: 0, y: 0, z: 1 })
  })
  await page.waitForTimeout(150)
  await page.locator('.nce-shape[data-id="note-fit-constellation"]').screenshot({
    path: path.join(ARTIFACTS, 'constellation-fitted.png'),
  })
})
