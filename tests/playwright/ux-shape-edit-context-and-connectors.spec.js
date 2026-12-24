/**
 * Wave 8 Cluster C24 — UX-131..UX-135 browser verification & 2x proof screenshot.
 * Isolated run:
 *   A6_PORT=7440 A6_TEST_VAULT=/tmp/a6-ux-vault-c24 A6_TEST_APPDATA=/tmp/a6-ux-appdata-c24 \
 *   A6_NO_BROWSER=1 npx playwright test tests/playwright/ux-shape-edit-context-and-connectors.spec.js
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

const READY = '.nce-root[data-canvas-ready="true"]'
const MOD_Z = process.platform === 'darwin' ? 'Meta+z' : 'Control+z'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
  })
  await page.goto(BENCH_URL)
  await page.waitForSelector(READY, { timeout: 20_000 })
})

test.afterAll(async () => {
  await page?.close()
})

async function resetClean() {
  await page.waitForSelector(READY, { timeout: 20_000 })
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.setSelection([])
    store.setEditingId(null)
    store.setActiveGroupId?.(null)
  })
}

async function shapeCenter(id) {
  const box = await page.locator(`.nce-shape[data-id="${id}"]`).boundingBox()
  expect(box, `bounding box for ${id}`).toBeTruthy()
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
}

test('UX-131: locked or non-select primitive ignores dblclick; collapsed group drills in', async () => {
  await resetClean()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'ux131-locked',
      type: 'primitive',
      x: 160,
      y: 160,
      w: 160,
      h: 90,
      locked: true,
      props: { geo: 'rectangle', fill: '#6E9AC9', stroke: '#1E293B', strokeWidth: 1.5, label: 'Locked' },
    })
    store.addShape({
      id: 'ux131-g1',
      type: 'primitive',
      x: 400,
      y: 160,
      w: 140,
      h: 90,
      props: { geo: 'rectangle', fill: '#A8D5BA', stroke: '#1E293B', strokeWidth: 1.5, label: 'In Group' },
    })
    store.addShape({
      id: 'ux131-g2',
      type: 'primitive',
      x: 580,
      y: 160,
      w: 140,
      h: 90,
      props: { geo: 'ellipse', fill: '#F0DBC7', stroke: '#1E293B', strokeWidth: 1.5, label: 'Peer' },
    })
    store.groupShapes(['ux131-g1', 'ux131-g2'])
    store.setSelection([])
    store.setActiveGroupId?.(null)
  })

  const locked = await shapeCenter('ux131-locked')
  await page.mouse.dblclick(locked.x, locked.y)
  await expect(page.locator('.nce-primitive__label-input')).toHaveCount(0)
  expect(await page.evaluate(() => window.__canvasStore().editingId)).toBeNull()

  // Non-select tool blocks label editing even on unlocked shapes
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'ux131-free',
      type: 'primitive',
      x: 160,
      y: 300,
      w: 160,
      h: 90,
      props: { geo: 'rectangle', fill: '#E9CEE5', stroke: '#1E293B', strokeWidth: 1.5, label: 'Free' },
    })
    store.setCurrentTool('draw')
  })
  const free = await shapeCenter('ux131-free')
  await page.mouse.dblclick(free.x, free.y)
  await expect(page.locator('.nce-primitive__label-input')).toHaveCount(0)

  // Double-clicking a primitive inside a collapsed group drills into the group
  await page.evaluate(() => window.__canvasStore().setCurrentTool('select'))
  const g1 = await shapeCenter('ux131-g1')
  await page.mouse.dblclick(g1.x, g1.y)
  await expect.poll(() => page.evaluate(() => {
    const s = window.__canvasStore()
    return { activeGroupId: s.activeGroupId, editingId: s.editingId }
  })).toEqual({
    activeGroupId: expect.any(String),
    editingId: null,
  })
})

test('UX-132: frame rename undoes with Cmd/Ctrl+Z and locked frame ignores label dblclick', async () => {
  await resetClean()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'ux132-frame',
      type: 'frame',
      x: 200,
      y: 180,
      w: 300,
      h: 200,
      props: { label: 'Original Frame', background: '#ffffff' },
    })
    store.addShape({
      id: 'ux132-locked-frame',
      type: 'frame',
      x: 560,
      y: 180,
      w: 240,
      h: 180,
      locked: true,
      props: { label: 'Locked Frame', background: '#ffffff' },
    })
  })

  // Locked frame label ignores double-click
  const lockedLabel = page.locator('.nce-shape[data-id="ux132-locked-frame"] .nce-frame__label')
  await expect(lockedLabel).toBeVisible()
  const lockedBox = await lockedLabel.boundingBox()
  await page.mouse.dblclick(lockedBox.x + lockedBox.width / 2, lockedBox.y + lockedBox.height / 2)
  await expect(page.locator('.nce-frame__label-input')).toHaveCount(0)

  // Unlocked frame rename commits to history and undoes cleanly
  const label = page.locator('.nce-shape[data-id="ux132-frame"] .nce-frame__label')
  await expect(label).toBeVisible()
  const labelBox = await label.boundingBox()
  await page.mouse.dblclick(labelBox.x + labelBox.width / 2, labelBox.y + labelBox.height / 2)
  const input = page.locator('.nce-frame__label-input')
  await expect(input).toBeVisible()
  await input.fill('Renamed Frame')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['ux132-frame']?.props?.label)).toBe('Renamed Frame')

  await page.locator('.nce-root').focus()
  await page.keyboard.press(MOD_Z)
  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['ux132-frame']?.props?.label)).toBe('Original Frame')
})

test('UX-135: arrow does not bind to draw strokes and scales drag threshold by zoom', async () => {
  await resetClean()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'ux135-draw',
      type: 'draw',
      x: 200,
      y: 200,
      w: 140,
      h: 80,
      props: {
        points: [
          { x: 0, y: 40 },
          { x: 70, y: 0 },
          { x: 140, y: 80 },
        ],
        color: '#1a1a1a',
        size: 4,
        opacity: 1,
      },
    })
    store.setCurrentTool('arrow')
  })
  await expect.poll(() => page.evaluate(() => window.__canvasStore().currentTool)).toBe('arrow')

  await page.mouse.move(270, 220)
  await page.mouse.down()
  await page.mouse.move(460, 220, { steps: 6 })
  await page.mouse.up()

  await expect.poll(() => page.evaluate(() => {
    const arrows = Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'arrow')
    return arrows.length
  })).toBe(1)

  const bound = await page.evaluate(() => {
    const arrow = Object.values(window.__canvasStore().shapes).find((s) => s.type === 'arrow')
    return arrow?.props?.startBinding ?? null
  })
  expect(bound).toBeNull()

  // At zoom 2, a 6 page-px drag (12 screen px) exceeds the 4 page-px threshold and commits
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 2 })
    store.setCurrentTool('arrow')
  })
  await expect.poll(() => page.evaluate(() => window.__canvasStore().camera.z)).toBe(2)
  await page.mouse.move(200, 400)
  await page.mouse.down()
  await page.mouse.move(212, 400, { steps: 4 })
  await page.mouse.up()

  await expect.poll(() => page.evaluate(() => {
    const arrows = Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'arrow')
    return arrows.length
  })).toBe(2)
})

test('UX-134 + UX-133: multiline & badge primitives fit cleanly and locked context menu disables mutations (2x proof)', async () => {
  await resetClean()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'ux134-multi',
      type: 'primitive',
      x: 120,
      y: 120,
      w: 220,
      h: 120,
      props: {
        geo: 'rectangle',
        fill: '#6E9AC9',
        stroke: '#1E293B',
        strokeWidth: 1.5,
        label: 'Discovery\nSynthesis\nValidation\nLaunch',
      },
    })
    store.addShape({
      id: 'ux134-badge',
      type: 'primitive',
      x: 120,
      y: 280,
      w: 200,
      h: 120,
      props: {
        geo: 'rectangle',
        fill: '#F0DBC7',
        stroke: '#2A2928',
        strokeWidth: 1.5,
        labelIcon: 'lightbulb',
        label: 'Phase 1\nResearch',
      },
    })
    store.addShape({
      id: 'ux133-locked-note',
      type: 'note',
      x: 400,
      y: 120,
      w: 220,
      h: 140,
      locked: true,
      props: {
        content: 'Locked reference',
        color: '#F5CA49',
      },
    })
  })

  const multiLabel = page.locator('.nce-shape[data-id="ux134-multi"] .nce-primitive__label')
  await expect(multiLabel).toBeVisible()
  const multiMetrics = await multiLabel.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    fontSize: Number(el.getAttribute('data-font-size')),
  }))
  expect(multiMetrics.scrollHeight).toBeLessThanOrEqual(multiMetrics.clientHeight + 1)

  const badgeShapeMetrics = await page.evaluate(() => {
    const shape = document.querySelector('.nce-shape[data-id="ux134-badge"]').getBoundingClientRect()
    const icon = document.querySelector('.nce-shape[data-id="ux134-badge"] .nce-primitive__label-icon').getBoundingClientRect()
    const label = document.querySelector('.nce-shape[data-id="ux134-badge"] .nce-primitive__label')
    const lRect = label.getBoundingClientRect()
    return {
      shape,
      icon,
      label: lRect,
      scrollHeight: label.scrollHeight,
      clientHeight: label.clientHeight,
    }
  })
  expect(badgeShapeMetrics.scrollHeight).toBeLessThanOrEqual(badgeShapeMetrics.clientHeight + 1)
  expect(badgeShapeMetrics.icon.top).toBeGreaterThanOrEqual(badgeShapeMetrics.shape.top - 1)
  expect(badgeShapeMetrics.label.bottom).toBeLessThanOrEqual(badgeShapeMetrics.shape.bottom + 1)
  expect(badgeShapeMetrics.icon.bottom).toBeLessThanOrEqual(badgeShapeMetrics.label.top + 1)

  // Open context menu on locked note
  const note = await shapeCenter('ux133-locked-note')
  await page.mouse.click(note.x, note.y, { button: 'right' })

  const menu = page.locator('.nce-context-menu')
  await expect(menu).toBeVisible()
  await expect(menu).toHaveAttribute('aria-label', 'Shape actions')

  const menuChecks = await menu.evaluate((el) => {
    const items = [...el.querySelectorAll('.nce-context-menu__item')]
    const swatches = [...el.querySelectorAll('.nce-context-menu__color-swatch')]
    const byText = (t) => items.find((b) => b.textContent.trim().includes(t))?.disabled
    return {
      allHaveRole: items.every((b) => b.tagName === 'BUTTON' && !b.getAttribute('role')),
      allSwatchesValid: swatches.length > 0 && swatches.every((s) => (
        s.disabled
        && Boolean(s.getAttribute('aria-label'))
        && /^(true|false)$/.test(s.getAttribute('aria-pressed') || '')
      )),
      disabled: {
        bringToFront: byText('Bring to front'),
        delete: byText('Delete'),
        bringForward: byText('Bring forward'),
        sendBackward: byText('Send backward'),
        sendToBack: byText('Send to back'),
      },
      enabled: {
        openInNotes: byText('Open in notes') === false,
        copyAsImage: byText('Copy as image') === false,
        zoomTo: byText('Zoom to') === false,
        unlock: byText('Unlock') === false,
      },
    }
  })
  expect(menuChecks.allHaveRole).toBe(true)
  expect(menuChecks.allSwatchesValid).toBe(true)
  expect(Object.values(menuChecks.disabled).every(Boolean)).toBe(true)
  expect(Object.values(menuChecks.enabled).every(Boolean)).toBe(true)

  const menuBox = await menu.boundingBox()
  const multiBox = await page.locator('.nce-shape[data-id="ux134-multi"]').boundingBox()
  const badgeBox = await page.locator('.nce-shape[data-id="ux134-badge"]').boundingBox()
  const noteBox = note.box
  const pad = 28
  const minX = Math.max(0, Math.floor(Math.min(multiBox.x, badgeBox.x, noteBox.x, menuBox.x) - pad))
  const minY = Math.max(0, Math.floor(Math.min(multiBox.y, badgeBox.y, noteBox.y, menuBox.y) - pad))
  const maxX = Math.min(1280, Math.ceil(Math.max(multiBox.x + multiBox.width, badgeBox.x + badgeBox.width, noteBox.x + noteBox.width, menuBox.x + menuBox.width) + pad))
  const maxY = Math.min(800, Math.ceil(Math.max(multiBox.y + multiBox.height, badgeBox.y + badgeBox.height, noteBox.y + noteBox.height, menuBox.y + menuBox.height) + pad))

  await page.screenshot({
    path: proofPath('ux-shape-edit-context-and-connectors-after.png'),
    clip: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
  })
})
