/**
 * A closer look at handwriting: glance target `area`.
 *
 * 24 December: a long journal entry written with the pen (373 strokes in a
 * tall column) was too small to read in Em's glance at the view, and she had
 * no way to ask for a closer picture. Now the view glance says where the
 * writing is, and that box is the next call.
 *
 * The turn's glance logic (server/agent-v2/memory/boardGlance.js) runs here as
 * in Em's turn and draws through the browser's real glance renderer.
 */
import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { proofPath } from './helpers/proof.js'
import { penWriting } from './helpers/pen-writing.js'
import { createGlanceTurn, EXTRA_IMAGES, GLANCE_IMAGE } from '../../server/agent-v2/memory/boardGlance.js'
import { buildBoardIndex } from '../../shared/boardIndex.js'
import { buildStoreState } from '../../src/runtime/store-state.js'

const ENTRY = [
  'today i woke up before the sun', 'and walked down to the water', 'the harbor was still and grey',
  'a man was mending his nets', 'he told me about the winter', 'when the ice came all the way in',
  'i thought about my father', 'and how he never liked the cold', 'later i had coffee and bread',
  'and read the letter again', 'it is shorter than i remember', 'but it still makes me smile',
  'work was slow in the afternoon', 'i drew three small plans', 'and threw two of them away',
  'the one i kept is simple', 'one long room with a low roof', 'and a window to the south',
  'i want to show it to anna', 'she will know what is wrong', 'dinner was soup and rye bread',
  'we talked about the summer', 'and the boat we did not buy', 'i am glad we did not buy it',
  'now the house is still', 'and i can hear the rain', 'tomorrow i will start early',
  'and draw the roof once more', 'then i will call my mother', 'good night',
]
const COLUMN = { x: 2700, y: 400 }

/** A board seen at 25% zoom: the whole of it in one view, the writing a small column in it. */
async function openJournal(page) {
  await page.addInitScript(() => localStorage.setItem('a6:use-native-canvas', 'true'))
  await page.goto('/canvas-bench?test=1')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  const strokes = penWriting(ENTRY, COLUMN)
  await page.evaluate((ink) => {
    const store = window.__canvasStore()
    for (const id of Object.keys(store.shapes)) store.deleteShape(id)
    store.addShape({ id: 'plan', type: 'note', x: 400, y: 200, w: 320, h: 240, props: { content: 'Thursday: call the builder', color: 'yellow', variant: 'sticky' } })
    store.addShape({ id: 'list', type: 'note', x: 1100, y: 1500, w: 320, h: 240, props: { content: 'Bread, soup, coffee', color: 'blue', variant: 'sticky' } })
    for (const stroke of ink) store.addShape(stroke)
    store.setSelection([])
    store.setCamera({ x: 0, y: 0, z: 0.25 })
  }, strokes)
  await expect.poll(() => page.evaluate(() => Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'draw').length)).toBe(strokes.length)
  await expect.poll(() => page.locator('.nce-shape[data-id="plan"]').count()).toBe(1)
  return strokes
}

/** Em's glance turn on the open board; `drawn` keeps each picture with its plan. */
async function glanceTurn(page) {
  const { shapes, viewport } = await page.evaluate(() => {
    const store = window.__canvasStore()
    const view = store.getViewport()
    return { shapes: Object.values(store.shapes), viewport: { x: view.x, y: view.y, width: view.w, height: view.h } }
  })
  const drawn = []
  const render = async (plan) => {
    const image = await page.evaluate(async (p) => {
      const { drawGlanceForRuntime } = await import('/src/services/glancePrerender.js')
      return drawGlanceForRuntime(p)
    }, plan)
    drawn.push({ plan, dataUrl: image.dataUrl })
    return image
  }
  const turn = createGlanceTurn({ enabled: true, current: buildBoardIndex(buildStoreState({ shapes })), viewport, render })
  return { turn, drawn }
}

/** How tall and wide the ink inside a board box really is in a picture, px, read from its pixels. */
function inkExtent(page, { plan, dataUrl }, box) {
  return page.evaluate(async ({ plan, dataUrl, box }) => {
    const img = new Image()
    img.src = dataUrl
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.width
    canvas.height = img.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const at = (v, from) => Math.round((v - from) * plan.scale)
    const x0 = Math.max(0, at(box.x, plan.crop.x))
    const y0 = Math.max(0, at(box.y, plan.crop.y))
    const w = at(box.x + box.w, plan.crop.x) - x0
    const h = at(box.y + box.h, plan.crop.y) - y0
    const { data } = ctx.getImageData(x0, y0, w, h)
    const xs = []
    const ys = []
    for (let i = 0; i < data.length; i += 4) {
      // Transparent = outside the picture.
      if (data[i + 3] < 255 || data[i] > 200) continue
      xs.push((i / 4) % w)
      ys.push(Math.floor(i / 4 / w))
    }
    if (!xs.length) return { w: 0, h: 0 }
    const span = (list) => list.reduce((m, v) => Math.max(m, v), 0) - list.reduce((m, v) => Math.min(m, v), Infinity) + 1
    return { w: span(xs), h: span(ys) }
  }, { plan, dataUrl, box })
}

async function savePng(page, dataUrl, name) {
  const png = await page.evaluate(async (url) => {
    const img = new Image()
    img.src = url
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.width
    canvas.height = img.height
    canvas.getContext('2d').drawImage(img, 0, 0)
    return canvas.toDataURL('image/png')
  }, dataUrl)
  await writeFile(proofPath(name), Buffer.from(png.split(',')[1], 'base64'))
}

test('the view glance says where the handwriting is, and a glance at that area makes it readable', async ({ page }) => {
  const strokes = await openJournal(page)
  const { turn, drawn } = await glanceTurn(page)

  const view = await turn.tool({ target: 'view' })
  expect(view.ok).toBe(true)
  const line = view.key.match(new RegExp(`Ink: ${strokes.length} pen strokes in area (\\{.*?\\}); target area shows them ([\\d.]+)× larger`))
  expect(line).toBeTruthy()
  const area = JSON.parse(line[1])

  // The box goes straight into the next call. The tall column comes back as two pictures, one look.
  const close = await turn.tool({ target: 'area', area })
  expect(close.ok).toBe(true)
  expect(close[GLANCE_IMAGE].dataUrl).toBe(drawn[1].dataUrl)
  expect(close[EXTRA_IMAGES].map((image) => image.dataUrl)).toEqual([drawn[2].dataUrl])
  expect(turn.counts()).toMatchObject({ tool: 2, refused: 0, failed: 0 })
  expect(new Set(drawn.slice(1).flatMap(({ plan }) => plan.shapeIds)).size).toBe(strokes.length)

  // The first and last lines, measured in the pixels of each picture.
  const lineBox = (i) => ({ x: COLUMN.x - 6, y: COLUMN.y + i * 40 - 6, w: 440, h: 38 })
  for (const [i, part] of [[0, drawn[1]], [ENTRY.length - 1, drawn[2]]]) {
    const small = await inkExtent(page, drawn[0], lineBox(i))
    const large = await inkExtent(page, part, lineBox(i))
    expect(small.w).toBeGreaterThan(0)
    expect(large.w / small.w).toBeGreaterThan(5)
    expect(large.h / small.h).toBeGreaterThan(5)
    console.log(`line ${i + 1}: ${small.w}×${small.h}px in the view glance, ${large.w}×${large.h}px in the closer look`)
  }

  await savePng(page, drawn[0].dataUrl, 'em-glance-closer-look-view.png')
  await savePng(page, drawn[1].dataUrl, 'em-glance-closer-look-part-1.png')
  await savePng(page, drawn[2].dataUrl, 'em-glance-closer-look-part-2.png')
  console.log(view.key, '\n---\n', close.key)
})

test('a smaller box is drawn larger still, with the notes inside it tagged', async ({ page }) => {
  await openJournal(page)
  const { turn, drawn } = await glanceTurn(page)
  const lines = await turn.tool({ target: 'area', area: { x: COLUMN.x, y: COLUMN.y, w: 440, h: 120 } })
  expect(lines.ok).toBe(true)
  expect(drawn).toHaveLength(1)
  expect(drawn[0].plan.scale).toBeGreaterThan(2)
  const extent = await inkExtent(page, drawn[0], { x: COLUMN.x - 6, y: COLUMN.y - 6, w: 440, h: 38 })
  expect(extent.h).toBeGreaterThan(40)

  const noted = await turn.tool({ target: 'area', area: { x: 400, y: 200, w: 320, h: 240 } })
  expect(noted.key).toMatch(/1 = note "Thursday: call the builder".* — id plan/)
})
