/**
 * Desktop only: a format bar parked in the 44px title row must take the click,
 * and the empty row must stay a window-drag region.
 *
 * Playwright cannot move the macOS window. "Does not start a window drag"
 * means the point is excluded by a no-drag hole and the hit target is the
 * Bold button. "Sits in the drag region" means the header is still drag and
 * no hole covers that point.
 */
import { test, expect } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

test('format bar at the top of the canvas punches a drag hole', async ({ browser }) => {
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 Electron/36.9.5 A6Desktop/1',
    viewport: { width: 1280, height: 800 },
  })
  const page = await context.newPage()
  await page.addInitScript(() => {
    window.a6Desktop = {
      onOpenSettings: () => () => {},
      onFullScreenChange: (callback) => {
        callback(false)
        return () => {}
      },
    }
  })
  await page.goto('/home')
  await expect(page.locator('html')).toHaveClass(/is-a6-desktop/)
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'top-format-note',
      type: 'note',
      x: 460,
      y: 20,
      w: 360,
      h: 180,
      props: {
        variant: 'card',
        content: 'Hello from the top',
        htmlContent: '<p>Hello from the top</p>',
        fontSize: 16,
        fontFamily: 'sans',
        textAlign: 'left',
      },
    })
    store.setSelection(['top-format-note'])
    store.setEditingId('top-format-note')
  })

  const editor = page.locator('.nce-shape[data-id="top-format-note"] .ProseMirror')
  await expect(editor).toBeVisible()
  await editor.click()
  await page.keyboard.press('ControlOrMeta+A')

  const bold = page.locator('.nce-rtb__btn[aria-label="Bold"]')
  await expect(bold).toBeVisible()
  await expect(bold).toBeEnabled()
  const box = await bold.boundingBox()
  expect(box.y).toBeLessThan(44)
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }

  await expect.poll(async () => (await coverAt(page, point.x, point.y)).hole).toBe('no-drag')
  const onBar = await coverAt(page, point.x, point.y)
  expect(onBar.hitLabel).toBe('Bold')

  await page.mouse.click(point.x, point.y)
  await expect(page.locator('.nce-shape[data-id="top-format-note"] .ProseMirror strong')).toHaveCount(1)

  const empty = await page.evaluate(() => {
    const chrome = document.querySelector('[data-testid="app-chrome"]').getBoundingClientRect()
    const bar = document.querySelector('[data-testid="nce-writing-toolbar"]').getBoundingClientRect()
    const y = 24
    for (let x = Math.ceil(chrome.left) + 8; x < chrome.right - 8; x += 16) {
      const inBar = x >= bar.left && x <= bar.right && y >= bar.top && y <= bar.bottom
      if (inBar) continue
      const hit = document.elementFromPoint(x, y)
      if (hit?.closest('.app-chrome__icon, [data-testid="dictation-pill"], .nce-rich-text-toolbar')) continue
      return { x, y }
    }
    return null
  })
  expect(empty).not.toBeNull()
  const onEmpty = await coverAt(page, empty.x, empty.y)
  expect(onEmpty.insideHeader).toBe(true)
  expect(onEmpty.headerDrag).toBe(true)
  expect(onEmpty.hole).toBeNull()
  expect(onEmpty.hitChrome).toBe(false)
  expect(onEmpty.hitCanvas).toBe(true)

  await page.screenshot({ path: proofPath('topbar-menu-hole.png') })

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setEditingId(null)
    store.setSelection([])
  })
  await expect(page.getByTestId('window-drag-hole')).toHaveCount(0)
  const restored = await coverAt(page, point.x, point.y)
  expect(restored.hole).toBeNull()
  expect(restored.insideHeader).toBe(true)
  expect(restored.headerDrag).toBe(true)

  await context.close()
})

async function coverAt(page, x, y) {
  return page.evaluate(({ x, y }) => {
    const chrome = document.querySelector('[data-testid="app-chrome"]')
    const box = chrome.getBoundingClientRect()
    const holes = [...document.querySelectorAll('[data-testid="window-drag-hole"]')]
    const hole = holes.find((el) => {
      const r = el.getBoundingClientRect()
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
    })
    const hit = document.elementFromPoint(x, y)
    const label = hit?.getAttribute?.('aria-label')
      || hit?.closest?.('[aria-label]')?.getAttribute('aria-label')
      || ''
    return {
      insideHeader: x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
      headerDrag: getComputedStyle(chrome).getPropertyValue('-webkit-app-region').trim() === 'drag',
      hole: hole ? getComputedStyle(hole).getPropertyValue('-webkit-app-region').trim() : null,
      hitLabel: label,
      hitChrome: !!hit?.closest?.('.app-chrome'),
      hitCanvas: !!hit?.closest?.('.nce-root'),
    }
  }, { x, y })
}
