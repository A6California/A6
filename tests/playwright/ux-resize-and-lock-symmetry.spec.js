import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

async function openReadyBench(page) {
  await page.goto('/canvas-bench?test=1', { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
}

async function handleCenter(page, anchor) {
  const handle = page.locator(`.nce-selection-layer [data-resize-anchor="${anchor}"]`).first()
  await expect(handle).toBeVisible()
  const box = await handle.boundingBox()
  if (!box) throw new Error(`Missing resize handle ${anchor}`)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function viewportOrigin(page) {
  const box = await page.locator('.nce-root').boundingBox()
  if (!box) throw new Error('Missing .nce-root')
  return { left: box.x, top: box.y }
}

function trackNanPathErrors(page) {
  const errors = []
  page.on('console', (msg) => {
    const text = msg.text()
    if (text.includes('Expected number') && text.includes('NaN')) errors.push(text)
  })
  page.on('pageerror', (err) => {
    if (String(err).includes('NaN')) errors.push(String(err))
  })
  return errors
}

test.describe('UX resize, scaling, modifier symmetry, and locked-shape guards', () => {
  test('UX-01: w/n clamp, Shift+edge aspect lock, and Alt+Shift+corner past center', async ({ page }) => {
    await openReadyBench(page)
    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.addShape({ id: 'b1', type: 'primitive', x: 200, y: 200, w: 200, h: 100, props: { geo: 'rectangle', fill: '#FAE4E0' } })
      store.setSelection(['b1'])
    })

    // w handle dragged far right clamps at w=20 and keeps x+w=400
    const wPos = await handleCenter(page, 'w')
    await page.mouse.move(wPos.x, wPos.y)
    await page.mouse.down()
    await page.mouse.move(wPos.x + 350, wPos.y, { steps: 5 })
    await page.mouse.up()
    await expect.poll(() => page.evaluate(() => {
      const s = window.__canvasStore().shapes.b1
      return { w: Math.round(s.w), right: Math.round(s.x + s.w) }
    })).toEqual({ w: 20, right: 400 })

    // Reset and drag e handle inward with Shift -> aspect 4:1 preserved at MIN_DIM
    await page.evaluate(() => window.__canvasStore().updateShape('b1', { x: 200, y: 200, w: 400, h: 100 }))
    const ePos = await handleCenter(page, 'e')
    await page.keyboard.down('Shift')
    await page.mouse.move(ePos.x, ePos.y)
    await page.mouse.down()
    await page.mouse.move(ePos.x - 500, ePos.y, { steps: 5 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await expect.poll(() => page.evaluate(() => {
      const s = window.__canvasStore().shapes.b1
      return { w: Math.round(s.w), h: Math.round(s.h) }
    })).toEqual({ w: 80, h: 20 })

    // Reset and drag se inward past center with Alt+Shift -> clamps at 20x20 (no ballooning)
    await page.evaluate(() => window.__canvasStore().updateShape('b1', { x: 200, y: 200, w: 200, h: 200 }))
    const sePos = await handleCenter(page, 'se')
    await page.keyboard.down('Alt')
    await page.keyboard.down('Shift')
    await page.mouse.move(sePos.x, sePos.y)
    await page.mouse.down()
    await page.mouse.move(sePos.x - 320, sePos.y - 320, { steps: 5 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await page.keyboard.up('Alt')
    await expect.poll(() => page.evaluate(() => {
      const s = window.__canvasStore().shapes.b1
      return { w: Math.round(s.w), h: Math.round(s.h), cx: Math.round(s.x + s.w / 2), cy: Math.round(s.y + s.h / 2) }
    })).toEqual({ w: 20, h: 20, cx: 300, cy: 300 })
  })

  test('UX-02: draw stroke resize scales points with undo and zero NaN path errors', async ({ page }) => {
    const nanErrors = trackNanPathErrors(page)
    await openReadyBench(page)
    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.addShape({
        id: 'd1',
        type: 'draw',
        x: 150,
        y: 150,
        w: 100,
        h: 60,
        props: { tool: 'draw', points: [{ x: 0, y: 0 }, { x: 50, y: 60 }, { x: 100, y: 10 }], color: '#2A2928', size: 4 },
      })
      store.addShape({
        id: 'd-degen',
        type: 'draw',
        x: 50,
        y: 50,
        w: 1,
        h: 1,
        props: { tool: 'draw', points: [{ x: NaN, y: 0 }], color: '#2A2928', size: NaN },
      })
      store.setSelection(['d1'])
    })

    const se = await handleCenter(page, 'se')
    await page.mouse.move(se.x, se.y)
    await page.mouse.down()
    await page.mouse.move(se.x + 100, se.y + 60, { steps: 5 })
    await page.mouse.up()

    await expect.poll(() => page.evaluate(() => {
      const s = window.__canvasStore().shapes.d1
      return { w: Math.round(s.w), h: Math.round(s.h), lastX: Math.round(s.props.points[2].x), midY: Math.round(s.props.points[1].y) }
    })).toEqual({ w: 200, h: 120, lastX: 200, midY: 120 })

    // Undo restores points cleanly
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(() => page.evaluate(() => {
      const s = window.__canvasStore().shapes.d1
      return { w: Math.round(s.w), lastX: Math.round(s.props.points[2].x) }
    })).toEqual({ w: 100, lastX: 100 })

    // Multi-select resize scales draw + line + unbound arrow together
    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.addShape({ id: 'ln1', type: 'line', x: 150, y: 230, w: 100, h: 20, props: { points: [{ x: 0, y: 0 }, { x: 100, y: 20 }] } })
      store.addShape({ id: 'ar1', type: 'arrow', x: 150, y: 260, w: 100, h: 40, props: { startX: 0, startY: 0, endX: 100, endY: 40 } })
      store.setSelection(['d1', 'ln1', 'ar1'])
    })
    const mse = await handleCenter(page, 'se')
    await page.mouse.move(mse.x, mse.y)
    await page.mouse.down()
    await page.mouse.move(mse.x + 100, mse.y + 150, { steps: 5 })
    await page.mouse.up()
    await expect.poll(() => page.evaluate(() => {
      const s = window.__canvasStore().shapes
      return {
        drawLastX: Math.round(s.d1.props.points[2].x),
        lineLastX: Math.round(s.ln1.props.points[1].x),
        arrowEndX: Math.round(s.ar1.props.endX),
      }
    })).toEqual({ drawLastX: 200, lineLastX: 200, arrowEndX: 200 })

    expect(nanErrors).toEqual([])
  })

  test('UX-03: 90-degree rotated shape resize keeps opposite world corner pinned', async ({ page }) => {
    await openReadyBench(page)
    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.addShape({ id: 'rot1', type: 'primitive', x: 250, y: 200, w: 200, h: 100, rotation: 90, props: { geo: 'rectangle', fill: '#E9CEE5' } })
      store.setSelection(['rot1'])
    })

    const worldCorner = (s, corner) => {
      const cx = s.x + s.w / 2
      const cy = s.y + s.h / 2
      const lx = (corner.includes('e') ? 1 : -1) * (s.w / 2)
      const ly = (corner.includes('s') ? 1 : -1) * (s.h / 2)
      const r = (s.rotation * Math.PI) / 180
      return { x: cx + lx * Math.cos(r) - ly * Math.sin(r), y: cy + lx * Math.sin(r) + ly * Math.cos(r) }
    }
    const orig = await page.evaluate(() => window.__canvasStore().shapes.rot1)
    const origNw = worldCorner(orig, 'nw')
    const se = await handleCenter(page, 'se')
    await page.mouse.move(se.x, se.y)
    await page.mouse.down()
    await page.mouse.move(se.x - 40, se.y + 80, { steps: 5 })
    await page.mouse.up()

    const after = await page.evaluate(() => window.__canvasStore().shapes.rot1)
    const afterNw = worldCorner(after, 'nw')
    expect(Math.abs(afterNw.x - origNw.x)).toBeLessThan(2)
    expect(Math.abs(afterNw.y - origNw.y)).toBeLessThan(2)
    expect(after.w).toBeGreaterThan(orig.w + 50)
    expect(after.h).toBeGreaterThan(orig.h + 20)
  })

  test('UX-04: locked shapes hide handles and ignore drag, edit, and object eraser', async ({ page }) => {
    await openReadyBench(page)
    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.addShape({ id: 'lk1', type: 'note', x: 200, y: 180, w: 180, h: 120, locked: true, props: { content: 'Locked' } })
      store.addShape({ id: 'un1', type: 'note', x: 420, y: 180, w: 140, h: 120, locked: false, props: { content: 'Free' } })
      store.addShape({ id: 'lk-arr', type: 'arrow', x: 200, y: 360, w: 140, h: 20, locked: true, props: { startX: 0, startY: 0, endX: 140, endY: 20 } })
      store.setSelection(['lk1'])
    })

    await expect(page.locator('.nce-selection-layer [data-resize-anchor]')).toHaveCount(0)

    const origin = await viewportOrigin(page)
    // Drag locked note -> unchanged
    await page.mouse.move(origin.left + 290, origin.top + 240)
    await page.mouse.down()
    await page.mouse.move(origin.left + 390, origin.top + 320, { steps: 4 })
    await page.mouse.up()
    expect(await page.evaluate(() => window.__canvasStore().shapes.lk1)).toMatchObject({ x: 200, y: 180 })

    // Double-click locked note -> no edit mode
    await page.mouse.dblclick(origin.left + 290, origin.top + 240)
    expect(await page.evaluate(() => window.__canvasStore().editingId)).toBeNull()

    // Select locked arrow -> zero endpoint/bend handles
    await page.evaluate(() => window.__canvasStore().setSelection(['lk-arr']))
    await expect(page.locator('.nce-arrow-handles')).toHaveCount(0)

    // Mixed drag moves only unlocked shape
    await page.evaluate(() => window.__canvasStore().setSelection(['lk1', 'un1']))
    await page.mouse.move(origin.left + 490, origin.top + 240)
    await page.mouse.down()
    await page.mouse.move(origin.left + 550, origin.top + 280, { steps: 4 })
    await page.mouse.up()
    const mixed = await page.evaluate(() => {
      const s = window.__canvasStore().shapes
      return { lkX: s.lk1.x, lkY: s.lk1.y, unX: s.un1.x, unY: s.un1.y }
    })
    expect(mixed.lkX).toBe(200)
    expect(mixed.lkY).toBe(180)
    expect(mixed.unX).toBeGreaterThan(450)
    expect(mixed.unY).toBeGreaterThan(200)

    // Object-mode eraser ignores locked shape
    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.setCurrentTool('eraser')
      store.setToolStyle('eraser', { mode: 'object', size: 24 })
    })
    await page.mouse.move(origin.left + 290, origin.top + 240)
    await page.mouse.down()
    await page.mouse.move(origin.left + 310, origin.top + 250, { steps: 3 })
    await page.mouse.up()
    expect(await page.evaluate(() => Boolean(window.__canvasStore().shapes.lk1))).toBe(true)
  })

  test('UX-05: group resize supports live mid-drag modifier toggles and snap guides', async ({ page }) => {
    await openReadyBench(page)
    const gid = await page.evaluate(() => {
      const store = window.__canvasStore()
      store.addShape({ id: 'ga', type: 'note', x: 100, y: 150, w: 100, h: 100 })
      store.addShape({ id: 'gb', type: 'note', x: 200, y: 150, w: 100, h: 100 })
      store.addShape({ id: 'ref', type: 'note', x: 400, y: 150, w: 100, h: 100 })
      const id = store.groupShapes(['ga', 'gb'])
      store.setSelection([id])
      return id
    })

    const se = await handleCenter(page, 'se')
    await page.mouse.move(se.x, se.y)
    await page.mouse.down()
    await page.mouse.move(se.x + 96, se.y + 10, { steps: 5 })

    // Gutter snap guide attaches at x=400 and right edge snaps to 380 (20px gutter)
    await expect(page.locator('[data-snap-guide="v"]')).toHaveCount(1)
    await expect.poll(() => page.evaluate((id) => {
      const s = window.__canvasStore().shapes[id]
      return Math.round(s.x + s.w)
    }, gid)).toBe(380)

    // Hold Control without moving -> snap guide disappears
    await page.keyboard.down('Control')
    await expect(page.locator('[data-snap-guide]')).toHaveCount(0)

    // Hold Shift without moving -> switches to free resize
    await page.keyboard.down('Shift')
    await expect.poll(() => page.evaluate((id) => {
      const s = window.__canvasStore().shapes[id]
      return Math.round(s.h)
    }, gid)).toBe(110)

    // Hold Alt without moving -> resizes from center (200, 200)
    await page.keyboard.down('Alt')
    await expect.poll(() => page.evaluate((id) => {
      const s = window.__canvasStore().shapes[id]
      return { cx: Math.round(s.x + s.w / 2), cy: Math.round(s.y + s.h / 2) }
    }, gid)).toEqual({ cx: 200, cy: 200 })

    await page.mouse.up()
    await page.keyboard.up('Alt')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Control')
  })

  test('UX-06: Option+drag duplicates arrow, unbound arrow end undo works, icon fills #2A2928', async ({ page }) => {
    await openReadyBench(page)
    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.addShape({
        id: 'arr-x',
        type: 'arrow',
        x: 160,
        y: 200,
        w: 140,
        h: 20,
        props: { startX: 0, startY: 0, endX: 140, endY: 20, routing: 'direct', strokeWidth: 3 },
      })
      store.setSelection(['arr-x'])
    })

    // Unbound arrow end drag down-right records undo
    const origin = await viewportOrigin(page)
    await page.mouse.move(origin.left + 300, origin.top + 220)
    await page.mouse.down()
    await page.mouse.move(origin.left + 380, origin.top + 310, { steps: 5 })
    await page.mouse.up()
    await expect.poll(() => page.evaluate(() => Math.round(window.__canvasStore().shapes['arr-x'].props.endY))).toBe(110)
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(() => page.evaluate(() => Math.round(window.__canvasStore().shapes['arr-x'].props.endY))).toBe(20)

    // Option+drag along the shaft (away from the midpoint bend handle) duplicates arrow
    await page.keyboard.down('Alt')
    await page.mouse.move(origin.left + 195, origin.top + 205)
    await page.mouse.down()
    await page.mouse.move(origin.left + 195, origin.top + 315, { steps: 5 })
    await page.mouse.up()
    await page.keyboard.up('Alt')
    await expect.poll(() => page.evaluate(() => Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'arrow').length)).toBe(2)

    // Place Lucide icon -> defaults to #2A2928
    await page.evaluate(() => window.__canvasStore().setCurrentTool('primitive-icon'))
    await page.mouse.click(origin.left + 520, origin.top + 220)
    const iconFill = await page.evaluate(() => {
      const icon = Object.values(window.__canvasStore().shapes).find((s) => s.type === 'primitive' && s.props?.geo === 'icon')
      return icon?.props?.fill
    })
    expect(iconFill).toBe('#2A2928')
  })

  test('captures 2x visual proof screenshot', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })
    const proofPage = await context.newPage()
    try {
      await openReadyBench(proofPage)
      await proofPage.evaluate(() => {
        const store = window.__canvasStore()
        store.addShape({
          id: 'proof-rot',
          type: 'primitive',
          x: 120,
          y: 160,
          w: 220,
          h: 110,
          rotation: 18,
          props: { geo: 'rectangle', borderRadius: 10, fill: '#E9CEE5', stroke: '#2A2928', strokeWidth: 1.5, label: 'Rotated & resized' },
        })
        store.addShape({
          id: 'proof-draw',
          type: 'draw',
          x: 420,
          y: 150,
          w: 110,
          h: 65,
          props: {
            tool: 'draw',
            color: '#2A2928',
            size: 4,
            points: [
              { x: 0, y: 50 },
              { x: 25, y: 12 },
              { x: 55, y: 48 },
              { x: 85, y: 8 },
              { x: 110, y: 38 },
            ],
          },
        })
        store.addShape({
          id: 'proof-locked',
          type: 'note',
          x: 740,
          y: 150,
          w: 200,
          h: 140,
          locked: true,
          props: { variant: 'sticky', color: '#F5CA49', content: 'Locked (no handles)', fontSize: 18 },
        })
        store.setSelection(['proof-draw'])
      })

      // Resize the draw stroke via the real se handle so points scale proportionally
      const se = await handleCenter(proofPage, 'se')
      await proofPage.mouse.move(se.x, se.y)
      await proofPage.mouse.down()
      await proofPage.mouse.move(se.x + 110, se.y + 65, { steps: 6 })
      await proofPage.mouse.up()

      // Place a Lucide icon using the real tool click path so fill comes from #2A2928 default
      const origin = await viewportOrigin(proofPage)
      await proofPage.evaluate(() => window.__canvasStore().setCurrentTool('primitive-icon'))
      await proofPage.mouse.click(origin.left + 1060, origin.top + 220)

      // Select the locked sticky note so the screenshot proves zero resize handles appear
      await proofPage.evaluate(() => window.__canvasStore().setSelection(['proof-locked']))
      await expect(proofPage.locator('.nce-selection-layer [data-resize-anchor]')).toHaveCount(0)
      await expect(proofPage.locator('.nce-primitive--icon')).toBeVisible()

      await proofPage.screenshot({ path: proofPath('ux-resize-and-lock-after.png') })
    } finally {
      await context.close()
    }
  })
})
