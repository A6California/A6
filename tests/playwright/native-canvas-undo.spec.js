/**
 * Native Canvas — undo/redo regression tests.
 *
 * Uses the DEV-only /canvas-bench route with a shared page.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const TEXT_SHAPE_ID = 'undo-text-shape'
const TEXT_CONTENT = 'Undo should restore this text shape'
const PASTED_TEXT_CONTENT = 'Undo should restore a pasted text shape'
const PLAIN_TEXT_CONTENT = 'Undo should restore plain clipboard text'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
}

async function textShapeSnapshot() {
  return page.evaluate((id) => {
    const shape = window.__canvasStore().shapes[id]
    return shape
      ? { id: shape.id, type: shape.type, content: shape.props?.content }
      : null
  }, TEXT_SHAPE_ID)
}

async function textShapeIdsWithContent(content) {
  return page.evaluate((text) => {
    return Object.values(window.__canvasStore().shapes)
      .filter(shape => shape.type === 'text' && shape.props?.content === text)
      .map(shape => shape.id)
      .sort()
  }, content)
}

test('keyboard delete of a text shape can be undone', async () => {
  await resetCanvas()

  await page.evaluate(({ id, content }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'text',
      x: 220,
      y: 180,
      w: 320,
      h: 48,
      props: {
        content,
        fontSize: 18,
        color: 'rgba(0,0,0,0.85)',
        fontFamily: 'sans',
        textAlign: 'left',
      },
    })
    store.setSelection([id])
  }, { id: TEXT_SHAPE_ID, content: TEXT_CONTENT })

  await expect.poll(textShapeSnapshot).toEqual({
    id: TEXT_SHAPE_ID,
    type: 'text',
    content: TEXT_CONTENT,
  })

  await page.keyboard.press('Delete')

  await expect.poll(textShapeSnapshot).toBeNull()

  await page.keyboard.press('Control+Z')

  await expect.poll(textShapeSnapshot).toEqual({
    id: TEXT_SHAPE_ID,
    type: 'text',
    content: TEXT_CONTENT,
  })
})

test('keyboard delete of a copied and pasted text shape can be undone', async () => {
  await resetCanvas()

  await page.evaluate((content) => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'undo-copy-source-text',
      type: 'text',
      x: 220,
      y: 180,
      w: 320,
      h: 48,
      props: {
        content,
        fontSize: 18,
        color: 'rgba(0,0,0,0.85)',
        fontFamily: 'sans',
        textAlign: 'left',
      },
    })
    store.setSelection(['undo-copy-source-text'])
  }, PASTED_TEXT_CONTENT)

  await page.keyboard.press('Control+C')
  await page.keyboard.press('Control+V')
  await page.waitForTimeout(300)

  await expect.poll(() => textShapeIdsWithContent(PASTED_TEXT_CONTENT)).toHaveLength(2)

  const pastedId = await page.evaluate((sourceId) => {
    return [...window.__canvasStore().selectedIds].find(id => id !== sourceId)
  }, 'undo-copy-source-text')
  expect(pastedId).toBeTruthy()

  await page.keyboard.press('Delete')

  await expect.poll(() => textShapeIdsWithContent(PASTED_TEXT_CONTENT)).toHaveLength(1)

  await page.keyboard.press('Control+Z')

  await expect.poll(() => textShapeIdsWithContent(PASTED_TEXT_CONTENT)).toHaveLength(2)
})

test('keyboard delete of a plain-text clipboard paste can be undone', async () => {
  await resetCanvas()

  await page.evaluate((content) => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        read: async () => [{
          types: ['text/plain'],
          getType: async () => new Blob([content], { type: 'text/plain' }),
        }],
        readText: async () => content,
        writeText: async () => {},
      },
    })
  }, PLAIN_TEXT_CONTENT)

  await page.keyboard.press('Control+V')
  await page.waitForTimeout(300)

  await expect.poll(() => textShapeIdsWithContent(PLAIN_TEXT_CONTENT)).toHaveLength(1)

  await page.keyboard.press('Delete')

  await expect.poll(() => textShapeIdsWithContent(PLAIN_TEXT_CONTENT)).toHaveLength(0)

  await page.keyboard.press('Control+Z')

  await expect.poll(() => textShapeIdsWithContent(PLAIN_TEXT_CONTENT)).toHaveLength(1)
})

test('pixel eraser across one stroke can be undone without duplicate fragments', async () => {
  await resetCanvas()

  const STROKE_ID = 'undo-pixel-eraser-stroke'
  await page.evaluate((id) => {
    window.__canvasStore().addShape({
      id,
      type: 'draw',
      x: 500,
      y: 600,
      w: 200,
      h: 10,
      props: {
        tool: 'draw',
        color: '#1a1a1a',
        size: 4,
        opacity: 0.88,
        points: [
          { x: 0, y: 5, pressure: 0.5 },
          { x: 20, y: 5, pressure: 0.5 },
          { x: 40, y: 5, pressure: 0.5 },
          { x: 80, y: 5, pressure: 0.5 },
          { x: 120, y: 5, pressure: 0.5 },
          { x: 160, y: 5, pressure: 0.5 },
          { x: 200, y: 5, pressure: 0.5 },
        ],
      },
    })
  }, STROKE_ID)

  const beforeErase = await page.evaluate((id) => {
    const shape = window.__canvasStore().shapes[id]
    return shape?.props?.points?.length ?? 0
  }, STROKE_ID)
  expect(beforeErase).toBe(7)

  await page.click('[data-testid="native-toolbar-ink-chevron"]')
  await page.click('[data-testid="native-toolbar-ink-menu-eraser"]')
  await page.keyboard.press('Escape')

  const erasePath = await page.evaluate(() => {
    const root = document.querySelector('.nce-root')
    const rect = root.getBoundingClientRect()
    const { camera } = window.__canvasStore()
    const toScreen = (pageX, pageY) => ({
      x: rect.left + (pageX + camera.x) * camera.z,
      y: rect.top + (pageY + camera.y) * camera.z,
    })
    return {
      start: toScreen(560, 605),
      end: toScreen(640, 605),
    }
  })

  await page.mouse.move(erasePath.start.x, erasePath.start.y)
  await page.mouse.down()
  await page.mouse.move(erasePath.end.x, erasePath.end.y, { steps: 12 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const afterErase = await page.evaluate((id) => !window.__canvasStore().shapes[id])
  expect(afterErase).toBe(true)

  await page.keyboard.press('Control+Z')
  await page.waitForTimeout(200)

  const afterUndo = await page.evaluate((id) => {
    const shape = window.__canvasStore().shapes[id]
    return shape?.props?.points?.length ?? 0
  }, STROKE_ID)
  expect(afterUndo).toBe(beforeErase)
})
