/**
 * Native Canvas — arrow-key nudge tests.
 *
 * Uses the DEV-only /canvas-bench route with a shared page.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const NOTE_SHAPE_ID = 'nudge-note-shape'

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

async function notePosition() {
  return page.evaluate((id) => {
    const shape = window.__canvasStore().shapes[id]
    return shape ? { x: shape.x, y: shape.y } : null
  }, NOTE_SHAPE_ID)
}

test('arrow keys nudge selected shape and undo restores position', async () => {
  await resetCanvas()

  await page.evaluate(({ id }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'note',
      x: 300,
      y: 300,
      w: 280,
      h: 200,
      props: {
        content: 'Nudge me',
        color: '#F5CA49',
        variant: 'card',
      },
    })
    store.setSelection([id])
  }, { id: NOTE_SHAPE_ID })

  await expect.poll(notePosition).toEqual({ x: 300, y: 300 })

  await page.locator('.nce-root').focus()
  await page.keyboard.press('ArrowRight')

  await expect.poll(notePosition).toEqual({ x: 301, y: 300 })

  await page.keyboard.press('Control+Z')
  await expect.poll(notePosition).toEqual({ x: 300, y: 300 })
})

test('shift+arrow nudges selected shape 10px', async () => {
  await resetCanvas()

  await page.evaluate(({ id }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'note',
      x: 400,
      y: 400,
      w: 280,
      h: 200,
      props: {
        content: 'Big nudge',
        color: '#F5CA49',
        variant: 'card',
      },
    })
    store.setSelection([id])
  }, { id: NOTE_SHAPE_ID })

  await page.locator('.nce-root').focus()
  await page.keyboard.press('Shift+ArrowLeft')

  await expect.poll(notePosition).toEqual({ x: 390, y: 400 })
})

test('arrow keys do not nudge while editing text', async () => {
  await resetCanvas()

  await page.evaluate(({ id }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'note',
      x: 500,
      y: 500,
      w: 280,
      h: 200,
      props: {
        content: 'Editing',
        color: '#F5CA49',
        variant: 'card',
      },
    })
    store.setSelection([id])
    store.setEditingId(id)
  }, { id: NOTE_SHAPE_ID })

  await page.locator('.nce-root').focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowDown')

  await expect.poll(notePosition).toEqual({ x: 500, y: 500 })
})
