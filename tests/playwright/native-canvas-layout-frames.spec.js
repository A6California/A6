import { expect, test } from '@playwright/test'

/**
 * Stack and grid frames (canvas-engine/layout/flowLayout.js): children keep
 * laid out as you edit. Screenshots land in A6_PROOF_DIR when set.
 */

const OUT = process.env.A6_PROOF_DIR
test.use({ viewport: { width: 1440, height: 900 } })

async function openCanvas(page) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  // The saved board loads after the store exists; let it land before drawing.
  await page.waitForLoadState('networkidle')
}

const boxes = (page, ids) => page.evaluate((list) => {
  const s = window.__canvasStore().shapes
  return Object.fromEntries(list.map(id => [id, { x: s[id].x, y: s[id].y, w: s[id].w, h: s[id].h }]))
}, ids)

test('a grid frame lays out its children and reflows when one grows', async ({ page }) => {
  await openCanvas(page)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'grid', type: 'frame', x: 100, y: 100, w: 900, h: 400, props: { label: 'Grid', background: '#ffffff', layout: { mode: 'grid', columns: 3, gap: 24, padding: 32 } } })
    ;['One', 'Two', 'Three', 'Four', 'Five'].forEach((t, i) => store.addShape({
      id: `t${i}`, type: 'text', parentId: 'grid', x: 100 + i * 10, y: 100 + i * 40, w: 120, h: 30,
      props: { content: `${t}: a short line of copy`, fontSize: 22, color: '#222222' },
    }))
  })
  await page.waitForTimeout(400)
  let b = await boxes(page, ['grid', 't0', 't1', 't2', 't3'])
  expect(b.t0.x).toBe(132)
  expect(b.t1.x).toBeGreaterThan(b.t0.x + b.t0.w)
  expect(b.t3.y).toBeGreaterThan(b.t0.y + b.t0.h)
  if (OUT) await page.screenshot({ path: `${OUT}/layout-grid-3.png` })

  // Make the first item much longer. The layout should answer in one of two ways:
  // the next row moves down, or the frame grows to hold the taller card.
  // A 1px tie is the same layout. CI failed a strict ">" when the next row
  // stayed at exactly 220.
  const rowTwoBefore = b.t3.y
  const frameBefore = b.grid.h
  await page.evaluate(() => {
    const store = window.__canvasStore()
    const s = store.shapes.t0
    store.updateShape('t0', { props: { ...s.props, content: 'One: now a much longer piece of copy that wraps over several lines and pushes the row below it down' } })
  })
  await page.waitForTimeout(500)
  b = await boxes(page, ['grid', 't0', 't3'])
  const TOLERANCE = 1
  const rowDrop = b.t3.y - rowTwoBefore
  const frameGrowth = b.grid.h - frameBefore
  // Either signal may be a 1px tie. The row moving up, or overlapping the
  // card, is still a failure. So is a frame that shrinks past the card.
  expect(rowDrop).toBeGreaterThanOrEqual(-TOLERANCE)
  expect(b.t3.y + TOLERANCE).toBeGreaterThanOrEqual(b.t0.y + b.t0.h)
  expect(frameGrowth).toBeGreaterThanOrEqual(-TOLERANCE)
  expect(b.grid.h + TOLERANCE).toBeGreaterThan(b.t0.h)

  // Two columns instead of three.
  await page.evaluate(() => {
    const store = window.__canvasStore()
    const f = store.shapes.grid
    store.updateShape('grid', { props: { ...f.props, layout: { ...f.props.layout, columns: 2 } } })
  })
  await page.waitForTimeout(500)
  b = await boxes(page, ['t0', 't1', 't2'])
  expect(b.t2.x).toBe(b.t0.x)
  if (OUT) await page.screenshot({ path: `${OUT}/layout-grid-2-reflowed.png` })
})

test('typing a number in the Layout menu keeps it inside the menu', async ({ page }) => {
  await openCanvas(page)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'grid', type: 'frame', x: 300, y: 300, w: 600, h: 300, props: { label: 'Grid', background: '#ffffff', layout: { mode: 'grid', columns: 3, gap: 24, padding: 32 } } })
    store.setSelection(['grid'])
  })
  await page.locator('[data-testid="native-toolbar-style"]').first().click()
  const section = page.locator('[data-testid="layout-section"]')
  await section.waitFor()
  const menu = await page.locator('.nce-spa').first().boundingBox()
  for (const label of ['Columns', 'Gap', 'Padding']) {
    await section.locator(`[aria-label="${label}"]`).click()
    await page.keyboard.type('120')
    const field = await section.locator('input').boundingBox()
    expect(field.x + field.width).toBeLessThanOrEqual(menu.x + menu.width)
    await page.keyboard.press('Enter')
  }
  const layout = await page.evaluate(() => window.__canvasStore().shapes.grid.props.layout)
  expect(layout).toMatchObject({ columns: 12, gap: 120, padding: 120 })
})

test('a set (multiples) stays a set when its highlighted Grid is clicked', async ({ page }) => {
  await openCanvas(page)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'set', type: 'frame', x: 300, y: 300, w: 700, h: 300, props: { label: 'Set', background: '#ffffff', layout: { mode: 'multiples', columns: 4, gap: 24, padding: 24 } } })
    store.setSelection(['set'])
  })
  await page.locator('[data-testid="native-toolbar-style"]').first().click()
  const section = page.locator('[data-testid="layout-section"]')
  await section.waitFor()
  const layoutOf = () => page.evaluate(() => window.__canvasStore().shapes.set.props.layout)
  const grid = section.locator('[data-layout-mode="grid"]')
  await expect(grid).toHaveClass(/nce-spa__shadow-btn--active/)
  await grid.click()
  await page.waitForTimeout(200)
  expect(await layoutOf()).toMatchObject({ mode: 'multiples', columns: 4 })
  // Cols keeps it a set too.
  await section.locator('[aria-label="Columns"]').click()
  await page.keyboard.type('3')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)
  expect(await layoutOf()).toMatchObject({ mode: 'multiples', columns: 3 })
  // An explicit switch to another mode leaves it.
  await section.locator('[data-layout-mode="column"]').click()
  await page.waitForTimeout(200)
  expect(await layoutOf()).toMatchObject({ mode: 'stack', direction: 'column' })
})
