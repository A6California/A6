/**
 * Native Canvas — heading edit/display parity + toolbar active state.
 *
 * Regression for:
 * - Edit mode flattening H2 to uniform size while blur shows a headline
 * - Inline writing toolbar not exposing/reflecting H2 on notes & text shapes
 */
import { test, expect } from '@playwright/test'
import { mkdirSync } from 'fs'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const SNAP_DIR = 'test-results/heading-toolbar'
const TEXT_SHAPE_ID = 'text-heading-toolbar-shape'
const NOTE_SHAPE_ID = 'note-heading-toolbar-shape'
const HEADING_HTML =
  '<h2><strong>What "relationship configuration" means:</strong></h2><p></p><p>A relationship configuration brings together people and context.</p>'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  mkdirSync(SNAP_DIR, { recursive: true })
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

async function seedTextWithHeading({ editing = false } = {}) {
  await page.evaluate(({ id, html, isEditing }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'text',
      x: 220,
      y: 160,
      w: 360,
      h: 120,
      props: {
        content: 'What "relationship configuration" means:\n\nA relationship configuration brings together people and context.',
        htmlContent: html,
        fontSize: 18,
        color: 'rgba(0,0,0,0.85)',
        fontFamily: 'sans',
        textAlign: 'left',
      },
    })
    store.setSelection([id])
    store.setEditingId(isEditing ? id : null)
  }, { id: TEXT_SHAPE_ID, html: HEADING_HTML, isEditing: editing })
}

async function seedNoteWithHeading({ editing = false } = {}) {
  await page.evaluate(({ id, html, isEditing }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'note',
      x: 220,
      y: 160,
      w: 280,
      h: 220,
      props: {
        variant: 'card',
        color: 'yellow',
        content: 'What "relationship configuration" means:\n\nA relationship configuration brings together people and context.',
        htmlContent: html,
        fontSize: 14,
        fontFamily: 'sans',
        textAlign: 'left',
      },
    })
    store.setSelection([id])
    store.setEditingId(isEditing ? id : null)
  }, { id: NOTE_SHAPE_ID, html: HEADING_HTML, isEditing: editing })
}

async function headingFontSize(locatorOrSelector) {
  const loc = typeof locatorOrSelector === 'string'
    ? page.locator(locatorOrSelector).first()
    : locatorOrSelector
  return loc.evaluate((el) => parseFloat(window.getComputedStyle(el).fontSize))
}

async function focusHeadingInEditor(shapeId) {
  const h2 = page.locator(`.nce-shape[data-id="${shapeId}"] .ProseMirror h2`)
  await expect(h2).toBeVisible({ timeout: 5000 })
  // Triple-click selects the heading line; ProseMirror updates selection → toolbar.
  // On a slow CI runner the first click can land before the editor is ready,
  // so retry click + check together instead of waiting on one click.
  const h2Btn = page.locator('#nce-writing-toolbar-root button[aria-label="Heading 2"]')
  await expect(async () => {
    await h2.click({ clickCount: 3 })
    await expect(h2Btn).toHaveClass(/nce-rtb__btn--active/, { timeout: 1500 })
  }).toPass({ timeout: 10_000 })
}

test('text shape: H2 is larger than body in view mode and edit mode', async () => {
  await resetCanvas()
  await seedTextWithHeading({ editing: false })

  const shape = page.locator(`.nce-shape[data-id="${TEXT_SHAPE_ID}"]`)
  const viewH2 = shape.locator('.nce-text__content--rich h2')
  const viewP = shape.locator('.nce-text__content--rich p').filter({ hasText: 'relationship configuration' })
  await expect(viewH2).toBeVisible()
  const viewH2Size = await headingFontSize(viewH2)
  const viewPSize = await headingFontSize(viewP)
  expect(viewH2Size).toBeGreaterThan(viewPSize + 1)

  await page.evaluate((id) => window.__canvasStore().setEditingId(id), TEXT_SHAPE_ID)
  await expect(shape.locator('.ProseMirror h2')).toBeVisible()

  const editH2 = shape.locator('.ProseMirror h2')
  const editP = shape.locator('.ProseMirror p').filter({ hasText: 'relationship configuration' })
  const editH2Size = await headingFontSize(editH2)
  const editPSize = await headingFontSize(editP)
  expect(editH2Size).toBeGreaterThan(editPSize + 1)
  // Edit and view heading sizes should stay in the same ballpark (no flatten-to-body).
  expect(Math.abs(editH2Size - viewH2Size)).toBeLessThan(3)

  await page.screenshot({ path: `${SNAP_DIR}/text-h2-edit-parity.png` })
})

test('text shape: inline toolbar shows Heading 2 active when H2 is selected', async () => {
  await resetCanvas()
  await seedTextWithHeading({ editing: true })
  await focusHeadingInEditor(TEXT_SHAPE_ID)

  const h2Btn = page.locator('#nce-writing-toolbar-root button[aria-label="Heading 2"]')
  await expect(h2Btn).toBeVisible({ timeout: 5000 })
  // A late re-render on a slow runner can drop the editor selection right after
  // focus; put the caret back in the heading and check again rather than once.
  await expect(async () => {
    if (!/nce-rtb__btn--active/.test(await h2Btn.getAttribute('class') || '')) {
      await focusHeadingInEditor(TEXT_SHAPE_ID)
    }
    await expect(h2Btn).toHaveClass(/nce-rtb__btn--active/, { timeout: 1000 })
  }).toPass({ timeout: 15_000 })

  const h1Btn = page.locator('#nce-writing-toolbar-root button[aria-label="Heading 1"]')
  await expect(h1Btn).not.toHaveClass(/nce-rtb__btn--active/)

  // TipTap still reports heading in editor state (defense in depth vs CSS-only).
  const isH2 = await page.evaluate((id) => {
    const shapeEl = document.querySelector(`.nce-shape[data-id="${id}"]`)
    const pm = shapeEl?.querySelector('.ProseMirror')
    // Probe via DOM: selection is inside h2
    const sel = window.getSelection()
    let node = sel?.anchorNode
    while (node && node !== pm) {
      if (node.nodeType === 1 && node.tagName === 'H2') return true
      node = node.parentNode
    }
    return false
  }, TEXT_SHAPE_ID)
  expect(isH2).toBe(true)

  await page.screenshot({ path: `${SNAP_DIR}/text-h2-toolbar-active.png` })
})

test('note shape: inline toolbar shows Heading 2 active when H2 is selected', async () => {
  await resetCanvas()
  await seedNoteWithHeading({ editing: true })
  await focusHeadingInEditor(NOTE_SHAPE_ID)

  const h2Btn = page.locator('#nce-writing-toolbar-root button[aria-label="Heading 2"]')
  await expect(h2Btn).toBeVisible({ timeout: 5000 })
  // A late re-render on a slow runner can drop the editor selection right after
  // focus; put the caret back in the heading and check again rather than once.
  await expect(async () => {
    if (!/nce-rtb__btn--active/.test(await h2Btn.getAttribute('class') || '')) {
      await focusHeadingInEditor(NOTE_SHAPE_ID)
    }
    await expect(h2Btn).toHaveClass(/nce-rtb__btn--active/, { timeout: 1000 })
  }).toPass({ timeout: 15_000 })

  await page.screenshot({ path: `${SNAP_DIR}/note-h2-toolbar-active.png` })
})

test('text shape: toggling Heading 2 off from toolbar removes h2 from content', async () => {
  await resetCanvas()
  await seedTextWithHeading({ editing: true })
  await focusHeadingInEditor(TEXT_SHAPE_ID)

  const h2Btn = page.locator('#nce-writing-toolbar-root button[aria-label="Heading 2"]')
  await expect(h2Btn).toHaveClass(/nce-rtb__btn--active/)
  await h2Btn.click()
  await page.waitForTimeout(100)

  await expect(h2Btn).not.toHaveClass(/nce-rtb__btn--active/)
  await expect(
    page.locator(`.nce-shape[data-id="${TEXT_SHAPE_ID}"] .ProseMirror h2`)
  ).toHaveCount(0)

  const html = await page.evaluate((id) => {
    return window.__canvasStore().shapes[id]?.props?.htmlContent || ''
  }, TEXT_SHAPE_ID)
  expect(html.toLowerCase()).not.toContain('<h2')
})
