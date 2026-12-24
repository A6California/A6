/**
 * Em / style plain content rewrites must refresh the sticky face.
 * Rich notes prefer htmlContent for display; a content-only style update must
 * clear that mirror so Done matches what the designer sees (no Undo).
 *
 * Local /canvas-bench does not expose window.__executeEmAction. These tests
 * apply the same store contract the executor uses: content rewrite + htmlContent: ''.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const STICKY_ID = 'sticky-face-sync-proof'
const OLD_HTML = '<p>Cost-avoidance: 2-FTE savings opens the meeting</p>'
const NEW_PLAIN =
  'Finance can verify 2-FTE capacity against agreed payroll, ERP, and cycle-time baselines.'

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

async function rewritePlainContent(id, next) {
  await page.evaluate(({ shapeId, content }) => {
    const store = window.__canvasStore()
    const shape = store.shapes[shapeId]
    store.updateShape(shapeId, {
      props: { ...shape.props, content, htmlContent: '' },
    })
  }, { shapeId: id, content: next })
}

test('content-only style rewrite clears stale htmlContent and updates sticky face', async () => {
  await resetCanvas()

  await page.evaluate(({ id, html }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'note',
      x: 220,
      y: 160,
      w: 220,
      h: 180,
      props: {
        variant: 'sticky',
        color: 'yellow',
        content: 'Cost-avoidance: 2-FTE savings opens the meeting',
        htmlContent: html,
        fontSize: 18,
        fontFamily: 'sans',
        textAlign: 'left',
      },
    })
  }, { id: STICKY_ID, html: OLD_HTML })

  const face = page.locator(`.nce-shape[data-id="${STICKY_ID}"] .nce-note__body`)
  await expect(face).toBeVisible()
  await expect(face).toContainText('Cost-avoidance: 2-FTE savings opens the meeting')

  await rewritePlainContent(STICKY_ID, NEW_PLAIN)

  const props = await page.evaluate((id) => window.__canvasStore().shapes[id]?.props, STICKY_ID)
  expect(props?.content).toBe(NEW_PLAIN)
  expect(props?.htmlContent).toBe('')

  await expect(face).toContainText('Finance can verify 2-FTE capacity')
  await expect(face).not.toContainText('Cost-avoidance: 2-FTE savings opens the meeting')
})

test('update_shape path also refreshes sticky face after plain rewrite', async () => {
  await resetCanvas()

  await page.evaluate(({ id, html }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'note',
      x: 240,
      y: 180,
      w: 220,
      h: 180,
      props: {
        variant: 'sticky',
        color: 'yellow',
        content: 'Old baseline wording',
        htmlContent: html,
        fontSize: 18,
        fontFamily: 'sans',
        textAlign: 'left',
      },
    })
  }, { id: STICKY_ID, html: OLD_HTML })

  const face = page.locator(`.nce-shape[data-id="${STICKY_ID}"] .nce-note__body`)
  await expect(face).toContainText('Cost-avoidance')

  await rewritePlainContent(STICKY_ID, NEW_PLAIN)

  const props = await page.evaluate((id) => window.__canvasStore().shapes[id]?.props, STICKY_ID)
  expect(props?.content).toBe(NEW_PLAIN)
  expect(props?.htmlContent).toBe('')
  await expect(face).toContainText('Finance can verify 2-FTE capacity')
  await expect(face).not.toContainText('Cost-avoidance')
})
