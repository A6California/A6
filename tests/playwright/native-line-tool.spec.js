/**
 * Native Canvas — Line tool (point-to-point, stroke-only, 45° snap)
 * Run: npx playwright test tests/playwright/native-line-tool.spec.js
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

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(250)
}

async function activateLineTool() {
  await page.getByTestId('native-toolbar-shapes-menu').click()
  await page.locator('.nce-shapes-palette__btn').filter({ hasText: 'Line' }).click()
  await page.waitForTimeout(150)
  const tool = await page.evaluate(() => window.__canvasStore?.().currentTool)
  expect(tool).toBe('line')
}

test('line tool draws diagonal type:line segment', async () => {
  await resetCanvas()
  await activateLineTool()

  await page.mouse.move(520, 620)
  await page.mouse.down()
  await page.mouse.move(680, 740)
  await page.mouse.up()
  await page.waitForTimeout(350)

  const lineShape = await page.evaluate(() => {
    const shapes = Object.values(window.__canvasStore?.().shapes || {})
    const line = shapes.find(s => s.type === 'line')
    if (!line?.props?.points?.length) return null
    const pts = line.props.points
    const dx = pts[pts.length - 1].x - pts[0].x
    const dy = pts[pts.length - 1].y - pts[0].y
    return { type: line.type, pointCount: pts.length, dx, dy, strokeWidth: line.props.strokeWidth }
  })

  expect(lineShape).not.toBeNull()
  expect(lineShape.type).toBe('line')
  expect(lineShape.pointCount).toBe(2)
  expect(Math.abs(lineShape.dy)).toBeGreaterThan(20)
  expect(Math.abs(lineShape.dx)).toBeGreaterThan(20)
})

test('shift-draw snaps to 45° interval', async () => {
  await resetCanvas()
  await activateLineTool()

  await page.keyboard.down('Shift')
  await page.mouse.move(520, 620)
  await page.mouse.down()
  await page.mouse.move(700, 680)
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await page.waitForTimeout(350)

  const angleDeg = await page.evaluate(() => {
    const line = Object.values(window.__canvasStore?.().shapes || {}).find(s => s.type === 'line')
    if (!line?.props?.points?.length) return null
    const [a, b] = line.props.points
    const dx = b.x - a.x
    const dy = b.y - a.y
    return (Math.atan2(dy, dx) * 180) / Math.PI
  })

  expect(angleDeg).not.toBeNull()
  const normalized = ((angleDeg % 360) + 360) % 360
  const snapped = Math.round(normalized / 45) * 45 % 360
  expect(Math.abs(normalized - snapped)).toBeLessThan(2)
})

test('selected line hides axis-aligned selection rect', async () => {
  await resetCanvas()
  await activateLineTool()

  await page.mouse.move(540, 640)
  await page.mouse.down()
  await page.mouse.move(720, 640)
  await page.mouse.up()
  await page.waitForTimeout(300)

  const lineId = await page.evaluate(() => {
    const line = Object.values(window.__canvasStore?.().shapes || {}).find(s => s.type === 'line')
    if (!line) return null
    window.__canvasStore().setSelection([line.id])
    return line.id
  })
  expect(lineId).toBeTruthy()
  await page.waitForTimeout(200)

  const selectionRects = await page.locator('.nce-selection-layer rect.nce-selection-box, .nce-selection-layer rect[stroke="#1971C2"]').count()
  expect(selectionRects).toBe(0)

  const handles = await page.locator('.nce-line-handles circle').count()
  expect(handles).toBeGreaterThan(0)
})

test('a new line stacks in the shape layer above existing shapes', async () => {
  await resetCanvas()
  await activateLineTool()

  await page.mouse.move(520, 620)
  await page.mouse.down()
  await page.mouse.move(700, 700)
  await page.mouse.up()
  await page.waitForTimeout(300)

  // Lines paint among shapes by zIndex (see native-line-zorder.spec.js);
  // a fresh line takes the top zIndex, so it draws over what it crosses.
  const stacking = await page.evaluate(() => {
    const { shapes, currentPageId } = window.__canvasStore()
    const onPage = Object.values(shapes).filter(s => s.pageId === currentPageId)
    const line = onPage.find(s => s.type === 'line')
    const slot = line && document.querySelector(`.nce-shape-layer > .nce-line-slot[data-line-id="${line.id}"]`)
    if (!slot) return null
    return {
      slotZ: Number(getComputedStyle(slot).zIndex),
      lineZ: line.zIndex,
      maxZ: Math.max(...onPage.map(s => s.zIndex ?? 0)),
    }
  })
  expect(stacking).not.toBeNull()
  expect(stacking.slotZ).toBe(stacking.lineZ)
  expect(stacking.lineZ).toBe(stacking.maxZ)
})

test('line tool stores stroke-only style defaults', async () => {
  await resetCanvas()
  await activateLineTool()

  await page.evaluate(() => {
    window.__canvasStore().setToolStyle('line', { strokeWidth: 6, color: '#FF0000', dash: 'dashed' })
  })
  const style = await page.evaluate(() => window.__canvasStore().getToolStyle('line'))
  expect(style?.strokeWidth).toBe(6)
  expect(style?.color).toBe('#FF0000')
  expect(style?.dash).toBe('dashed')
  expect(style?.fill).toBeUndefined()
})
