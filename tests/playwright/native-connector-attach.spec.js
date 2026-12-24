/**
 * Native Canvas — where an arrow attaches on a plain shape.
 * Drop deep inside → whole shape (side follows the other end).
 * Drop near an edge → that spot on the edge, pulled to the middle when close.
 * Run: npx playwright test tests/playwright/native-connector-attach.spec.js
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => { await page.close() })

const box = id => page.locator(`.nce-shape[data-id="${id}"]`).boundingBox()

async function setup(shapes) {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(250)
  await page.evaluate(list => {
    const store = window.__canvasStore()
    for (const s of list) store.addShape(s)
  }, shapes)
  await page.waitForTimeout(300)
}

const rect = (id, x, y, geo = 'rectangle') => ({
  id, type: 'primitive', x, y, w: 200, h: 100,
  props: { geo, fill: '#F5F1E8', stroke: '#2A2928', strokeWidth: 2, label: id },
})

const arrowIds = () => page.evaluate(() =>
  Object.values(window.__canvasStore().shapes).filter(s => s.type === 'arrow').map(s => s.id))

async function drawArrow(from, to) {
  const before = new Set(await arrowIds())
  await page.evaluate(() => { const st = window.__canvasStore(); st.setSelection([]); st.setCurrentTool('arrow') })
  await page.waitForTimeout(100)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 })
  await page.mouse.move(to.x, to.y, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(200)
  const id = (await arrowIds()).find(i => !before.has(i))
  expect(id, 'a new arrow was drawn').toBeTruthy()
  return page.evaluate(i => window.__canvasStore().shapes[i], id)
}

test('dropping an arrow in the middle of a shape binds to the whole shape', async () => {
  await setup([rect('A', 300, 300), rect('B', 700, 300)])
  const a = await box('A')
  const b = await box('B')
  const arrow = await drawArrow(
    { x: a.x + a.width / 2, y: a.y + a.height / 2 },
    { x: b.x + b.width / 2, y: b.y + b.height / 2 },
  )
  expect(arrow.props.startBinding).toEqual({ shapeId: 'A' })
  expect(arrow.props.endBinding).toEqual({ shapeId: 'B' })

  // Move B under A: the arrow now leaves A's bottom and enters B's top.
  await page.evaluate(() => window.__canvasStore().updateShape('B', { x: 300, y: 600 }))
  await page.waitForTimeout(200)
  const ends = await page.evaluate(id => {
    const s = window.__canvasStore().shapes[id]
    const p = s.props
    return { arrow: s, startBinding: p.startBinding, endBinding: p.endBinding }
  }, arrow.id)
  expect(ends.endBinding).toEqual({ shapeId: 'B' })
  await page.screenshot({ path: proofPath('arrow-attach-whole-shape-follows.png') })
})

test('dropping near an edge attaches at that spot, not only the middle', async () => {
  await setup([rect('A', 300, 300), rect('B', 700, 500)])
  const a = await box('A')
  const b = await box('B')
  const arrow = await drawArrow(
    { x: a.x + a.width / 2, y: a.y + a.height / 2 },
    { x: b.x + b.width * 0.25, y: b.y + 3 },
  )
  expect(arrow.props.endBinding.shapeId).toBe('B')
  expect(arrow.props.endBinding.anchor.side).toBe('n')
  expect(arrow.props.endBinding.anchor.t).toBeGreaterThan(0.2)
  expect(arrow.props.endBinding.anchor.t).toBeLessThan(0.3)

  const near = await drawArrow(
    { x: a.x + a.width / 2, y: a.y + a.height / 2 },
    { x: b.x + b.width / 2 + 4, y: b.y + b.height - 3 },
  )
  expect(near.props.endBinding.anchor).toEqual({ side: 's', t: 0.5 })
  await page.screenshot({ path: proofPath('arrow-attach-edge-spot.png') })
})

test('several arrows can land on one side of a decision diamond', async () => {
  await setup([
    rect('Ask', 300, 200), rect('Check', 300, 500),
    { ...rect('Decide', 700, 340, 'diamond'), w: 200, h: 140 },
  ])
  const d = await box('Decide')
  const ask = await box('Ask')
  const check = await box('Check')
  const one = await drawArrow(
    { x: ask.x + ask.width / 2, y: ask.y + ask.height / 2 },
    { x: d.x + 3, y: d.y + d.height * 0.3 },
  )
  const two = await drawArrow(
    { x: check.x + check.width / 2, y: check.y + check.height / 2 },
    { x: d.x + 3, y: d.y + d.height * 0.7 },
  )
  expect(one.props.endBinding.anchor.side).toBe('w')
  expect(two.props.endBinding.anchor.side).toBe('w')
  expect(two.props.endBinding.anchor.t - one.props.endBinding.anchor.t).toBeGreaterThan(0.25)
  await page.evaluate(() => window.__canvasStore().setSelection([]))
  await page.waitForTimeout(150)
  await page.screenshot({ path: proofPath('arrow-attach-diamond-two-in.png') })
})

test('holding Cmd/Ctrl leaves the arrow end loose, even right next to a shape', async () => {
  await setup([rect('A', 300, 300), rect('B', 700, 300)])
  const a = await box('A')
  const b = await box('B')
  const dropNear = { x: b.x - 12, y: b.y + b.height / 2 }

  // Without the key, a drop 12px off B snaps to it.
  const snapped = await drawArrow({ x: a.x + a.width / 2, y: a.y + a.height / 2 }, dropNear)
  expect(snapped.props.endBinding?.shapeId).toBe('B')

  await page.keyboard.down('Control')
  const loose = await drawArrow({ x: a.x + a.width / 2, y: a.y + a.height / 2 }, { ...dropNear, y: dropNear.y + 30 })
  await page.keyboard.up('Control')
  expect(loose.props.endBinding ?? null).toBeNull()
  // The end sits where the pointer let go, short of B's left edge (page x 700).
  const endX = loose.x + loose.props.endX
  expect(endX).toBeLessThan(700)
  expect(endX).toBeGreaterThan(680)
})
