/**
 * Copy as image on a group — the PNG holds the group's members, not just the
 * paper behind them (A6-655). Groups have no body, so their members are what
 * the picture is made of.
 * Target: /canvas-bench. Shared page, reset between tests.
 */
import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const PROOF_DIR = path.join('test-results', 'group-export')

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => { await page?.close() })

async function placeTwoSketches() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset?.()
    store.setCamera?.({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'sketch-a', type: 'note', x: 120, y: 120, w: 220, h: 180,
      props: { variant: 'sticky', color: 'blue', content: 'Sketch A', fontSize: 18 },
    })
    store.addShape({
      id: 'sketch-b', type: 'note', x: 400, y: 160, w: 220, h: 180,
      props: { variant: 'sticky', color: 'green', content: 'Sketch B', fontSize: 18 },
    })
  })
  await page.waitForSelector('.nce-shape[data-id="sketch-b"]')
}

/**
 * Copy these ids as a PNG and read it back: for each member, whether the spot
 * just inside its top-left corner differs from an empty spot in the picture
 * (paper for a group, the frame body for a frame).
 */
async function membersDrawn(ids, members, emptyAt, proofName) {
  const { drawn, dataUrl } = await page.evaluate(async ({ ids, members, emptyAt }) => {
    const { resolveExportSet } = await import('/src/canvas-engine/export/exportUtils.js')
    const { captureSelectionAsPng } = await import('/src/canvas-engine/export/pngExporter.js')
    const { shapes, bounds } = resolveExportSet(ids)
    const blob = await captureSelectionAsPng(ids, { scale: 1 })
    const bmp = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = bmp.width
    canvas.height = bmp.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bmp, 0, 0)
    // captureSelectionAsPng pads the picture by EXPORT_PADDING + SHADOW_BLEED.
    const origin = (canvas.width - bounds.w) / 2
    const px = (x, y) => [...ctx.getImageData(Math.round(x - bounds.x + origin), Math.round(y - bounds.y + origin), 1, 1).data].slice(0, 3)
    const empty = px(emptyAt.x, emptyAt.y)
    const differs = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) > 24
    const drawn = Object.fromEntries(members.map((id) => [id, differs(px(shapes[id].x + 16, shapes[id].y + 16), empty)]))
    return { drawn, dataUrl: canvas.toDataURL('image/png') }
  }, { ids, members, emptyAt })
  if (proofName) {
    fs.mkdirSync(PROOF_DIR, { recursive: true })
    fs.writeFileSync(path.join(PROOF_DIR, proofName), Buffer.from(dataUrl.split(',')[1], 'base64'))
  }
  return drawn
}

test('copy as image on loose sketches draws them', async () => {
  await placeTwoSketches()
  expect(await membersDrawn(['sketch-a', 'sketch-b'], ['sketch-a', 'sketch-b'], { x: 370, y: 330 }))
    .toEqual({ 'sketch-a': true, 'sketch-b': true })
})

test('copy as image on a group draws its members (A6-655)', async () => {
  await placeTwoSketches()
  const groupId = await page.evaluate(() => window.__canvasStore().groupShapes(['sketch-a', 'sketch-b']))
  expect(groupId).toBeTruthy()
  await page.waitForTimeout(200)
  expect(await membersDrawn([groupId], ['sketch-a', 'sketch-b'], { x: 370, y: 330 }, 'ux-group-copy-as-image.png'))
    .toEqual({ 'sketch-a': true, 'sketch-b': true })
})

test('copy as image on a frame draws what it holds', async () => {
  await placeTwoSketches()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'frame-1', type: 'frame', x: 80, y: 80, w: 600, h: 320, props: { label: 'Sketches' } })
    for (const id of ['sketch-a', 'sketch-b']) store.updateShape(id, { parentId: 'frame-1' })
  })
  await page.waitForSelector('.nce-shape[data-id="frame-1"]')
  expect(await membersDrawn(['frame-1'], ['sketch-a', 'sketch-b'], { x: 370, y: 370 }))
    .toEqual({ 'sketch-a': true, 'sketch-b': true })
})
