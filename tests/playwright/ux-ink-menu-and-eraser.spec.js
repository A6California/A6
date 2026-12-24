/**
 * Wave 6 Cluster 15 — InkQuickMenu palette/Escape (UX-11),
 * eraser cursor scale & diameter/segment hit (UX-09),
 * LineShape hit guard outside select (UX-07, line side),
 * and PointerToolMenu focus entry & restore (UX-97, menu side).
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })

async function openReadyBench(page) {
  await page.goto(BENCH_PATH)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20000 })
  await page.evaluate(() => {
    const st = window.__canvasStore()
    st.reset()
    st.setSelection([])
    st.setCamera({ x: 0, y: 0, z: 1 })
    st.setCurrentTool('select')
  })
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(0)
}

async function pageToScreen(page, px, py) {
  return page.evaluate(({ x, y }) => {
    const rect = document.querySelector('.nce-root').getBoundingClientRect()
    const { camera } = window.__canvasStore()
    return {
      x: rect.left + (x + camera.x) * camera.z,
      y: rect.top + (y + camera.y) * camera.z,
    }
  }, { x: px, y: py })
}

test('UX-11: InkQuickMenu highlights active black swatch, updates palette live, and Escape keeps selection', async ({ page }) => {
  await openReadyBench(page)

  await page.evaluate(() => {
    const st = window.__canvasStore()
    st.addShape({
      id: 'ux11-note',
      type: 'note',
      x: 420,
      y: 260,
      w: 220,
      h: 140,
      props: { content: 'Selection stays after Escape', color: '#FFFFFF' },
    })
    st.setSelection(['ux11-note'])
  })
  await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['ux11-note'])

  await page.getByTestId('native-toolbar-ink-chevron').click()
  const menu = page.getByTestId('native-toolbar-ink-menu')
  await expect(menu).toBeVisible()

  const blackSwatch = menu.locator('button[aria-label="Color #1F1F1F"]')
  await expect(blackSwatch).toHaveAttribute('aria-pressed', 'true')
  await expect(blackSwatch).toHaveClass(/nce-ink-quick-menu__swatch--active/)

  // Live palette update while menu stays open.
  await page.evaluate(async () => {
    const { updateStoredNativeColorPaletteSlot } = await import('/src/canvas-engine/utils/nativeColorPalette.js')
    updateStoredNativeColorPaletteSlot(2, '#C8553D')
  })

  const liveSwatch = menu.locator('button[aria-label="Color #C8553D"]')
  await expect(liveSwatch).toBeVisible()
  await expect(blackSwatch).toHaveAttribute('aria-pressed', 'true')

  const menuBox = await menu.boundingBox()
  const inkBtnBox = await page.getByTestId('native-toolbar-ink').boundingBox()
  const pad = 24
  const x = Math.max(0, Math.floor(Math.min(menuBox.x, inkBtnBox.x) - pad))
  const y = Math.max(0, Math.floor(Math.min(menuBox.y, inkBtnBox.y) - pad))
  const right = Math.min(1280, Math.ceil(Math.max(menuBox.x + menuBox.width, inkBtnBox.x + inkBtnBox.width) + pad))
  const bottom = Math.min(800, Math.ceil(Math.max(menuBox.y + menuBox.height, inkBtnBox.y + inkBtnBox.height) + pad))

  await page.screenshot({
    path: proofPath('ux-ink-menu-and-eraser-after.png'),
    clip: { x, y, width: right - x, height: bottom - y },
  })

  await page.evaluate(async () => {
    const { DEFAULT_NATIVE_COLOR_PALETTE, writeStoredNativeColorPalette } = await import('/src/canvas-engine/utils/nativeColorPalette.js')
    writeStoredNativeColorPalette(DEFAULT_NATIVE_COLOR_PALETTE)
  })

  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  expect(await page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['ux11-note'])
})

test('UX-09: eraser uses diameter (size/2 radius), interpolates fast swipes, and scales cursor', async ({ page }) => {
  await openReadyBench(page)

  // Draw a horizontal stroke with Pen.
  await page.getByTestId('native-toolbar-ink-chevron').click()
  await page.getByTestId('native-toolbar-ink-menu-draw').click()
  await page.keyboard.press('Escape')

  const start = await pageToScreen(page, 400, 320)
  const end = await pageToScreen(page, 600, 320)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 40 })
  await page.mouse.up()

  await expect.poll(() =>
    page.evaluate(() => Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'draw').length),
  ).toBe(1)

  const before = await page.evaluate(() => {
    const d = Object.values(window.__canvasStore().shapes).find((s) => s.type === 'draw')
    return { id: d.id, count: d.props.points.length }
  })
  expect(before.count).toBeGreaterThan(5)

  // Select Eraser (default size 16 => radius 8).
  await page.getByTestId('native-toolbar-ink-chevron').click()
  await page.getByTestId('native-toolbar-ink-menu-eraser').click()
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.__canvasStore().setToolStyle('eraser', { mode: 'pixel', size: 16 }))

  // Drag 11px below the stroke — outside radius 8 (would have erased when radius was 16).
  const missStart = await pageToScreen(page, 460, 331)
  const missEnd = await pageToScreen(page, 540, 331)
  await page.mouse.move(missStart.x, missStart.y)
  await page.mouse.down()
  await page.mouse.move(missEnd.x, missEnd.y, { steps: 10 })
  await page.mouse.up()

  const afterMiss = await page.evaluate(() => {
    const draws = Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'draw')
    return { len: draws.length, id: draws[0]?.id, count: draws[0]?.props?.points?.length ?? 0 }
  })
  expect(afterMiss.len).toBe(1)
  expect(afterMiss.id).toBe(before.id)
  expect(afterMiss.count).toBe(before.count)

  // Drag directly across the stroke midpoint — splits/erases.
  const hitStart = await pageToScreen(page, 500, 300)
  const hitEnd = await pageToScreen(page, 500, 340)
  await page.mouse.move(hitStart.x, hitStart.y)
  await page.mouse.down()
  await page.mouse.move(hitEnd.x, hitEnd.y, { steps: 10 })
  await page.mouse.up()

  await expect.poll(() =>
    page.evaluate((origId) => {
      const draws = Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'draw')
      return draws.length >= 2 || draws.every((d) => d.id !== origId)
    }, before.id),
  ).toBe(true)

  // Verify cursor scaling and fast-swipe segment interpolation exports in browser runtime.
  const mathCheck = await page.evaluate(async () => {
    const { resolveCanvasCursor } = await import('/src/canvas-engine/rendering/canvasCursor.js')
    const { pixelEraseDrawShape } = await import('/src/canvas-engine/utils/strokeEraser.js')
    const c16z1 = resolveCanvasCursor({ currentTool: 'eraser', eraserSize: 16, zoom: 1 })
    const c16z2 = resolveCanvasCursor({ currentTool: 'eraser', eraserSize: 16, zoom: 2 })
    const c32z1 = resolveCanvasCursor({ currentTool: 'eraser', eraserSize: 32, zoom: 1 })
    const vertical = {
      id: 'v',
      type: 'draw',
      x: 50,
      y: 0,
      w: 1,
      h: 100,
      pageId: 'p1',
      zIndex: 1,
      props: {
        points: Array.from({ length: 11 }, (_, i) => ({ x: 0, y: i * 10 })),
        tool: 'draw',
        color: '#1a1a1a',
      },
    }
    const swipe = pixelEraseDrawShape(vertical, 100, 50, 16, { x: 0, y: 50 })
    return {
      zoomMatchesSize: c16z2 === c32z1 && c16z1 !== c16z2,
      swipeSplitCount: swipe.replace?.length ?? 0,
    }
  })
  expect(mathCheck.zoomMatchesSize).toBe(true)
  expect(mathCheck.swipeSplitCount).toBe(2)
})

test('UX-07 (line side): LineShape yields hit interception to draw, hand, and placement tools', async ({ page }) => {
  await openReadyBench(page)

  await page.evaluate(() => {
    window.__canvasStore().addShape({
      id: 'ux07-line',
      type: 'line',
      x: 240,
      y: 380,
      w: 580,
      h: 20,
      zIndex: 5,
      props: {
        points: [{ x: 0, y: 10 }, { x: 580, y: 10 }],
        spline: 'line',
        color: '#2A2928',
        strokeWidth: 4,
        dash: 'solid',
      },
    })
  })
  await expect.poll(() => page.locator('.nce-line-slot[data-line-id="ux07-line"]').count()).toBe(1)

  const readHitStyle = () => page.evaluate(() => {
    const p = document.querySelector('.nce-line-slot[data-line-id="ux07-line"] path[stroke="transparent"]')
    const cs = p ? getComputedStyle(p) : null
    return cs ? { cursor: cs.cursor, pointerEvents: cs.pointerEvents } : null
  })

  // Select mode: interactive move cursor + stroke pointer events.
  expect(await readHitStyle()).toEqual({ cursor: 'move', pointerEvents: 'stroke' })

  const onLine = await pageToScreen(page, 500, 390)
  const linePos = () => page.evaluate(() => {
    const l = window.__canvasStore().shapes['ux07-line']
    return { x: l.x, y: l.y }
  })
  const startLinePos = await linePos()

  // Draw mode: hit path disabled; drag across line creates draw stroke and leaves line unmoved.
  await page.evaluate(() => window.__canvasStore().setCurrentTool('draw'))
  await expect.poll(readHitStyle).toMatchObject({ pointerEvents: 'none' })
  expect((await readHitStyle()).cursor).not.toBe('move')
  await page.mouse.move(onLine.x, onLine.y)
  await page.mouse.down()
  await page.mouse.move(onLine.x + 80, onLine.y + 40, { steps: 6 })
  await page.mouse.up()
  await expect.poll(() =>
    page.evaluate(() => Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'draw').length),
  ).toBe(1)
  expect(await linePos()).toEqual(startLinePos)

  // Hand mode: drag starting on line pans camera and leaves line unmoved.
  await page.evaluate(() => window.__canvasStore().setCurrentTool('hand'))
  await expect.poll(readHitStyle).toMatchObject({ pointerEvents: 'none' })
  const camBefore = await page.evaluate(() => ({ ...window.__canvasStore().camera }))
  await page.mouse.move(onLine.x, onLine.y)
  await page.mouse.down()
  await page.mouse.move(onLine.x + 60, onLine.y + 30, { steps: 6 })
  await page.mouse.up()
  await expect.poll(() => page.evaluate(() => window.__canvasStore().camera.x)).not.toBe(camBefore.x)
  expect(await linePos()).toEqual(startLinePos)

  // Note placement mode: drag starting on line places note and leaves line unmoved.
  await page.evaluate(() => {
    window.__canvasStore().setCamera({ x: 0, y: 0, z: 1 })
    window.__canvasStore().setCurrentTool('note')
  })
  await expect.poll(readHitStyle).toMatchObject({ pointerEvents: 'none' })
  const onLineReset = await pageToScreen(page, 500, 390)
  await page.mouse.move(onLineReset.x, onLineReset.y)
  await page.mouse.down()
  await page.mouse.move(onLineReset.x + 120, onLineReset.y + 80, { steps: 6 })
  await page.mouse.up()
  await expect.poll(() =>
    page.evaluate(() => Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'note').length),
  ).toBe(1)
  expect(await linePos()).toEqual(startLinePos)

  // Back to select mode: dragging the line moves it.
  await page.evaluate(() => {
    const st = window.__canvasStore()
    Object.values(st.shapes).filter((s) => s.type !== 'line').forEach((s) => st.deleteShape(s.id))
    st.setSelection([])
    st.setCurrentTool('select')
  })
  await expect.poll(readHitStyle).toEqual({ cursor: 'move', pointerEvents: 'stroke' })
  await page.mouse.move(onLineReset.x, onLineReset.y)
  await page.mouse.down()
  await page.mouse.move(onLineReset.x + 40, onLineReset.y + 25, { steps: 6 })
  await page.mouse.up()
  await expect.poll(linePos).not.toEqual(startLinePos)
})

test('UX-97 (menu side): PointerToolMenu enters focus on open and restores focus on Enter and Escape', async ({ page }) => {
  await openReadyBench(page)

  // Open marks menu from select tool group (activeId is null in marks menu).
  await page.getByTestId('native-toolbar-marks-chevron').click()
  const marksMenu = page.getByTestId('native-toolbar-marks-menu')
  await expect(marksMenu).toBeVisible()
  await expect(page.getByTestId('native-toolbar-marks-menu-note')).toBeFocused()

  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('native-toolbar-marks-menu-sticky')).toBeFocused()

  await page.keyboard.press('Enter')
  await expect(marksMenu).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.__canvasStore().currentTool)).toBe('sticky')
  expect(await page.evaluate(() => !!document.activeElement?.closest('.nce-toolbar'))).toBe(true)
  expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true)

  // Open pointer menu from sticky tool group (activeId is null in pointer menu).
  await page.getByTestId('native-toolbar-pointer-chevron').click()
  const pointerMenu = page.getByTestId('native-toolbar-pointer-menu')
  await expect(pointerMenu).toBeVisible()
  await expect(page.getByTestId('native-toolbar-pointer-menu-select')).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(pointerMenu).toHaveCount(0)
  expect(await page.evaluate(() => !!document.activeElement?.closest('.nce-toolbar'))).toBe(true)
  expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true)
})
