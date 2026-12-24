/**
 * Primitive-only tonal label roles.
 *
 * Geometric shape labels borrow their fill/stroke hue while meeting a
 * size-aware WCAG bar. Notes stay on the existing flat foreground role.
 */
import { expect, test } from '@playwright/test'
import {
  CANVAS_PAPER,
  contrastRatio,
  textColorForBackground,
} from '../../src/canvas-engine/utils/colorContrast.js'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => {
  await page?.close()
})

test('primitive labels are tonal and size-aware without changing note text', async () => {
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.deleteShapes(Object.keys(store.shapes || {}))
    const shapes = [
      {
        id: 'tonal-large-blue',
        type: 'primitive',
        x: 120,
        y: 120,
        w: 260,
        h: 170,
        props: {
          geo: 'squircle',
          fill: '#1877F2',
          stroke: 'none',
          label: 'Large blue label',
          labelFontSize: 28,
        },
      },
      {
        id: 'tonal-small-blue',
        type: 'primitive',
        x: 430,
        y: 120,
        w: 260,
        h: 170,
        props: {
          geo: 'rectangle',
          fill: '#1877F2',
          stroke: 'none',
          label: 'Small blue label',
          labelFontSize: 16,
        },
      },
      {
        id: 'tonal-outline',
        type: 'primitive',
        x: 740,
        y: 120,
        w: 260,
        h: 170,
        props: {
          geo: 'ellipse',
          fill: 'none',
          stroke: '#1877F2',
          strokeWidth: 4,
          label: 'Outlined label',
          labelFontSize: 16,
        },
      },
      {
        id: 'flat-note-control',
        type: 'note',
        x: 120,
        y: 360,
        w: 260,
        h: 170,
        props: {
          variant: 'card',
          color: '#1877F2',
          content: 'Notes keep their flat text role',
          fontSize: 14,
        },
      },
    ]
    for (const shape of shapes) store.addShape(shape)
  })

  const large = page.locator('[data-id="tonal-large-blue"] .nce-primitive__label')
  const small = page.locator('[data-id="tonal-small-blue"] .nce-primitive__label')
  const outline = page.locator('[data-id="tonal-outline"] .nce-primitive__label')
  const note = page.locator('[data-id="flat-note-control"] .nce-note__body')
  await expect(large).toBeVisible()
  await expect(small).toBeVisible()
  await expect(outline).toBeVisible()
  await expect(note).toBeVisible()

  const colors = await page.evaluate(() => {
    const color = selector => getComputedStyle(document.querySelector(selector)).color
    return {
      large: color('[data-id="tonal-large-blue"] .nce-primitive__label'),
      small: color('[data-id="tonal-small-blue"] .nce-primitive__label'),
      outline: color('[data-id="tonal-outline"] .nce-primitive__label'),
      note: color('[data-id="flat-note-control"] .nce-note__body'),
    }
  })

  expect(colors.large).not.toBe('rgb(255, 255, 255)')
  expect(colors.large).not.toBe('rgb(0, 0, 0)')
  expect(colors.large).not.toBe(colors.small)
  expect(contrastRatio(colors.large, '#1877F2')).toBeGreaterThanOrEqual(3)
  expect(contrastRatio(colors.small, '#1877F2')).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(colors.outline, CANVAS_PAPER)).toBeGreaterThanOrEqual(4.5)

  // Scope lock: cards/notes continue using the flat shared foreground helper.
  expect(colors.note.replaceAll(' ', '')).toBe(
    textColorForBackground('#1877F2').replaceAll(' ', '')
  )
})
