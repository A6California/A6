import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })

function uniqueBoard(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

async function stubEm(page) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    const realFetch = window.fetch.bind(window)
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/muse/v2')) return realFetch(input, init)
      return Promise.resolve(new Response(new ReadableStream(), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
}

async function boxInside(page, innerSel, outerSel) {
  return page.evaluate(({ innerSel, outerSel }) => {
    const inner = document.querySelector(innerSel)
    const outer = document.querySelector(outerSel)
    if (!inner || !outer) return null
    const a = inner.getBoundingClientRect()
    const b = outer.getBoundingClientRect()
    return {
      inside: a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1,
      inner: { left: a.left, top: a.top, right: a.right, bottom: a.bottom, width: a.width, height: a.height },
      outer: { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height },
    }
  }, { innerSel, outerSel })
}

test('UX-45: page tab bar passes clicks through empty space, renames on double-click, and closes menu on Escape with focus restore', async ({ page }) => {
  await page.goto(`/project/${uniqueBoard('ux-c17-tabs')}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addPage('Page 2')
  })
  await expect(page.locator('.nce-page-tabs')).toBeVisible()

  // Settings button in .app-chrome must not be blocked by .nce-page-tabs.
  const hitsSettings = await page.evaluate(() => {
    const btn = document.querySelector('[data-testid="settings-toggle"]')
    if (!btn) return false
    const r = btn.getBoundingClientRect()
    const topEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return Boolean(topEl && (topEl === btn || btn.contains(topEl)))
  })
  expect(hitsSettings).toBe(true)

  await page.getByTestId('settings-toggle').click()
  await expect(page.getByTestId('settings-modal')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('settings-modal')).toHaveCount(0)

  // Double-click rename on .nce-page-tab__name works.
  const activeName = page.locator('.nce-page-tab--active .nce-page-tab__name')
  await activeName.dblclick()
  const renameInput = page.locator('.nce-page-tab__input')
  await expect(renameInput).toBeVisible()
  await renameInput.fill('Sprint')
  await renameInput.press('Enter')
  await expect(activeName).toHaveText('Sprint')

  // Escape closes page tab menu, restores focus to chevron, and keeps canvas selection.
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'tab-keep-note',
      type: 'note',
      x: 220,
      y: 220,
      w: 220,
      h: 140,
      props: { variant: 'sticky', color: 'yellow', content: 'Keep selected', fontSize: 18 },
    })
    store.setSelection(['tab-keep-note'])
  })

  const chevron = page.locator('.nce-page-tab--active .nce-page-tab__chevron')
  await chevron.click()
  const menu = page.locator('.nce-page-tab__menu')
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(chevron).toBeFocused()
  expect(await page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['tab-keep-note'])
})

test('UX-47: writing toolbar re-clamps on resize, clamps dropdowns inside viewport, and closes dropdown on Escape without clearing selection', async ({ page }) => {
  await stubEm(page)
  await page.goto(`/project/${uniqueBoard('ux-c17-rtb')}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.setCurrentTool('select')
    store.addShape({
      id: 'rtb-edge-note',
      type: 'note',
      x: 960,
      y: 610,
      w: 240,
      h: 120,
      props: { variant: 'sticky', color: 'yellow', content: 'Edge note', fontSize: 18 },
    })
    store.setSelection(['rtb-edge-note'])
    store.setEditingId(null)
  })

  const toolbar = page.getByTestId('nce-writing-toolbar')
  await expect(toolbar).toBeVisible()

  await toolbar.locator('.nce-rtb__color-swatch-btn').click()
  await expect(toolbar.locator('.nce-rtb__dropdown--colors')).toBeVisible()
  await expect.poll(async () => (await boxInside(page, '.nce-rtb__dropdown--colors', '.nce-root'))?.inside).toBe(true)

  await page.keyboard.press('Escape')
  await expect(toolbar.locator('.nce-rtb__dropdown')).toHaveCount(0)
  expect(await page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['rtb-edge-note'])

  // Shrink canvas container by opening Em panel and confirm toolbar + dropdown re-clamp.
  await page.getByTestId('em-toggle').click()
  await expect(page.getByTestId('em-panel')).toBeVisible()
  await expect.poll(async () => {
    const m = await boxInside(page, '[data-testid="nce-writing-toolbar"]', '.nce-root')
    return m ? m.inner.right <= m.outer.right + 1 : false
  }).toBe(true)

  await toolbar.locator('.nce-rtb__color-swatch-btn').click()
  await expect(toolbar.locator('.nce-rtb__dropdown--colors')).toBeVisible()
  await expect.poll(async () => (await boxInside(page, '.nce-rtb__dropdown--colors', '.nce-root'))?.inside).toBe(true)
})

test('UX-46: edge-pinned CommentComposer stays unclipped and resized CommentPinCard clamps using live cardH', async ({ page }) => {
  await stubEm(page)
  await page.goto(`/project/${uniqueBoard('ux-c17-comments')}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addPage('Page 2')
    store.addShape({
      id: 'c17-note-1',
      type: 'note',
      x: 160,
      y: 240,
      w: 240,
      h: 150,
      props: { variant: 'sticky', color: 'yellow', content: 'Overview & scope', fontSize: 18 },
    })
    store.addShape({
      id: 'c17-note-2',
      type: 'note',
      x: 940,
      y: 520,
      w: 240,
      h: 150,
      props: { variant: 'sticky', color: 'blue', content: 'Edge pin target', fontSize: 18 },
    })
    store.setCurrentTool('comment')
  })

  await page.mouse.click(1210, 730)
  const composer = page.getByTestId('comment-composer')
  await expect(composer).toBeVisible()

  const composerCheck = await page.evaluate(() => {
    const layer = document.querySelector('.nce-comment-layer').getBoundingClientRect()
    const comp = document.querySelector('[data-testid="comment-composer"]').getBoundingClientRect()
    const pin = document.querySelector('.nce-comment-pin--draft').getBoundingClientRect()
    return {
      inside: comp.left >= layer.left - 0.5 && comp.right <= layer.right + 0.5
        && comp.top >= layer.top - 0.5 && comp.bottom <= layer.bottom + 0.5,
      flippedLeft: comp.right < pin.left,
    }
  })
  expect(composerCheck.inside).toBe(true)
  expect(composerCheck.flippedLeft).toBe(true)

  const input = page.getByTestId('comment-composer-input')
  await input.fill('Check right/bottom edge clamp before ship?')
  await page.screenshot({ path: proofPath('ux-comments-tabs-writing-toolbar-after.png') })

  await input.press('Enter')
  const card = page.getByTestId('comment-card')
  await expect(card).toBeVisible()

  const beforeBox = await card.boundingBox()
  const grip = page.getByTestId('comment-card-resize')
  const gripBox = await grip.boundingBox()
  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(gripBox.x + gripBox.width / 2 + 40, gripBox.y + gripBox.height / 2 + 240, { steps: 6 })
  await page.mouse.up()

  await expect.poll(async () => {
    const after = await card.boundingBox()
    return after ? after.height - beforeBox.height : 0
  }).toBeGreaterThan(20)

  await expect.poll(async () => (await boxInside(page, '[data-testid="comment-card"]', '.nce-comment-layer'))?.inside).toBe(true)
})
