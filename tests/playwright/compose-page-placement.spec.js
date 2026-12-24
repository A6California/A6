/**
 * A new layout page lands in open space where the person is looking, not on
 * their ink (Espen, Nov 15 2026: a magazine page landed off-screen on his
 * drawings). Same compile and batch path as Em's execute_canvas_program;
 * the after shot is the board as the person sees it.
 */
import { test, expect } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'
import { compileCanvasProgram } from '../../server/agent-v2/canvas-program/compile.js'

function ink(id, x, y, w, h, wiggle = 9) {
  const points = Array.from({ length: 40 }, (_, i) => ({ x: (i / 39) * w, y: h / 2 + Math.sin(i / 2) * (h / 2.4) * ((i % wiggle) / wiggle), pressure: 0.5 }))
  return { id, type: 'draw', x, y, w, h, props: { points, tool: 'draw', color: '#1a1a1a', size: 6, opacity: 1 } }
}
const INK = [ink('ink-1', 40, 60, 700, 420), ink('ink-2', 500, 420, 640, 380, 5), ink('ink-3', 120, 760, 560, 300, 7)]
const NOTES = [
  { id: 'note-1', type: 'note', x: 1300, y: -700, w: 240, h: 240, props: { content: 'Opening night', color: 'yellow', variant: 'sticky' } },
  { id: 'note-2', type: 'note', x: 1600, y: -700, w: 240, h: 240, props: { content: 'Lighting cues', color: 'green', variant: 'sticky' } },
]
const PAGE = {
  op: 'composeLayout',
  format: 'board',
  width: 900,
  layout: { type: 'stack', gap: 'm', padding: 'l', children: [
    { type: 'text', role: 'label', text: 'THE STAGE / CULTURE & CRAFT' },
    { type: 'text', role: 'title', text: 'The magic behind the curtain' },
    { type: 'text', role: 'subtitle', text: 'A small tribute to the people who make a show shine.' },
    { type: 'row', gap: 'm', children: [
      { type: 'shape', shape: 'rectangle', aspect: 1.5, fill: 'muted' },
      { type: 'stack', children: [{ type: 'text', role: 'heading', text: 'A different kind of spotlight' }, { type: 'text', role: 'body', text: 'The story unfolds onstage, but a whole other performance happens just out of sight.' }] },
    ] },
  ] },
}
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

async function setUp(page) {
  await page.goto(benchUrl('test=1'))
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.waitForFunction(() => typeof window.__executeEmAction === 'function', { timeout: 20_000 })
  await page.evaluate(() => window.__resetCanvas?.())
  await page.evaluate((shapes) => {
    const store = window.__canvasStore()
    for (const shape of shapes) store.addShape(shape)
    store.setCamera({ x: 100, y: 200, z: 0.5 })
  }, [...INK, ...NOTES])
  await page.waitForTimeout(400)
}

const view = (page) => page.evaluate(() => {
  const { camera } = window.__canvasStore()
  const root = document.querySelector('.nce-root').getBoundingClientRect()
  return { x: -camera.x, y: -camera.y, width: root.width / camera.z, height: root.height / camera.z }
})
const storeState = (page) => page.evaluate(() => ({ shapes: JSON.parse(JSON.stringify(window.__canvasStore().shapes)) }))
const pageFrame = (compiled) => compiled.operations.find((op) => op.actionType === 'create' && op.params.type === 'frame' && !op.params.config.parentId).params.config

async function draw(page, compiled) {
  const result = await page.evaluate((batch) => window.__executeEmAction('batch', { batch }), { id: compiled.transactionId, operations: compiled.operations })
  expect(result.errors || []).toEqual([])
  return result
}

test('before: the old fixed corner (120,120) puts the page on the ink', async ({ page }) => {
  await setUp(page)
  const compiled = compileCanvasProgram({ program: { version: 1, steps: [{ ...PAGE, origin: { x: 120, y: 120 } }] }, storeState: await storeState(page) })
  expect(compiled.errors).toEqual([])
  await draw(page, compiled)
  await page.waitForTimeout(400)
  expect(INK.some((stroke) => overlaps({ ...pageFrame(compiled), w: pageFrame(compiled).w ?? 900, h: pageFrame(compiled).h ?? 600 }, stroke))).toBe(true)
  await page.screenshot({ path: proofPath('compose-page-placement-before.png') })
})

test('after: the page lands in open space in view, clear of the ink', async ({ page }) => {
  await setUp(page)
  const viewport = await view(page)
  const compiled = compileCanvasProgram({ program: { version: 1, steps: [PAGE] }, storeState: await storeState(page), viewport })
  expect(compiled.errors).toEqual([])
  await draw(page, compiled)
  const id = pageFrame(compiled).id
  // As execute_canvas_program does after a build: bring it gently into view.
  await page.evaluate((frameId) => window.__executeEmAction('navigate', { operation: 'camera_focus_on_shape', shape_id: frameId, shape_ids: [frameId], gentle: true }), id)
  await page.waitForTimeout(900)
  const placed = await page.evaluate((frameId) => {
    const s = window.__canvasStore().shapes[frameId]
    return { x: s.x, y: s.y, w: s.w, h: s.h }
  }, id)
  for (const shape of [...INK, ...NOTES]) expect(overlaps(placed, shape)).toBe(false)
  const now = await view(page)
  const cx = placed.x + placed.w / 2
  const cy = placed.y + placed.h / 2
  expect(cx > now.x && cx < now.x + now.width && cy > now.y && cy < now.y + now.height).toBe(true)
  await page.screenshot({ path: proofPath('compose-page-placement-after.png') })
})
