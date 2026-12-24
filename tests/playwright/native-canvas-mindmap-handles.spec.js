/**
 * Native Canvas — mind-map node handles stay quiet at rest.
 *
 * The + (add child) and – (collapse) chips show on hover or selection only,
 * so a resting map is just ideas and lines. A collapsed node keeps its count
 * chip, because that tells you children are hidden.
 * Target: /canvas-bench.
 */
import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const PROOF_DIR = path.join('test-results', 'mindmap-handles')

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 900, height: 420 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.evaluate(async () => {
    window.__mindmap = await import('/src/canvas-engine/mindmap/index.js')
  })
  // Let the board finish loading first: a late snapshot load would wipe a
  // map built too early.
  await page.waitForTimeout(800)
})

test.afterAll(async () => { await page?.close() })

async function buildMap() {
  for (let attempt = 0; attempt < 3; attempt++) {
    const ids = await seedMap()
    await page.waitForTimeout(250)
    const kept = await page.evaluate(id => Boolean(window.__canvasStore().shapes[id]), ids.root)
    if (kept) {
      await expect(page.locator(`[data-id="${ids.b}"] .nce-mindnode__toggle`)).toHaveCount(1)
      await page.mouse.move(5, 5)
      await page.waitForTimeout(250)
      return ids
    }
  }
  throw new Error('board load kept replacing the seeded map')
}

async function seedMap() {
  return page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    const mm = window.__mindmap
    const { mapId, rootId } = mm.createMap({ label: 'Plan the launch', x: 60, y: 150 })
    const [a, b] = mm.createNodes(rootId, ['Audience', 'Channels'])
    mm.createNodes(a, ['Early users', 'Partners'])
    mm.createNodes(b, ['Email', 'Events'])
    mm.applyLayout(mapId)
    mm.setCollapsed(b, true)
    mm.applyLayout(mapId)
    store.setSelection([])
    return { root: rootId, a, b }
  })
}

const opacity = (id, part) => page.locator(`[data-id="${id}"] .nce-mindnode__${part}`)
  .evaluate(el => Number(getComputedStyle(el).opacity))

async function shot(name) {
  fs.mkdirSync(PROOF_DIR, { recursive: true })
  await page.waitForTimeout(200)
  await page.screenshot({ path: path.join(PROOF_DIR, name) })
}

test('at rest only the collapsed count chip shows', async () => {
  const ids = await buildMap()
  expect(await opacity(ids.root, 'toggle')).toBe(0)
  expect(await opacity(ids.a, 'toggle')).toBe(0)
  expect(await opacity(ids.root, 'add')).toBe(0)
  expect(await opacity(ids.b, 'toggle')).toBe(1)
  await expect(page.locator(`[data-id="${ids.b}"] .nce-mindnode__toggle`)).toHaveText('2')
  await shot('rest.png')
})

test('hover shows + and – on that node only', async () => {
  const ids = await buildMap()
  await page.locator(`[data-id="${ids.a}"] .nce-mindnode`).hover()
  await page.waitForTimeout(150)
  expect(await opacity(ids.a, 'toggle')).toBe(1)
  expect(await opacity(ids.a, 'add')).toBe(1)
  expect(await opacity(ids.root, 'toggle')).toBe(0)
})

test('selection keeps + and – on, and – still collapses', async () => {
  const ids = await buildMap()
  await page.evaluate(id => window.__canvasStore().setSelection([id]), ids.a)
  await page.waitForTimeout(150)
  expect(await opacity(ids.a, 'toggle')).toBe(1)
  expect(await opacity(ids.a, 'add')).toBe(1)
  await shot('selected.png')
  await page.locator(`[data-id="${ids.a}"] .nce-mindnode__toggle`).click()
  const collapsed = await page.evaluate(id =>
    Boolean(window.__canvasStore().shapes[id].meta.mindmap.collapsed), ids.a)
  expect(collapsed).toBe(true)
})
