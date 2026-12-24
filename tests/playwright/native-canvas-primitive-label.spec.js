/**
 * Native Canvas — primitive inline label tests.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const PRIMITIVE_ID = 'label-primitive-circle'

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

async function primitiveLabel() {
  return page.evaluate((id) => {
    const shape = window.__canvasStore().shapes[id]
    return shape?.props?.label ?? null
  }, PRIMITIVE_ID)
}

test('double-click primitive enters label edit and saves text', async () => {
  test.setTimeout(30000)
  await resetCanvas()

  await page.evaluate(({ id }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'primitive',
      x: 520,
      y: 620,
      w: 96,
      h: 96,
      props: {
        geo: 'ellipse',
        fill: '#6E9AC9',
        stroke: 'none',
        label: '',
      },
    })
    store.setSelection([id])
  }, { id: PRIMITIVE_ID })

  await page.evaluate(({ id }) => {
    const el = document.querySelector(`.nce-shape[data-id="${id}"]`)
    el?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }))
  }, { id: PRIMITIVE_ID })
  await page.waitForSelector('.nce-primitive__label-input')

  await page.locator('.nce-primitive__label-input').fill('3')
  await page.keyboard.press('Enter')

  await expect.poll(primitiveLabel).toBe('3')
  await expect(page.locator('.nce-primitive__label')).toHaveText('3')
})

test('real double-click on primitive body enters label edit', async () => {
  await resetCanvas()

  await page.evaluate(({ id }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'primitive',
      x: 400,
      y: 620,
      w: 96,
      h: 96,
      props: {
        geo: 'ellipse',
        fill: '#6E9AC9',
        stroke: 'none',
        label: '',
      },
    })
    store.setCurrentTool('select')
    store.setSelection([id])
  }, { id: PRIMITIVE_ID })

  const hitSurface = page.locator(`.nce-shape[data-id="${PRIMITIVE_ID}"] .nce-primitive__hit-surface`)
  await expect(hitSurface).toBeVisible()
  await hitSurface.dblclick({ position: { x: 48, y: 48 } })
  await expect(page.locator('.nce-primitive__label-input')).toBeVisible({ timeout: 5000 })
})

test('Enter on selected primitive starts label edit', async () => {
  await resetCanvas()

  await page.evaluate(({ id }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'primitive',
      x: 640,
      y: 620,
      w: 120,
      h: 80,
      props: {
        geo: 'rectangle',
        fill: '#F5CA49',
        stroke: 'none',
        label: '',
      },
    })
    store.setSelection([id])
  }, { id: PRIMITIVE_ID })

  await page.locator('.nce-root').focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('.nce-primitive__label-input')
  await page.locator('.nce-primitive__label-input').fill('A')
  await page.keyboard.press('Enter')

  await expect.poll(primitiveLabel).toBe('A')
})

test('clicking away commits primitive label without Enter', async () => {
  await resetCanvas()

  await page.evaluate(({ id }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'primitive',
      x: 640,
      y: 620,
      w: 120,
      h: 80,
      props: {
        geo: 'diamond',
        fill: '#7BB3D6',
        stroke: 'none',
        label: '',
      },
    })
    store.setSelection([id])
  }, { id: PRIMITIVE_ID })

  await page.locator('.nce-root').focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('.nce-primitive__label-input')
  await page.locator('.nce-primitive__label-input').fill('2')

  const rootBox = await page.locator('.nce-root').boundingBox()
  expect(rootBox).toBeTruthy()
  await page.mouse.click(rootBox.x + rootBox.width - 80, rootBox.y + 80)

  await expect.poll(primitiveLabel).toBe('2')
  await expect(page.locator(`.nce-shape[data-id="${PRIMITIVE_ID}"] .nce-primitive__label`)).toHaveText('2')
})

test('multi-word label shrinks while editing to match the committed size', async () => {
  await resetCanvas()

  await page.evaluate(({ id }) => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id,
      type: 'primitive',
      x: 200,
      y: 200,
      w: 100,
      h: 100,
      props: {
        geo: 'ellipse',
        fill: '#6E9AC9',
        stroke: 'none',
        label: '',
      },
    })
    store.setSelection([id])
  }, { id: PRIMITIVE_ID })

  await page.evaluate(({ id }) => {
    document.querySelector(`.nce-shape[data-id="${id}"]`)
      ?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }))
  }, { id: PRIMITIVE_ID })

  const editor = page.locator('.nce-primitive__label-input')
  await expect(editor).toBeVisible()
  await editor.fill('Hello World Today')

  const editSize = Number(await editor.getAttribute('data-font-size'))
  expect(editSize).toBeGreaterThan(10)
  expect(editSize).toBeLessThan(34)

  await page.keyboard.press('Enter')
  await expect.poll(primitiveLabel).toBe('Hello World Today')

  const display = page.locator(`.nce-shape[data-id="${PRIMITIVE_ID}"] .nce-primitive__label`)
  await expect(display).toHaveText('Hello World Today')
  const displaySize = Number(await display.getAttribute('data-font-size'))
  expect(displaySize).toBe(editSize)
})

test('arrow keys do not nudge primitive while editing label', async () => {
  test.setTimeout(15000)
  await resetCanvas()

  await page.evaluate(({ id }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'primitive',
      x: 760,
      y: 620,
      w: 96,
      h: 96,
      props: {
        geo: 'ellipse',
        fill: '#6E9AC9',
        stroke: 'none',
        label: '1',
      },
    })
    store.setSelection([id])
  }, { id: PRIMITIVE_ID })

  await page.evaluate(({ id }) => {
    document.querySelector(`.nce-shape[data-id="${id}"]`)
      ?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }))
  }, { id: PRIMITIVE_ID })

  await page.waitForSelector('.nce-primitive__label-input')
  const before = await page.evaluate((id) => {
    const s = window.__canvasStore().shapes[id]
    return { x: s.x, y: s.y }
  }, PRIMITIVE_ID)

  await page.locator('.nce-primitive__label-input').focus()
  await page.keyboard.press('ArrowRight')

  const after = await page.evaluate((id) => {
    const s = window.__canvasStore().shapes[id]
    return { x: s.x, y: s.y }
  }, PRIMITIVE_ID)

  expect(after).toEqual(before)
})
