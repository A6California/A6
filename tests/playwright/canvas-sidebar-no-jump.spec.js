import { expect, test } from '@playwright/test'

/**
 * Opening or closing the left sidebar must not move the board. The sidebar
 * covers the board's left edge; every card keeps its spot on screen in every
 * frame, and zoom does not change.
 */

const NOTE = 'sidebar-no-jump-note'

async function openBoard(page, path) {
  await page.goto(path)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  return page.locator('.nce-root')
}

const noteBox = (page) => page.evaluate((id) => {
  const r = document.querySelector(`.nce-shape[data-id="${id}"]`).getBoundingClientRect()
  return { x: r.left, y: r.top }
}, NOTE)

const cameraOf = (page) => page.evaluate(() => window.__canvasStore().camera)

/** Run `action` while recording the note's screen position on every animation frame. */
async function sampleDuring(page, action, ms = 700) {
  await page.evaluate(({ id, ms }) => {
    window.__noJumpSamples = []
    const t0 = performance.now()
    const tick = () => {
      const r = document.querySelector(`.nce-shape[data-id="${id}"]`)?.getBoundingClientRect()
      window.__noJumpSamples.push(r ? { x: r.left, y: r.top } : null)
      if (performance.now() - t0 < ms) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, { id: NOTE, ms })
  await action()
  await page.waitForTimeout(ms + 100)
  return page.evaluate(() => window.__noJumpSamples)
}

function expectStill(samples, at) {
  expect(samples.length).toBeGreaterThan(10)
  for (const s of samples) {
    expect(s).not.toBeNull()
    expect(Math.abs(s.x - at.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(s.y - at.y)).toBeLessThanOrEqual(1)
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('no-jump-init')) return
    sessionStorage.setItem('no-jump-init', '1')
    localStorage.setItem('a6:nav-sheet', 'false')
  })
})

test('the board stays put while the sidebar opens, closes and resizes', async ({ page }) => {
  const board = `/project/sidebar-no-jump-${Date.now()}`
  const root = await openBoard(page, board)
  await page.evaluate((id) => {
    const st = window.__canvasStore()
    st.addShape({ id, type: 'note', x: 120, y: 80, w: 200, h: 160, props: { text: 'stay here' } })
    st.setCamera({ x: 40, y: 30, z: 1.5 })
  }, NOTE)
  await expect(page.locator(`.nce-shape[data-id="${NOTE}"]`)).toBeVisible()
  const at = await noteBox(page)
  const { z } = await cameraOf(page)

  const opening = await sampleDuring(page, () => page.getByTestId('sidebar-toggle').click())
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
  expect((await root.boundingBox()).x).toBeGreaterThan(100)
  expectStill(opening, at)

  const handle = page.getByTestId('sidebar-resize-handle')
  const h = await handle.boundingBox()
  const resizing = await sampleDuring(page, async () => {
    await page.mouse.move(h.x + h.width / 2, h.y + 200)
    await page.mouse.down()
    await page.mouse.move(h.x + h.width / 2 + 80, h.y + 200, { steps: 8 })
    await page.mouse.up()
  })
  expectStill(resizing, at)

  const closing = await sampleDuring(page, () => page.getByTestId('sidebar-toggle').click())
  await expect(page.getByTestId('persistent-sidebar')).toHaveCount(0)
  expectStill(closing, at)

  expect((await cameraOf(page)).z).toBeCloseTo(z, 6)
})

test('the board stays put when the notes pane already moved the canvas edge', async ({ page }) => {
  await openBoard(page, `/project/sidebar-no-jump-notes-${Date.now()}`)
  await page.evaluate((id) => {
    window.__canvasStore().addShape({ id, type: 'note', x: 300, y: 120, w: 200, h: 160, props: { text: 'beside notes' } })
  }, NOTE)
  await page.getByTestId('notes-toggle').click()
  await page.keyboard.press('Control+Alt+j')
  await expect(page.getByTestId('notes-pane')).toHaveAttribute('data-side', 'left')
  const at = await noteBox(page)

  expectStill(await sampleDuring(page, () => page.getByTestId('sidebar-toggle').click()), at)
  expectStill(await sampleDuring(page, () => page.getByTestId('sidebar-toggle').click()), at)
})

test('zoom, pattern and place survive a reload with the sidebar open', async ({ page }) => {
  const board = `/project/sidebar-no-jump-reload-${Date.now()}`
  let root = await openBoard(page, board)
  await page.evaluate((id) => {
    window.__canvasStore().addShape({ id, type: 'note', x: 200, y: 120, w: 200, h: 160, props: { text: 'reload me' } })
    window.__canvasStore().setCamera({ x: -60, y: 20, z: 0.8 })
  }, NOTE)
  await root.focus()
  const before = await root.getAttribute('data-a6-grid-mode')
  await page.keyboard.press('Shift+G')
  await expect(root).not.toHaveAttribute('data-a6-grid-mode', before)
  const mode = await root.getAttribute('data-a6-grid-mode')

  await page.getByTestId('sidebar-toggle').click()
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
  const at = await noteBox(page)
  // Let the debounced view save land.
  await page.waitForTimeout(1500)

  await page.reload()
  root = await openBoard(page, board)
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
  await expect(root).toHaveAttribute('data-a6-grid-mode', mode)
  await expect.poll(async () => (await cameraOf(page)).z, { timeout: 5000 }).toBeCloseTo(0.8, 3)
  await expect.poll(async () => {
    const now = await noteBox(page)
    return Math.max(Math.abs(now.x - at.x), Math.abs(now.y - at.y))
  }, { timeout: 5000 }).toBeLessThanOrEqual(1)
})
