/**
 * Native canvas — core idea import (hidden invoke + document + meta)
 *
 * Route: /canvas-bench (DEV). Toolbar no longer shows Core idea; tests
 * dispatch `a6:import-core-idea` the same way Em can.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'

test.describe.configure({ mode: 'serial' })

let page

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_PATH)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.waitForTimeout(400)
})

test.afterAll(async () => {
  await page.close()
})

async function resetCanvas() {
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
  await page.waitForTimeout(300)
}

async function countCoreIdeaShapes() {
  return page.evaluate(() => {
    const shapes = window.__canvasStore?.()?.shapes ?? {}
    return Object.values(shapes).filter(
      (s) => s.type === 'document' && s.meta?.coreIdea === true && s.props?.title === 'Core idea'
    ).length
  })
}

test('Hidden Core idea event with text adds a tagged document', async () => {
  await resetCanvas()
  const before = await countCoreIdeaShapes()

  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('a6:import-core-idea', {
      detail: {
        text: 'Hypothesis: em-native boards need a single north-star seed per surface.',
        notifyEm: false,
      },
    }))
  })

  await expect
    .poll(async () => countCoreIdeaShapes(), { timeout: 8000 })
    .toBe(before + 1)
})

test('Hidden Core idea event without text opens the paste modal', async () => {
  await resetCanvas()

  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('a6:import-core-idea'))
  })
  await expect(page.getByTestId('native-core-idea-modal')).toBeVisible()

  await page.getByTestId('native-core-idea-textarea').fill(
    'A second seed pasted through the hidden modal.'
  )
  await page.getByTestId('native-core-idea-submit').click()

  await expect(page.getByTestId('native-core-idea-modal')).toBeHidden()
  await expect.poll(async () => countCoreIdeaShapes(), { timeout: 8000 }).toBeGreaterThan(0)
})
