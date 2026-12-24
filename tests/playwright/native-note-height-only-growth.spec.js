/**
 * Height-only note growth + 80px-grid defaults + typed auto-grow.
 *
 * Toolbar + typed growth. Em create/fitPolicy lives in
 * native-note-content-fit.spec.js (uses window.__executeEmAction).
 */
import { test, expect } from '@playwright/test'
import { activateMarkTool } from './helpers/toolbar.js'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'
import { NOTE_SIZE_DEFAULTS, PLAIN_BOX_SIZE_DEFAULTS } from '../../src/canvas-engine/utils/noteSizeDefaults.js'

const LONG =
  'Lead with the 3-week cost-avoidance window — pilot shows finance can defer the Q3 hire without slowing the launch.'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(400)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
  await page.waitForTimeout(80)
}

async function clickPlacementPoint(offsetX = 0, offsetY = 170) {
  const canvas = page.locator('.nce-root')
  const box = await canvas.boundingBox()
  await page.mouse.click(
    box.x + box.width / 2 + offsetX,
    box.y + box.height / 2 + offsetY,
  )
}

async function placeToolbarNote(ariaLabel, offsetX = 0) {
  const beforeIds = await page.evaluate(() => Object.keys(window.__canvasStore().shapes))
  await activateMarkTool(page, ariaLabel)
  await page.waitForTimeout(80)
  await clickPlacementPoint(offsetX, 170)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(80)
  return page.evaluate((prior) => {
    const shapes = Object.values(window.__canvasStore().shapes)
    const note = shapes.find(s => s.type === 'note' && !prior.includes(s.id))
    return note ? { id: note.id, w: note.w, h: note.h, variant: note.props?.variant } : null
  }, beforeIds)
}

async function typeIntoNote(id, text) {
  await page.evaluate((shapeId) => {
    const store = window.__canvasStore()
    store.setSelection([shapeId])
    store.setEditingId(shapeId)
  }, id)
  await page.waitForSelector(`.nce-shape[data-id="${id}"] .ProseMirror`, { timeout: 5000 })
  const pm = page.locator(`.nce-shape[data-id="${id}"] .ProseMirror`)
  await pm.click()
  await page.keyboard.type(text, { delay: 15 })
  // Let rAF auto-grow flush.
  await page.waitForTimeout(80)
}

async function stopEditing() {
  await page.evaluate(() => window.__canvasStore().setEditingId(null))
  await page.waitForTimeout(120)
}

test('manually resized 250px-wide note keeps 250 after typing', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'hog-manual-250',
      type: 'note',
      x: 200,
      y: 140,
      w: 250,
      h: 200,
      props: {
        content: '',
        variant: 'sticky',
        color: 'yellow',
        fontSize: 36,
        fontFamily: 'serif',
        textAlign: 'center',
      },
    })
  })
  await typeIntoNote('hog-manual-250', LONG)
  await stopEditing()
  const after = await page.evaluate(() => {
    const s = window.__canvasStore().shapes['hog-manual-250']
    return { w: s.w, h: s.h, content: s.props.content }
  })
  expect(after.w).toBe(250)
  expect(after.h).toBeGreaterThan(200)
  expect(after.content).toContain('cost-avoidance')
})

test('typing into a note grows height; one undo restores text and height', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'hog-typed-grow',
      type: 'note',
      x: 200,
      y: 140,
      w: 240,
      h: 240,
      props: {
        content: '',
        variant: 'sticky',
        color: 'yellow',
        fontSize: 36,
        fontFamily: 'serif',
        textAlign: 'center',
      },
    })
  })
  const beforeH = 240
  await typeIntoNote('hog-typed-grow', LONG)
  await stopEditing()
  const grown = await page.evaluate(() => {
    const s = window.__canvasStore().shapes['hog-typed-grow']
    return { w: s.w, h: s.h, content: s.props.content }
  })
  expect(grown.w).toBe(240)
  expect(grown.h).toBeGreaterThan(beforeH)
  expect(grown.content.length).toBeGreaterThan(10)

  await page.keyboard.press('ControlOrMeta+z')
  await page.waitForTimeout(100)
  const undone = await page.evaluate(() => {
    const s = window.__canvasStore().shapes['hog-typed-grow']
    return { w: s.w, h: s.h, content: s.props.content }
  })
  expect(undone.content).toBe('')
  expect(undone.h).toBe(beforeH)
  expect(undone.w).toBe(240)
})

test('deleting text does not shrink a grown note', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'hog-no-shrink',
      type: 'note',
      x: 200,
      y: 140,
      w: 240,
      h: 240,
      props: {
        content: '',
        variant: 'sticky',
        color: 'yellow',
        fontSize: 36,
        fontFamily: 'serif',
        textAlign: 'center',
      },
    })
  })
  await typeIntoNote('hog-no-shrink', LONG)
  await page.waitForTimeout(80)
  const grownH = await page.evaluate(() => window.__canvasStore().shapes['hog-no-shrink'].h)
  expect(grownH).toBeGreaterThan(240)

  // Replace all content with a short label (select-all + type). Grow-only must
  // keep the taller box even though the copy no longer needs it.
  const pm = page.locator('.nce-shape[data-id="hog-no-shrink"] .ProseMirror')
  await pm.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Hi', { delay: 20 })
  await page.waitForTimeout(100)
  await stopEditing()
  const after = await page.evaluate(() => {
    const s = window.__canvasStore().shapes['hog-no-shrink']
    return { w: s.w, h: s.h, content: s.props.content }
  })
  expect(after.content.trim()).toBe('Hi')
  expect(after.h).toBe(grownH)
  expect(after.w).toBe(240)
})

test('toolbar notes land on the shared sticky and card default sizes', async () => {
  await resetCanvas()
  const stickyUi = await placeToolbarNote('Sticky', -80)
  expect(stickyUi).toEqual(expect.objectContaining({ ...NOTE_SIZE_DEFAULTS.sticky, variant: 'sticky' }))

  await resetCanvas()
  const cardUi = await placeToolbarNote('Card', 40)
  expect(cardUi).toEqual(expect.objectContaining({ ...NOTE_SIZE_DEFAULTS.card, variant: 'card' }))
})

test('toolbar text lands on the grid at the shared default width', async () => {
  await resetCanvas()
  await activateMarkTool(page, 'Text')
  await page.waitForTimeout(80)
  await clickPlacementPoint(-120, 120)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(80)

  // Width is the grid-relevant axis; a text block auto-fits its own height, so
  // the 40px default is only a starting box and does not survive to the store.
  const textUi = await page.evaluate(() => {
    const s = Object.values(window.__canvasStore().shapes).find(x => x.type === 'text')
    return s ? { w: s.w, h: s.h } : null
  })
  expect(textUi.w).toBe(PLAIN_BOX_SIZE_DEFAULTS.text.w)
  expect(textUi.w % 80).toBe(0)
})

test('manual height resize locks auto-grow so typing does not steal the size', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'hog-lock-resize',
      type: 'note',
      x: 200,
      y: 140,
      w: 240,
      h: 240,
      props: {
        content: 'Short',
        variant: 'sticky',
        color: 'yellow',
        fontSize: 36,
        fontFamily: 'serif',
        textAlign: 'center',
      },
    })
    store.setSelection(['hog-lock-resize'])
  })
  await page.waitForTimeout(80)

  // Drag the south midpoint handle up to shrink the sticky (user asserting control).
  // Handles are SVG circles with cursor `{anchor}-resize` (no BEM class on the node).
  const south = await page.evaluate(() => {
    const circles = Array.from(document.querySelectorAll('svg circle'))
    const hit = circles.find((c) => (c.style.cursor || '') === 's-resize')
    if (!hit) return null
    const r = hit.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  expect(south).toBeTruthy()
  await page.mouse.move(south.x, south.y)
  await page.mouse.down()
  await page.mouse.move(south.x, south.y - 80, { steps: 10 })
  await page.mouse.up()
  await page.waitForTimeout(120)

  const locked = await page.evaluate(() => {
    const s = window.__canvasStore().shapes['hog-lock-resize']
    return { h: s.h, fixedHeight: s.props?.fixedHeight === true }
  })
  expect(locked.fixedHeight).toBe(true)
  expect(locked.h).toBeLessThan(240)
  const lockedH = locked.h

  await typeIntoNote('hog-lock-resize', ' more words that used to force a tall empty tower')
  await stopEditing()
  const after = await page.evaluate(() => {
    const s = window.__canvasStore().shapes['hog-lock-resize']
    return { h: s.h, fixedHeight: s.props?.fixedHeight === true, content: s.props.content }
  })
  expect(after.fixedHeight).toBe(true)
  expect(after.h).toBe(lockedH)
  expect(after.content.length).toBeGreaterThan(10)
})

test('undo after height resize restores auto-grow', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'hog-lock-undo',
      type: 'note',
      x: 200,
      y: 140,
      w: 240,
      h: 240,
      props: {
        content: 'Short',
        variant: 'sticky',
        color: 'yellow',
        fontSize: 36,
        fontFamily: 'serif',
        textAlign: 'center',
      },
    })
    store.setSelection(['hog-lock-undo'])
  })
  await page.waitForTimeout(80)

  const south = await page.evaluate(() => {
    const circles = Array.from(document.querySelectorAll('svg circle'))
    const hit = circles.find((c) => (c.style.cursor || '') === 's-resize')
    if (!hit) return null
    const r = hit.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  expect(south).toBeTruthy()
  await page.mouse.move(south.x, south.y)
  await page.mouse.down()
  await page.mouse.move(south.x, south.y - 80, { steps: 10 })
  await page.mouse.up()
  await page.waitForTimeout(120)

  const locked = await page.evaluate(() => {
    const s = window.__canvasStore().shapes['hog-lock-undo']
    return { h: s.h, fixedHeight: s.props?.fixedHeight === true }
  })
  expect(locked.fixedHeight).toBe(true)
  expect(locked.h).toBeLessThan(240)

  await page.keyboard.press('ControlOrMeta+z')
  await page.waitForTimeout(100)
  const undone = await page.evaluate(() => {
    const s = window.__canvasStore().shapes['hog-lock-undo']
    return { h: s.h, fixedHeight: s.props?.fixedHeight === true }
  })
  expect(undone.fixedHeight).toBe(false)
  expect(undone.h).toBe(240)

  await typeIntoNote('hog-lock-undo', LONG)
  await stopEditing()
  const after = await page.evaluate(() => {
    const s = window.__canvasStore().shapes['hog-lock-undo']
    return { h: s.h, fixedHeight: s.props?.fixedHeight === true }
  })
  expect(after.fixedHeight).toBe(false)
  expect(after.h).toBeGreaterThan(240)
})

test('existing board shapes are not resized by new defaults', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'hog-legacy-200',
      type: 'note',
      x: 100,
      y: 100,
      w: 200,
      h: 200,
      props: { content: 'legacy', variant: 'sticky', color: 'yellow', fontSize: 36 },
    })
  })
  // Trigger a store read / re-render cycle (new defaults must not touch it).
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.updateShape('hog-legacy-200', {
      props: { content: 'legacy still' },
    })
  })
  await page.waitForTimeout(50)
  const legacy = await page.evaluate(() => {
    const s = window.__canvasStore().shapes['hog-legacy-200']
    return { w: s.w, h: s.h }
  })
  expect(legacy).toEqual({ w: 200, h: 200 })
})
