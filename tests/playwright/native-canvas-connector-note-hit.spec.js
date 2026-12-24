/**
 * A selected connector's handles must not eat a click that lands on a note.
 *
 * At zoom 0.57 the old handle was about 34 screen pixels. Two large notes with
 * a short gutter (Amanda's board) lost the near edge of each note to the arrow
 * that joined them. The note's own box is exact: 8px inside an edge, with no
 * arrow selected, already hits that note.
 *
 * Target: /canvas-bench.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const ZOOM = 0.57

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForSelector('.nce-shape[data-id="bench-note-yellow"]', { timeout: 20000 })
})

test.afterAll(async () => { await page.close() })

async function placePair({ withArrow }) {
  await page.evaluate(({ withArrow, zoom }) => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setEditingId(null)
    store.clearSelection()
    store.setCamera({ x: 40, y: 20, z: zoom })
    const w = 914
    const h = 280
    const gutter = 90
    store.addShape({
      id: 'left-note', type: 'note', x: 80, y: 80, w, h,
      props: { content: 'Left note', variant: 'card', color: '#FFFFFF', fontSize: 16, fixedHeight: true },
    })
    store.addShape({
      id: 'right-note', type: 'note', x: 80 + w + gutter, y: 80, w, h,
      props: { content: 'Right note', variant: 'card', color: '#FFFFFF', fontSize: 16, fixedHeight: true },
    })
    if (withArrow) {
      store.addShape({
        id: 'join', type: 'arrow', x: 0, y: 0, w: 10, h: 10,
        props: {
          startBinding: { shapeId: 'left-note', anchor: { side: 'e', t: 0.5 } },
          endBinding: { shapeId: 'right-note', anchor: { side: 'w', t: 0.5 } },
          routing: 'direct',
          strokeWidth: 2,
        },
      })
    }
  }, { withArrow, zoom: ZOOM })
  await page.waitForTimeout(80)
}

async function box(id) {
  return page.locator(`.nce-shape[data-id="${id}"]`).boundingBox()
}

async function selected() {
  return page.evaluate(() => [...window.__canvasStore().selectedIds].sort())
}

test('two large notes at zoom 0.57: the near edge hits that note', async () => {
  await placePair({ withArrow: false })
  const left = await box('left-note')
  const right = await box('right-note')
  await page.mouse.click(left.x + left.width - 8, left.y + left.height / 2)
  await page.waitForTimeout(40)
  expect(await selected()).toEqual(['left-note'])
  await page.mouse.click(right.x + 8, right.y + right.height / 2)
  await page.waitForTimeout(40)
  expect(await selected()).toEqual(['right-note'])
})

test('shift-click adds the second note and does not zoom', async () => {
  await placePair({ withArrow: false })
  const left = await box('left-note')
  const right = await box('right-note')
  const z0 = await page.evaluate(() => window.__canvasStore().camera.z)
  await page.mouse.click(left.x + 40, left.y + 40)
  await page.keyboard.down('Shift')
  await page.mouse.click(right.x + right.width / 2, right.y + 50)
  await page.keyboard.up('Shift')
  await page.waitForTimeout(40)
  expect(await selected()).toEqual(['left-note', 'right-note'])
  const z = await page.evaluate(() => window.__canvasStore().camera.z)
  expect(z).toBeCloseTo(z0, 2)
})

test('double-click the note edits it instead of zooming the camera', async () => {
  await placePair({ withArrow: false })
  const right = await box('right-note')
  const z0 = await page.evaluate(() => window.__canvasStore().camera.z)
  await page.mouse.dblclick(right.x + right.width * 0.5, right.y + 48)
  await page.waitForTimeout(120)
  const state = await page.evaluate(() => {
    const s = window.__canvasStore()
    return { editing: s.editingId, z: s.camera.z }
  })
  expect(state.editing).toBe('right-note')
  expect(state.z).toBeCloseTo(z0, 2)
})

test('a selected arrow does not take a click 16px inside the note it touches', async () => {
  await placePair({ withArrow: true })
  const left = await box('left-note')
  await page.evaluate(() => window.__canvasStore().setSelection(['join']))
  await page.waitForTimeout(40)
  await page.mouse.click(left.x + left.width - 16, left.y + left.height / 2)
  await page.waitForTimeout(60)
  expect(await selected()).toEqual(['left-note'])
  const z = await page.evaluate(() => window.__canvasStore().camera.z)
  expect(z).toBeCloseTo(ZOOM, 2)
})
