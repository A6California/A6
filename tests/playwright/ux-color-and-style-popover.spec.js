/**
 * End-to-end verification for UX-23..UX-27:
 * - UX-23: ColorPickerPanel parses rgba/rgb (black text shows #000000, not #7BB3D6)
 *          and ColorPickerButton re-clamps on Grid↔Custom toggle and closes on scroll out of view.
 * - UX-24: StylePopoverA & floating toolbars push undoable history entries; 15 rapid
 *          OKLCH slider ticks on a mindnode coalesce into 1 undo step.
 * - UX-25: StylePopoverA tool-style mode reflects real defaults and Fill toggle updates toolStyles.primitive.
 * - UX-26: Document has Type controls, Card/Sticky defaults match rendered styles, mixed
 *          draw+arrow stroke updates both, and mixed note+primitive scopes text props to note only.
 * - UX-27: ShapeWrapper/LineSlot/ArrowShape apply props.opacity, and icon primitive toolbar hides
 *          Shape type switcher and Label Size picker.
 */
import { test, expect } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

async function bootBench(page) {
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto(benchUrl('test=1'))
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.evaluate(() => window.__resetCanvas?.())
}

test('UX-23: black rgba text shows #000000 and ColorPickerButton repositions & closes on scroll', async ({ page }) => {
  await bootBench(page)

  const textId = await page.evaluate(() => {
    const store = window.__canvasStore()
    const id = store.addShape({
      type: 'text',
      pageId: store.currentPageId,
      x: 200,
      y: 200,
      w: 240,
      h: 48,
      props: { content: 'Black ink', color: 'rgba(0, 0, 0, 0.85)' },
    })
    store.setSelection([id])
    return id
  })

  await page.getByTestId('native-toolbar-style').click()
  const popover = page.locator('.nce-spa')
  await expect(popover).toBeVisible()
  await expect(popover.locator('.a6-cp__hex-input')).toHaveValue('#000000')
  await expect(popover.locator('.a6-cp__preview')).toHaveCSS('background-color', 'rgb(0, 0, 0)')

  // Confirm text shape still holds its color
  const stored = await page.evaluate((id) => window.__canvasStore().shapes[id].props.color, textId)
  expect(stored).toBe('rgba(0, 0, 0, 0.85)')

  // Settings -> Canvas ColorPickerButton: Grid <-> Custom stays in viewport and doesn't overlap trigger
  await page.goto('/settings/canvas')
  await expect(page.getByTestId('settings-canvas')).toBeVisible()
  const triggerBtn = page.getByTestId('canvas-default-pen-color').getByRole('button')
  await triggerBtn.scrollIntoViewIfNeeded()
  await triggerBtn.click()

  const cpPopover = page.locator('.a6-cp-popover')
  await expect(cpPopover).toBeVisible()

  const checkPlacement = async () => {
    const tBox = await triggerBtn.boundingBox()
    const pBox = await cpPopover.boundingBox()
    expect(tBox && pBox).toBeTruthy()
    expect(pBox.y).toBeGreaterThanOrEqual(8)
    expect(pBox.y + pBox.height).toBeLessThanOrEqual(860 - 8)
    const overlapsY = pBox.y < tBox.y + tBox.height && pBox.y + pBox.height > tBox.y
    expect(overlapsY).toBe(false)
  }

  await checkPlacement()

  // Typing a draft hex and pressing Escape cancels without committing on blur or closing the popover
  const cpHexInput = cpPopover.locator('.a6-cp__hex-input')
  const origHex = await cpHexInput.inputValue()
  await cpHexInput.fill('#FF0000')
  await cpHexInput.press('Escape')
  await expect(cpPopover).toBeVisible()
  await expect(cpHexInput).toHaveValue(origHex)
  await expect(triggerBtn).toHaveAttribute('data-color', origHex)

  await cpPopover.getByRole('button', { name: 'Fine-tune with OKLCH sliders' }).click()
  await checkPlacement()
  await cpPopover.getByRole('button', { name: 'Switch to Paper grid' }).click()
  await checkPlacement()

  // Scroll the trigger out of view inside .settings-pane -> popover closes
  await page.getByTestId('settings-pane').evaluate((pane) => pane.scrollTo({ top: 0 }))
  await expect(cpPopover).toBeHidden()
})

test('UX-25: StylePopoverA tool-style mode reflects real defaults and Fill toggle updates toolStyles.primitive', async ({ page }) => {
  await bootBench(page)

  // Text tool defaults: Serif, 32, left, #000000
  await page.evaluate(() => window.__canvasStore().setCurrentTool('text'))
  await page.getByTestId('native-toolbar-style').click()
  const popover = page.locator('.nce-spa')
  await expect(popover).toBeVisible()
  await expect(popover.locator('.nce-spa__font-chip')).toHaveText('Serif')
  await expect(popover.getByLabel('Font size')).toHaveText('32')
  await expect(popover.locator('.nce-spa__align-btn[title="left"]')).toHaveClass(/nce-spa__align-btn--active/)
  await expect(popover.locator('.a6-cp__hex-input')).toHaveValue('#000000')

  // Note (card) tool defaults: Serif, 18, Shadow Off
  await page.evaluate(() => window.__canvasStore().setCurrentTool('note'))
  await expect(popover.locator('.nce-spa__font-chip')).toHaveText('Serif')
  await expect(popover.getByLabel('Font size')).toHaveText('18')
  await expect(popover.getByRole('button', { name: 'Off', exact: true })).toHaveClass(/nce-spa__shadow-btn--active/)

  // Sticky tool defaults: Serif, 24, center, Shadow On
  await page.evaluate(() => window.__canvasStore().setCurrentTool('sticky'))
  await expect(popover.locator('.nce-spa__font-chip')).toHaveText('Serif')
  await expect(popover.getByLabel('Font size')).toHaveText('24')
  await expect(popover.locator('.nce-spa__align-btn[title="center"]')).toHaveClass(/nce-spa__align-btn--active/)
  await expect(popover.getByRole('button', { name: 'On', exact: true })).toHaveClass(/nce-spa__shadow-btn--active/)

  // Primitive tool Fill toggle updates toolStyles.primitive
  await page.evaluate(() => window.__canvasStore().setCurrentTool('primitive-rect'))
  const solidBtn = popover.locator('.nce-spa__fill-btn[title="Solid"]')
  const outlineBtn = popover.locator('.nce-spa__fill-btn[title="Outline"]')
  await expect(solidBtn).toHaveClass(/nce-spa__fill-btn--active/)

  await outlineBtn.click()
  await expect.poll(() => page.evaluate(() => window.__canvasStore().getToolStyle('primitive').fill)).toBe('none')
  await expect(outlineBtn).toHaveClass(/nce-spa__fill-btn--active/)

  await solidBtn.click()
  await expect.poll(() => page.evaluate(() => window.__canvasStore().getToolStyle('primitive').fill)).not.toBe('none')
  await expect(solidBtn).toHaveClass(/nce-spa__fill-btn--active/)
})

test('UX-24: StylePopoverA, PrimitiveStyleToolbar undo cleanly and 15 mindnode slider ticks coalesce to 1 step', async ({ page }) => {
  await bootBench(page)

  // Note color change via StylePopoverA is undoable
  const noteId = await page.evaluate(() => {
    const store = window.__canvasStore()
    const id = store.addShape({
      type: 'note',
      pageId: store.currentPageId,
      x: 160,
      y: 160,
      w: 220,
      h: 160,
      props: { content: 'Undo color', variant: 'sticky', color: '#F5CA49' },
    })
    store.setSelection([id])
    return id
  })

  await page.getByTestId('native-toolbar-style').click()
  const popover = page.locator('.nce-spa')
  await popover.locator('[data-color="#A8D5BA"]').click()
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.color, noteId)).toBe('#A8D5BA')
  await page.keyboard.press('Escape')
  await page.locator('.nce-root').focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.color, noteId)).toBe('#F5CA49')

  // PrimitiveStyleToolbar geo + fill changes undo cleanly
  const primId = await page.evaluate(() => {
    const store = window.__canvasStore()
    const id = store.addShape({
      type: 'primitive',
      pageId: store.currentPageId,
      x: 460,
      y: 180,
      w: 180,
      h: 110,
      props: { geo: 'rectangle', fill: '#FAE4E0', stroke: 'none', strokeWidth: 1.5 },
    })
    store.setSelection([id])
    return id
  })
  const bar = page.locator('.nce-rich-text-toolbar--shape-style')
  await expect(bar).toBeVisible()
  await bar.locator('button[title="Shape type"]').click()
  await bar.getByRole('button', { name: 'Diamond' }).click()
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.geo, primId)).toBe('diamond')
  await bar.locator('button[title="Fill color"]').click()
  await bar.locator('[data-color="#7BB3D6"]').click()
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.fill, primId)).toBe('#7BB3D6')

  await page.locator('.nce-root').focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.fill, primId)).toBe('#FAE4E0')
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.geo, primId)).toBe('rectangle')

  // MindNode OKLCH slider scrub across 15 rapid ticks coalesces into ONE undo step
  const rootId = await page.evaluate(async () => {
    const mm = await import('/src/canvas-engine/mindmap/index.js')
    const { rootId } = mm.createMap({ label: 'Scrub me', x: 260, y: 420 })
    window.__canvasStore().setSelection([rootId])
    return rootId
  })

  await page.getByTestId('native-toolbar-style').click()
  await expect(popover).toBeVisible()
  await popover.getByRole('button', { name: 'Fine-tune with OKLCH sliders' }).click()
  const hueSlider = popover.getByLabel('Hue')
  await expect(hueSlider).toBeVisible()
  for (let i = 1; i <= 15; i += 1) {
    await hueSlider.fill(String((i * 20) % 359))
  }
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.fill, rootId)).toBeTruthy()

  await page.keyboard.press('Escape')
  await page.locator('.nce-root').focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.fill || '', rootId)).toBe('')
})

test('UX-26: document Type row, card/sticky defaults, mixed draw+arrow stroke, and note+primitive scoping', async ({ page }) => {
  await bootBench(page)

  const ids = await page.evaluate(() => {
    const store = window.__canvasStore()
    const pageId = store.currentPageId
    const doc = store.addShape({ type: 'document', pageId, x: 80, y: 80, w: 320, h: 240, props: { content: 'Doc' } })
    const card = store.addShape({ type: 'note', pageId, x: 460, y: 80, w: 220, h: 160, props: { content: 'Card', variant: 'card' } })
    const sticky = store.addShape({ type: 'note', pageId, x: 740, y: 80, w: 200, h: 200, props: { content: 'Sticky', variant: 'sticky' } })
    const draw = store.addShape({
      type: 'draw',
      pageId,
      x: 100,
      y: 400,
      w: 140,
      h: 40,
      props: { tool: 'draw', size: 4, color: '#1A1A1A', points: [{ x: 0, y: 20 }, { x: 140, y: 20 }] },
    })
    const arrow = store.addShape({
      type: 'arrow',
      pageId,
      x: 300,
      y: 400,
      w: 140,
      h: 40,
      props: { startX: 0, startY: 20, endX: 140, endY: 20, strokeWidth: 2, color: '#2A2928' },
    })
    const prim = store.addShape({
      type: 'primitive',
      pageId,
      x: 520,
      y: 380,
      w: 160,
      h: 100,
      props: { geo: 'rectangle', fill: '#FAE4E0', stroke: 'none', strokeWidth: 1.5 },
    })
    return { doc, card, sticky, draw, arrow, prim }
  })

  await page.getByTestId('native-toolbar-style').click()
  const popover = page.locator('.nce-spa')
  await expect(popover).toBeVisible()

  // Document shows Type row (Serif, 18, left)
  await page.evaluate((id) => window.__canvasStore().setSelection([id]), ids.doc)
  await expect(popover.locator('.nce-spa__font-chip')).toHaveText('Serif')
  await expect(popover.getByLabel('Font size')).toHaveText('18')
  await expect(popover.locator('.nce-spa__align-btn[title="left"]')).toHaveClass(/nce-spa__align-btn--active/)

  // Card defaults: Sans / 14 in both StylePopoverA and TextFormatToolbar
  await page.evaluate((id) => window.__canvasStore().setSelection([id]), ids.card)
  await expect(popover.locator('.nce-spa__font-chip')).toHaveText('Sans')
  await expect(popover.getByLabel('Font size')).toHaveText('14')
  const inlineBar = page.locator('.nce-rich-text-toolbar')
  await expect(inlineBar.locator('button[title="Font family"]')).toContainText('Sans')
  await expect(inlineBar.locator('button[title="Font size"]')).toContainText('14')

  // Sticky defaults: Serif / 36 in both StylePopoverA and TextFormatToolbar
  await page.evaluate((id) => window.__canvasStore().setSelection([id]), ids.sticky)
  await expect(popover.locator('.nce-spa__font-chip')).toHaveText('Serif')
  await expect(popover.getByLabel('Font size')).toHaveText('36')
  await expect(inlineBar.locator('button[title="Font family"]')).toContainText('Serif')
  await expect(inlineBar.locator('button[title="Font size"]')).toContainText('36')

  // Mixed draw + arrow: changing stroke width updates BOTH
  await page.evaluate(({ draw, arrow }) => window.__canvasStore().setSelection([draw, arrow]), ids)
  await popover.getByRole('button', { name: '8px', exact: true }).click()
  await expect.poll(() => page.evaluate(({ draw, arrow }) => {
    const shapes = window.__canvasStore().shapes
    return { size: shapes[draw].props.size, strokeWidth: shapes[arrow].props.strokeWidth }
  }, ids)).toEqual({ size: 8, strokeWidth: 8 })

  // Mixed note + primitive: changing font size updates ONLY note, not primitive or toolStyles.primitive
  await page.evaluate(({ card, prim }) => window.__canvasStore().setSelection([card, prim]), ids)
  const sizeVal = popover.getByLabel('Font size')
  await sizeVal.click()
  const sizeInput = popover.locator('input.nce-spa__editable--editing')
  await sizeInput.fill('24')
  await sizeInput.press('Enter')
  await expect.poll(() => page.evaluate(({ card, prim }) => {
    const st = window.__canvasStore()
    return {
      cardSize: st.shapes[card].props.fontSize,
      primSize: st.shapes[prim].props.fontSize,
      primToolSize: st.getToolStyle('primitive')?.fontSize,
    }
  }, ids)).toEqual({ cardSize: 24, primSize: undefined, primToolSize: undefined })
})

test.describe('UX-27 opacity and icon toolbar proof (2x)', () => {
  test.use({ deviceScaleFactor: 2 })

  test('applies opacity to sticky, arrow, and line and hides rectangle/label controls on icon toolbar', async ({ page }) => {
    await bootBench(page)

    const ids = await page.evaluate(() => {
      const store = window.__canvasStore()
      const pageId = store.currentPageId
      const sticky = store.addShape({
        type: 'note',
        pageId,
        x: 120,
        y: 160,
        w: 220,
        h: 200,
        props: { content: '25% Sticky', variant: 'sticky', color: '#F5CA49' },
      })
      const text = store.addShape({
        type: 'text',
        pageId,
        x: 120,
        y: 410,
        w: 260,
        h: 48,
        props: { content: 'Black rgba text', color: 'rgba(0, 0, 0, 0.85)', fontSize: 28 },
      })
      const arrow = store.addShape({
        type: 'arrow',
        pageId,
        x: 410,
        y: 220,
        w: 180,
        h: 20,
        props: { startX: 0, startY: 10, endX: 180, endY: 10, strokeWidth: 4, color: '#2A2928' },
      })
      const line = store.addShape({
        type: 'line',
        pageId,
        x: 410,
        y: 300,
        w: 180,
        h: 20,
        props: { points: [{ x: 0, y: 10 }, { x: 180, y: 10 }], strokeWidth: 4, color: '#2A2928' },
      })
      const icon = store.addShape({
        type: 'primitive',
        pageId,
        x: 460,
        y: 400,
        w: 72,
        h: 72,
        props: { geo: 'icon', icon: 'lightbulb', fill: '#1971C2', stroke: 'none' },
      })
      return { sticky, text, arrow, line, icon }
    })

    // Apply opacity 25% to sticky, arrow, and line via StylePopoverA
    await page.getByTestId('native-toolbar-style').click()
    const popover = page.locator('.nce-spa')
    await expect(popover).toBeVisible()
    await page.evaluate(({ sticky, arrow, line }) => window.__canvasStore().setSelection([sticky, arrow, line]), ids)

    const opacityVal = popover.getByLabel('Opacity')
    await opacityVal.click()
    const opacityInput = popover.locator('input.nce-spa__editable--editing')
    await opacityInput.fill('25')
    await opacityInput.press('Enter')

    await expect(page.locator(`.nce-shape[data-id="${ids.sticky}"]`)).toHaveCSS('opacity', '0.25')
    await expect(page.locator(`.nce-arrow[data-id="${ids.arrow}"]`)).toHaveCSS('opacity', '0.25')
    await expect(page.locator(`.nce-line-slot[data-line-id="${ids.line}"]`)).toHaveCSS('opacity', '0.25')

    // Select icon -> toolbar hides Shape type switcher and Label Size picker, keeps Fill color
    await page.evaluate((id) => window.__canvasStore().setSelection([id]), ids.icon)
    const bar = page.locator('.nce-rich-text-toolbar--shape-style')
    await expect(bar).toBeVisible()
    await expect(bar.locator('button[title="Shape type"]')).toHaveCount(0)
    await expect(bar.getByTestId('nce-primitive-label-size')).toHaveCount(0)
    await expect(bar.locator('button[title="Fill color"]')).toBeVisible()

    // Select black rgba text while keeping StylePopoverA open so the proof captures all fixes cleanly
    await page.evaluate((id) => window.__canvasStore().setSelection([id]), ids.text)
    await expect(popover.locator('.a6-cp__hex-input')).toHaveValue('#000000')
    await page.screenshot({ path: proofPath('ux-color-style-popover-after.png') })
  })
})
