/**
 * Transparent color controls across A6 color pickers:
 * - Frame selected -> Style popover (Grid + Sliders + hex input) shows Transparent
 *   and restores background: 'transparent' after a color is assigned (with Cmd+Z undo).
 * - Right-click context menu on a frame colors it and resets back to transparent.
 * - Primitive rectangle -> floating toolbar Fill picker lets the user set Transparent
 *   (fill: 'none'), reflects the slashed swatch, and Outline picker keeps 'No outline'.
 */
import { test, expect } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

async function seedCanvas(page) {
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto(benchUrl('test=1'))
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.evaluate(() => window.__resetCanvas?.())

  return page.evaluate(() => {
    const store = window.__canvasStore()
    const pageId = store.currentPageId
    const outer = store.addShape({
      type: 'frame',
      pageId,
      x: 120,
      y: 120,
      w: 440,
      h: 300,
      props: {
        label: 'Card',
        background: '#FFFFFF',
        layout: { mode: 'stack', direction: 'column', gap: 16, padding: 24, align: 'stretch', hug: true },
      },
    })
    const inner = store.addShape({
      type: 'frame',
      pageId,
      parentId: outer,
      x: 144,
      y: 144,
      w: 392,
      h: 180,
      props: {
        label: '',
        background: 'transparent',
        layout: { mode: 'stack', direction: 'row', gap: 12, padding: 0, align: 'start', hug: true },
      },
    })
    const rect = store.addShape({
      type: 'primitive',
      pageId,
      x: 640,
      y: 160,
      w: 180,
      h: 110,
      props: { geo: 'rectangle', fill: '#7BB3D6', stroke: 'none', strokeWidth: 1.5 },
    })
    store.setCamera({ x: 40, y: 20, z: 1 })
    return { outer, inner, rect }
  })
}

test('frame can be colored and set back to transparent via Style popover (grid, sliders, hex, and undo)', async ({ page }) => {
  const { inner } = await seedCanvas(page)

  await page.evaluate((id) => window.__canvasStore().setSelection([id]), inner)
  await page.getByTestId('native-toolbar-style').click()
  const popover = page.locator('.nce-spa')
  await expect(popover).toBeVisible()

  // Initially transparent: compact hex-row button is active, grid meta reads Transparent, hex placeholder is em-dash.
  const noneBtn = popover.getByTestId('a6-cp-none')
  await expect(noneBtn).toBeVisible()
  await expect(noneBtn).toHaveAttribute('aria-label', 'Transparent')
  await expect(noneBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(popover.locator('.a6-cp__grid-name')).toHaveText('Transparent')
  await expect(popover.locator('.a6-cp__preview')).toHaveClass(/a6-cp__preview--none/)
  await expect(popover.locator('.a6-cp__hex-input')).toHaveValue('')
  await expect(popover.locator('.a6-cp__hex-input')).toHaveAttribute('placeholder', '—')
  await popover.screenshot({ path: proofPath('transparent-color-style-popover.png') })

  // Assign a color from the paper grid.
  await popover.locator('[data-color="#E9CEE5"]').click()
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.background, inner)).toBe('#E9CEE5')
  await expect(noneBtn).toHaveAttribute('aria-pressed', 'false')
  await expect(popover.locator('.a6-cp__hex-input')).toHaveValue('#E9CEE5')

  // Set it back to transparent via the compact hex-row button.
  await noneBtn.click()
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.background, inner)).toBe('transparent')
  await expect(noneBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(popover.locator('.a6-cp__hex-input')).toHaveValue('')

  // Undo restores the assigned color.
  await page.keyboard.press('Escape')
  await page.locator('.nce-root').focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.background, inner)).toBe('#E9CEE5')

  // Reopen Style popover, switch to Custom (OKLCH sliders) view, and click the same hex-row button there.
  await page.getByTestId('native-toolbar-style').click()
  await expect(popover).toBeVisible()
  await popover.getByRole('button', { name: 'Fine-tune with OKLCH sliders' }).click()
  const sliderNone = popover.getByTestId('a6-cp-none')
  await expect(sliderNone).toHaveAttribute('aria-label', 'Transparent')
  await sliderNone.click()
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.background, inner)).toBe('transparent')
  await expect(sliderNone).toHaveAttribute('aria-pressed', 'true')

  // Assign a color again, then type "transparent" into the hex input to reset.
  await popover.locator('.a6-cp__hex-input').fill('#A8D5BA')
  await popover.locator('.a6-cp__hex-input').press('Enter')
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.background, inner)).toBe('#A8D5BA')
  await popover.locator('.a6-cp__hex-input').fill('transparent')
  await popover.locator('.a6-cp__hex-input').press('Enter')
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.background, inner)).toBe('transparent')
})

test('right-click context menu on a frame colors it and resets back to transparent with undo', async ({ page }) => {
  const { outer } = await seedCanvas(page)
  await page.evaluate((id) => window.__canvasStore().setSelection([id]), outer)

  const pt = await page.evaluate((id) => {
    const root = document.querySelector('.nce-root').getBoundingClientRect()
    const st = window.__canvasStore()
    const f = st.shapes[id]
    return {
      x: root.left + (f.x + 20 + st.camera.x) * st.camera.z,
      y: root.top + (f.y + f.h - 20 + st.camera.y) * st.camera.z,
    }
  }, outer)

  await page.mouse.click(pt.x, pt.y, { button: 'right' })
  const menu = page.locator('.nce-context-menu')
  await expect(menu).toBeVisible()

  const transparentSwatch = menu.locator('.nce-context-menu__color-swatch[data-color="none"]')
  await expect(transparentSwatch).toHaveAttribute('title', 'Transparent')

  const colorSwatch = menu.locator('.nce-context-menu__color-swatch').nth(4)
  const pickedHex = await colorSwatch.getAttribute('title')
  await colorSwatch.click()
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.background, outer)).toBe(pickedHex)

  await transparentSwatch.click()
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.background, outer)).toBe('transparent')

  await page.keyboard.press('Escape')
  await page.locator('.nce-root').focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.background, outer)).toBe(pickedHex)
})

test('primitive floating toolbar offers Transparent on Fill and keeps No outline on Outline', async ({ page }) => {
  const { rect } = await seedCanvas(page)
  await page.evaluate((id) => window.__canvasStore().setSelection([id]), rect)

  const bar = page.locator('.nce-rich-text-toolbar--shape-style')
  await expect(bar).toBeVisible()

  const fillBtn = bar.locator('button[title="Fill color"]')
  await fillBtn.click()
  const fillNone = bar.getByTestId('a6-cp-none')
  await expect(fillNone).toHaveAttribute('aria-label', 'Transparent')
  await bar.locator('.nce-rtb__dropdown--colors').screenshot({ path: proofPath('transparent-color-primitive-bar.png') })
  await fillNone.click()

  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.fill, rect)).toBe('none')
  await expect(fillBtn.locator('.nce-rtb__color-swatch')).toHaveClass(/nce-rtb__color-swatch--none/)

  // Outline picker still labels its clear button "No outline".
  await bar.locator('button[title="Outline color"]').click()
  await expect(bar.getByTestId('a6-cp-none')).toHaveAttribute('aria-label', 'No outline')
})
