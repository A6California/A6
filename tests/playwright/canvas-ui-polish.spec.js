/**
 * Canvas UI polish: images added from the toolbar land in clear space, the
 * right-click menu stays on screen, Duplicate selects the copy, the pointer
 * menu closes when a shortcut changes the tool, and editing text no longer
 * logs the tiptap / ProseMirror setup warnings.
 *
 * Route: /canvas-bench (native canvas).
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

async function openBlankBench(page) {
  // ?test=1 opens the bench with no sample shapes, and keeps reset from putting them back.
  await page.goto(`${BENCH_PATH}?test=1&canvasId=ui-polish-${Date.now()}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore && window.__resetCanvas))
  await page.evaluate(() => window.__resetCanvas())
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(0)
}

const shapesOfType = (page, type) => page.evaluate((t) =>
  Object.values(window.__canvasStore().shapes).filter((s) => s.type === t).map((s) => ({ id: s.id, x: s.x, y: s.y, w: s.w, h: s.h })), type)

const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

/** A real, decodable PNG of the given size (so the board sizes the image from it). */
async function pngFile(page, name, w, h, color) {
  const base64 = await page.evaluate(({ w, h, color }) => {
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const g = c.getContext('2d')
    g.fillStyle = color
    g.fillRect(0, 0, w, h)
    return c.toDataURL('image/png').split(',')[1]
  }, { w, h, color })
  return { name, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') }
}

async function pickImages(page, files) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('toolbar', { name: 'Canvas tools' }).getByRole('button', { name: 'Image', exact: true }).click()
  await (await chooser).setFiles(files)
}

test.describe('images from the toolbar Image button', () => {
  test('two files picked together, then one more, never land on top of each other', async ({ page }) => {
    await openBlankBench(page)
    const red = await pngFile(page, 'red.png', 320, 200, '#d33')
    const green = await pngFile(page, 'green.png', 320, 200, '#3a3')
    const blue = await pngFile(page, 'blue.png', 320, 200, '#33d')

    await pickImages(page, [red, green])
    await expect.poll(async () => (await shapesOfType(page, 'image')).length).toBe(2)
    await pickImages(page, [blue])
    await expect.poll(async () => (await shapesOfType(page, 'image')).length).toBe(3)

    const images = await shapesOfType(page, 'image')
    for (let i = 0; i < images.length; i++) {
      for (let j = i + 1; j < images.length; j++) {
        expect(overlaps(images[i], images[j]), `image ${i} and image ${j} overlap`).toBe(false)
      }
    }
    await page.screenshot({ path: proofPath('canvas-ui-polish-images.png') })
  })

  test('an image does not land on a card already at the centre of the view', async ({ page }) => {
    await openBlankBench(page)
    const centre = await page.evaluate(() => window.__canvasStore().getViewportCenter())
    await page.evaluate((c) => window.__canvasStore().addShape({
      id: 'in-the-way', type: 'note', x: c.x - 100, y: c.y - 80, w: 200, h: 160, props: { content: 'In the way', variant: 'card' },
    }), centre)

    await pickImages(page, [await pngFile(page, 'one.png', 300, 200, '#d33')])
    await expect.poll(async () => (await shapesOfType(page, 'image')).length).toBe(1)
    const [image] = await shapesOfType(page, 'image')
    expect(overlaps(image, { x: centre.x - 100, y: centre.y - 80, w: 200, h: 160 })).toBe(false)
  })
})

test.describe('right-click menu', () => {
  test('stays inside the window when opened near the bottom, so Send to back and Lock can be reached', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openBlankBench(page)
    await page.evaluate(() => window.__canvasStore().addShape({
      id: 'low', type: 'primitive', x: 400, y: 600, w: 200, h: 120, props: { geo: 'rectangle', fill: '#F5F1E8', stroke: '#2A2928', strokeWidth: 2 },
    }))
    const shape = page.locator('.nce-shape[data-id="low"]')
    await shape.click({ button: 'right', position: { x: 100, y: 100 } })

    const menu = page.locator('.nce-context-menu')
    await expect(menu).toBeVisible()
    for (const name of ['Send to back', 'Lock']) {
      const item = menu.getByRole('button', { name })
      await expect(item).toBeVisible()
      await item.scrollIntoViewIfNeeded()
      const b = await item.boundingBox()
      expect(b.y + b.height, `${name} is above the bottom edge`).toBeLessThanOrEqual(800)
      expect(b.y, `${name} is below the top edge`).toBeGreaterThanOrEqual(0)
    }
    const m = await menu.boundingBox()
    expect(m.y + m.height).toBeLessThanOrEqual(800)
    expect(m.x + m.width).toBeLessThanOrEqual(1280)
    await page.screenshot({ path: proofPath('canvas-ui-polish-menu.png') })
  })
})

test.describe('Duplicate', () => {
  const seed = (page) => page.evaluate(() => window.__canvasStore().addShape({
    id: 'orig', type: 'primitive', x: 300, y: 300, w: 160, h: 100, props: { geo: 'rectangle', fill: '#F5F1E8', stroke: '#2A2928', strokeWidth: 2 },
  }))

  test('from the right-click menu selects the copy, not the original', async ({ page }) => {
    await openBlankBench(page)
    await seed(page)
    await page.locator('.nce-shape[data-id="orig"]').click({ button: 'right' })
    await page.locator('.nce-context-menu').getByRole('button', { name: /Duplicate/ }).click()

    await expect.poll(async () => (await shapesOfType(page, 'primitive')).length).toBe(2)
    const selected = await page.evaluate(() => [...window.__canvasStore().selectedIds])
    expect(selected).toHaveLength(1)
    expect(selected[0]).not.toBe('orig')
  })

  test('from the right-click menu undoes in one step', async ({ page }) => {
    await openBlankBench(page)
    await seed(page)
    await page.locator('.nce-shape[data-id="orig"]').click({ button: 'right' })
    await page.locator('.nce-context-menu').getByRole('button', { name: /Duplicate/ }).click()
    await expect.poll(async () => (await shapesOfType(page, 'primitive')).length).toBe(2)

    await page.keyboard.press('Meta+z')
    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await shapesOfType(page, 'primitive')).length).toBe(1)
  })

  test('with Cmd+D selects the copy, not the original', async ({ page }) => {
    await openBlankBench(page)
    await seed(page)
    await page.evaluate(() => window.__canvasStore().setSelection(['orig']))
    await page.keyboard.press('Control+d')

    await expect.poll(async () => (await shapesOfType(page, 'primitive')).length).toBe(2)
    const selected = await page.evaluate(() => [...window.__canvasStore().selectedIds])
    expect(selected).toHaveLength(1)
    expect(selected[0]).not.toBe('orig')
  })
})

test.describe('pointer menu', () => {
  test('closes when a shortcut changes the tool, and Pointer in the menu closes it', async ({ page }) => {
    await openBlankBench(page)
    const menu = page.getByTestId('native-toolbar-pointer-menu')

    await page.getByTestId('native-toolbar-pointer-chevron').click()
    await expect(menu).toBeVisible()
    await page.keyboard.press('h')
    await expect.poll(() => page.evaluate(() => window.__canvasStore().currentTool)).toBe('hand')
    await expect(menu).toHaveCount(0)

    await page.getByTestId('native-toolbar-pointer-chevron').click()
    await expect(menu).toBeVisible()
    await page.getByTestId('native-toolbar-pointer-menu-select').click()
    await expect(menu).toHaveCount(0)
    await expect(page.getByTestId('native-toolbar-pointer')).toHaveAttribute('aria-label', 'Pointer')
  })
})

test.describe('editing text', () => {
  test('cards, stickies, text, mind-map nodes and documents log no tiptap or ProseMirror warnings', async ({ page }) => {
    const warnings = []
    page.on('console', (msg) => {
      const text = msg.text()
      if (/tiptap warn|Duplicate extension names|ProseMirror expects/.test(text)) warnings.push(text)
    })
    await openBlankBench(page)
    await page.evaluate(() => {
      const s = window.__canvasStore()
      s.addShape({ id: 'w-card', type: 'note', x: 100, y: 100, w: 240, h: 160, props: { content: 'card', variant: 'card' } })
      s.addShape({ id: 'w-sticky', type: 'note', x: 400, y: 100, w: 200, h: 200, props: { content: 'sticky', variant: 'sticky', color: '#F5CA49' } })
      s.addShape({ id: 'w-text', type: 'text', x: 100, y: 360, w: 260, h: 32, props: { content: 'text', fontSize: 18 } })
      s.addShape({ id: 'w-doc', type: 'document', x: 700, y: 100, w: 380, h: 320, props: { title: 'Doc', content: '<p>doc</p>' } })
    })
    const created = await page.evaluate(() => window.__executeEmAction('create_map', { label: 'Root', labels: ['A', 'B'], x: 100, y: 520 }))
    expect(created?.error).toBeUndefined()

    const mindNode = await page.evaluate(() => Object.values(window.__canvasStore().shapes).find((s) => s.type === 'mindnode')?.id)
    for (const id of ['w-card', 'w-sticky', 'w-text', 'w-doc', mindNode]) {
      await page.evaluate((i) => { const s = window.__canvasStore(); s.setSelection([i]); s.setEditingId(i) }, id)
      await expect.poll(() => page.locator('.nce-shape[data-id="' + id + '"] .ProseMirror').count()).toBeGreaterThan(0)
      await page.keyboard.type(' x')
      await page.evaluate(() => window.__canvasStore().setEditingId(null))
    }

    expect(warnings).toEqual([])
  })
})
