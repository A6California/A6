/**
 * Native Canvas — Text Document Interaction Tests
 *
 * Uses the DEV-only /canvas-bench route — no auth required.
 *
 * PERFORMANCE: The page is loaded ONCE in beforeAll, then the canvas store is
 * reset between tests via window.__resetCanvas(). This brings per-test overhead
 * from ~14s (full reload) down to ~0.1s (store reset + rAF).
 *
 * Tests:
 *   1.  Canvas bench loads
 *   2.  Document tool activates via toolbar button
 *   3.  Keyboard shortcut W activates document tool
 *   4.  Click-to-place creates a new document shape
 *   5.  Newly placed document opens in edit mode immediately
 *   6.  Typing inside document works
 *   7.  Escape exits edit mode
 *   8.  Click-outside exits edit mode
 *   9.  Can re-enter edit mode after Escape (no stuck state)
 *   10. Can re-enter edit mode after click-outside exit
 *   11. Typing works in a second edit session
 *   12. Formatting toolbar is positioned close to (above) document
 *   13. Bold toolbar button applies bold formatting
 *   14. Multiple rapid Escape presses are safe (no crash)
 *   15. Second session: user-placed doc only — select, Enter to re-enter, then word dblclick + drag;
 *       screenshot 15-multi-word-selection-proof.png (selection layer no longer blocks ProseMirror)
 *   16. Same as 15 but for a user-placed card note — catches `contain` on `.nce-shape--editing` and
 *       note scroll/overflow regressions (document-only tests miss these).
 *
 * Run:
 *   npx playwright test tests/playwright/native-canvas-text-document.spec.js --headed
 *   npx playwright test tests/playwright/native-canvas-text-document.spec.js --headed --grep "re-enter"
 */

import { test, expect } from '@playwright/test'
import { activateMarkTool } from './helpers/toolbar.js'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'
import { mkdirSync } from 'fs'

// ── Constants ─────────────────────────────────────────────────────────────────

const SNAP_DIR  = 'test-results/doc-tests'

// ── One-time page setup ───────────────────────────────────────────────────────

// Shared page — navigate once, reset store between tests.
// This is the key optimisation: no full reload between tests.
let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  mkdirSync(SNAP_DIR, { recursive: true })
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
  console.log('[Setup] Bench page loaded once — all tests will reuse this page')
})

test.afterAll(async () => {
  await page.close()
})

/**
 * Reset canvas state between tests: clears all shapes, resets tool to select,
 * re-applies fixtures. Takes ~100ms instead of ~14s for a full page reload.
 */
async function resetCanvas() {
  await page.evaluate(() => {
    if (typeof window.__resetCanvas === 'function') {
      window.__resetCanvas()
    }
  })
  // Wait for the fixture rAF + React re-render to settle
  await page.waitForTimeout(200)
}

// ── Shared helpers ────────────────────────────────────────────────────────────

/** Activate the Document (W) toolbar button */
async function activateDocTool() {
  await activateMarkTool(page, 'Document')
}

/** Activate the Card note (N) toolbar button */
async function activateNoteTool() {
  await activateMarkTool(page, 'Card')
}

/**
 * Place a document shape by clicking on the canvas at an offset from center.
 * Default offset (0, 170) puts the doc below all fixtures and fully in-viewport.
 */
async function placeDocument(offsetX = 0, offsetY = 170) {
  const canvas = page.locator('.nce-root')
  const box = await canvas.boundingBox()
  await page.mouse.click(
    box.x + box.width  / 2 + offsetX,
    box.y + box.height / 2 + offsetY,
  )
  await page.waitForSelector('.nce-shape[data-type="document"]', { timeout: 5000 })
  await page.waitForTimeout(200)
}

/**
 * Place a card note below fixtures (same click as placeDocument).
 * Excludes bench fixture ids (`bench-*`).
 */
async function placeNote(offsetX = 0, offsetY = 170) {
  const canvas = page.locator('.nce-root')
  const box = await canvas.boundingBox()
  await page.mouse.click(
    box.x + box.width / 2 + offsetX,
    box.y + box.height / 2 + offsetY,
  )
  await page.waitForSelector('.nce-shape[data-type="note"]:not([data-id^="bench-"])', { timeout: 5000 })
  await page.waitForTimeout(200)
}

function userPlacedNoteLocator() {
  return page.locator('.nce-shape[data-type="note"]:not([data-id^="bench-"])')
}

/** Click at a canvas location guaranteed to be clear of all shapes */
async function clickOutside() {
  const canvas = page.locator('.nce-root')
  const box = await canvas.boundingBox()
  // Top-left corner — no fixture shapes there
  await page.mouse.click(box.x + 60, box.y + 60)
  await page.waitForTimeout(300)
}

/** Double-click at the position where we placed the document */
async function dblClickDoc(offsetX = 0, offsetY = 170) {
  const canvas = page.locator('.nce-root')
  const box = await canvas.boundingBox()
  await page.mouse.dblclick(
    box.x + box.width  / 2 + offsetX,
    box.y + box.height / 2 + offsetY,
  )
  await page.waitForTimeout(500)
}

/** Fixture bench includes `bench-document-1`; tests that place a doc must target the user-placed one. */
function userPlacedDocumentLocator() {
  return page.locator('.nce-shape[data-type="document"]:not([data-id="bench-document-1"])')
}

/** After placement, canvas tool is usually `select` — force it for “select shape → edit” flows. */
async function ensureSelectTool() {
  const button = page.getByTestId('native-toolbar-pointer')
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (await button.getAttribute('aria-label') === 'Pointer' && await button.getAttribute('aria-pressed') === 'true') return
    await button.click()
  }
  await expect(button).toHaveAttribute('aria-label', 'Pointer')
  await expect(button).toHaveAttribute('aria-pressed', 'true')
}

/** Screenshot helper */
async function snap(label) {
  await page.screenshot({ path: `${SNAP_DIR}/${label}.png`, fullPage: false })
  console.log(`  📸 ${label}`)
}

// ── Tests ─────────────────────────────────────────────────────────────────────

test('1. Canvas bench loads', async () => {
  // No reset needed — this is the first test after initial load
  await expect(page.locator('.nce-root')).toBeVisible()
  await expect(page.locator('.nce-toolbar')).toBeVisible()
  await snap('01-canvas-loaded')
})

test('2. Document tool activates via toolbar button', async () => {
  await resetCanvas()
  await activateDocTool()

  const btn = page.locator('button.nce-toolbar__btn[aria-label="Document"]')
  await expect(btn).toHaveClass(/nce-toolbar__btn--active/)
  await expect(btn).toHaveAttribute('aria-pressed', 'true')
  await snap('02-doc-tool-active')
})

test('3. Keyboard shortcut W activates document tool', async () => {
  await resetCanvas()

  await page.locator('.nce-root').click({ position: { x: 60, y: 60 } })
  await page.keyboard.press('Escape')
  await page.keyboard.press('w')
  await page.waitForTimeout(150)

  const btn = page.locator('button.nce-toolbar__btn[aria-label="Document"]')
  await expect(btn).toHaveClass(/nce-toolbar__btn--active/)
  await snap('03-w-shortcut')
})

test('4. Click-to-place creates a new document shape', async () => {
  await resetCanvas()

  const countBefore = await page.locator('.nce-shape[data-type="document"]').count()
  await activateDocTool()
  await placeDocument()

  const countAfter = await page.locator('.nce-shape[data-type="document"]').count()
  expect(countAfter).toBeGreaterThan(countBefore)
  await snap('04-document-placed')
})

test('5. Newly placed document opens in edit mode immediately', async () => {
  await resetCanvas()
  await activateDocTool()
  await placeDocument()

  await expect(page.locator('.nce-document--editing')).toBeVisible({ timeout: 3000 })
  await snap('05-auto-edit-mode')
})

test('6. Typing inside document works', async () => {
  await resetCanvas()
  await activateDocTool()
  await placeDocument()

  await expect(page.locator('.nce-document--editing')).toBeVisible({ timeout: 3000 })
  await page.keyboard.type('Hello from automated test!')
  await page.waitForTimeout(300)

  await expect(page.locator('.nce-document--editing .ProseMirror'))
    .toContainText('Hello from automated test!')
  await snap('06-typing-works')
})

test('7. Escape exits edit mode', async () => {
  await resetCanvas()
  await activateDocTool()
  await placeDocument()

  await expect(page.locator('.nce-document--editing')).toBeVisible({ timeout: 3000 })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)

  await expect(page.locator('.nce-document--editing')).toHaveCount(0)
  await snap('07-escape-exits-edit')
})

test('8. Click-outside exits edit mode', async () => {
  await resetCanvas()
  await activateDocTool()
  await placeDocument()

  await expect(page.locator('.nce-document--editing')).toBeVisible({ timeout: 3000 })
  await clickOutside()

  await expect(page.locator('.nce-document--editing')).toHaveCount(0)
  await snap('08-click-outside-exits')
})

test('9. Can re-enter edit mode after Escape (no stuck state)', async () => {
  await resetCanvas()
  await activateDocTool()
  await placeDocument()

  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  await expect(page.locator('.nce-document--editing')).toHaveCount(0)
  await snap('09a-after-escape')

  await dblClickDoc()
  await expect(page.locator('.nce-document--editing')).toBeVisible({ timeout: 5000 })
  await snap('09b-re-entered-after-escape')
})

test('10. Can re-enter edit mode after click-outside exit', async () => {
  await resetCanvas()
  await activateDocTool()
  await placeDocument()

  await clickOutside()
  await expect(page.locator('.nce-document--editing')).toHaveCount(0)
  await snap('10a-after-click-outside')

  await dblClickDoc()
  await expect(page.locator('.nce-document--editing')).toBeVisible({ timeout: 5000 })
  await snap('10b-re-entered-after-click-outside')
})

test('11. Typing works in a second edit session', async () => {
  await resetCanvas()
  await activateDocTool()
  await placeDocument()

  // First session
  await expect(page.locator('.nce-document--editing')).toBeVisible({ timeout: 3000 })
  await page.keyboard.type('First session.')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  await expect(page.locator('.nce-document--editing')).toHaveCount(0)

  // Second session
  await dblClickDoc()
  await expect(page.locator('.nce-document--editing')).toBeVisible({ timeout: 5000 })
  await page.keyboard.type(' Second session works!')
  await page.waitForTimeout(300)

  await expect(page.locator('.nce-document--editing .ProseMirror'))
    .toContainText('Second session works!')
  await snap('11-second-session-typing')
})

test('12. Formatting toolbar is positioned close to (above) document', async () => {
  await resetCanvas()
  await activateDocTool()
  await placeDocument()

  await expect(page.locator('.nce-document--editing')).toBeVisible({ timeout: 3000 })

  const toolbar = page.locator('.nce-rich-text-toolbar')
  await expect(toolbar).toBeVisible({ timeout: 3000 })

  const docBox     = await page.locator('.nce-document--editing').boundingBox()
  const toolbarBox = await toolbar.boundingBox()
  expect(toolbarBox).not.toBeNull()
  expect(docBox).not.toBeNull()

  const gapPx = docBox.y - (toolbarBox.y + toolbarBox.height)
  console.log(`  Toolbar gap above document: ${gapPx.toFixed(1)}px`)
  expect(gapPx).toBeGreaterThan(-20) // not overlapping significantly downward
  expect(gapPx).toBeLessThan(80)     // within 80px above doc top
  await snap('12-toolbar-near-doc')
})

test('13. Bold toolbar button applies bold formatting', async () => {
  await resetCanvas()
  await activateDocTool()
  await placeDocument()

  await expect(page.locator('.nce-document--editing')).toBeVisible({ timeout: 3000 })
  await page.keyboard.type('Bold me please')
  await page.keyboard.press('ControlOrMeta+A')
  await page.waitForTimeout(150)

  const boldBtn = page.locator('.nce-rtb__btn[aria-label="Bold"]')
  await expect(boldBtn).toBeVisible({ timeout: 3000 })
  await boldBtn.click()
  await page.waitForTimeout(300)

  const boldCount = await page.locator('.nce-document--editing .ProseMirror strong').count()
  expect(boldCount).toBeGreaterThan(0)
  await snap('13-bold-formatting')
})

test('14. Multiple rapid Escape presses are safe (no crash)', async () => {
  await resetCanvas()
  await activateDocTool()
  await placeDocument()

  await expect(page.locator('.nce-document--editing')).toBeVisible({ timeout: 3000 })

  for (let i = 0; i < 5; i++) await page.keyboard.press('Escape')
  await page.waitForTimeout(300)

  await expect(page.locator('.nce-root')).toBeVisible()
  await expect(page.locator('.nce-toolbar')).toBeVisible()
  await snap('14-rapid-escape-safe')
})

test('15. Second session: drag-select extends text without moving shape', async () => {
  await resetCanvas()
  await activateDocTool()
  await placeDocument()

  const userDoc = userPlacedDocumentLocator()
  await expect(userDoc).toHaveCount(1)

  await expect(page.locator('.nce-document--editing')).toBeVisible({ timeout: 3000 })
  await page.keyboard.type('alpha beta gamma')
  await clickOutside()
  await expect(page.locator('.nce-document--editing')).toHaveCount(0)

  // Re-enter like a user: Select tool → click shape (selected) → dbl-click body — not a blind
  // canvas dblclick (that can hit the fixture doc or empty canvas and “restart” the wrong session).
  await ensureSelectTool()
  await userDoc.click()
  await expect(userDoc).toHaveClass(/nce-shape--selected/)

  // Second session: re-enter edit via keyboard (ShapeLayer: Enter on selected editable shape).
  // More reliable than synthetic dblclick, which can miss the shape or fight hit-testing.
  await page.keyboard.press('Enter')
  await page.waitForTimeout(400)

  await expect(page.locator('.nce-document--editing')).toBeVisible({ timeout: 5000 })

  const shapeEl = userPlacedDocumentLocator()
  const before = await shapeEl.boundingBox()
  expect(before).not.toBeNull()

  const prose = page.locator('.nce-document--editing .ProseMirror')
  await expect(prose).toBeVisible({ timeout: 3000 })
  const pbox = await prose.boundingBox()
  expect(pbox).not.toBeNull()

  // Focus editor, then word double-click + drag to extend (second-session case)
  await prose.click({ position: { x: 24, y: 24 } })
  await page.waitForTimeout(150)

  const lineY = pbox.y + Math.min(32, Math.max(18, pbox.height * 0.2))
  const wordX = pbox.x + 36
  await page.mouse.dblclick(wordX, lineY)
  await page.waitForTimeout(250)

  await page.mouse.move(wordX, lineY)
  await page.mouse.down()
  await page.mouse.move(pbox.x + pbox.width - 16, lineY, { steps: 22 })
  await page.mouse.up()
  await page.waitForTimeout(300)

  const after = await shapeEl.boundingBox()
  expect(after).not.toBeNull()
  expect(Math.abs(after.x - before.x)).toBeLessThan(4)
  expect(Math.abs(after.y - before.y)).toBeLessThan(4)

  const selText = await page.evaluate(() => window.getSelection()?.toString().trim() ?? '')
  // Proof: multiple words → must contain whitespace between tokens
  expect(selText.length).toBeGreaterThan(6)
  expect(selText).toMatch(/\s/)
  expect(selText).toContain('alpha')
  expect(selText).toContain('beta')

  await page.screenshot({ path: `${SNAP_DIR}/15-multi-word-selection-proof.png`, fullPage: false })
  await snap('15-second-session-drag-select')
})

test('16. Card note: second-session drag-select extends text without moving shape', async () => {
  await resetCanvas()
  await activateNoteTool()
  await placeNote()

  const userNote = userPlacedNoteLocator()
  await expect(userNote).toHaveCount(1)

  await expect(page.locator('.nce-shape--editing .nce-note__tiptap-wrap .ProseMirror')).toBeVisible({
    timeout: 3000,
  })
  await page.keyboard.type('alpha beta gamma')
  await clickOutside()
  await expect(page.locator('.nce-shape--editing .nce-note__tiptap-wrap')).toHaveCount(0)

  await ensureSelectTool()
  await userNote.click()
  await expect(userNote).toHaveClass(/nce-shape--selected/)

  await page.keyboard.press('Enter')
  await page.waitForTimeout(400)

  await expect(page.locator('.nce-shape--editing .nce-note__tiptap-wrap .ProseMirror')).toBeVisible({
    timeout: 5000,
  })

  const shapeEl = userPlacedNoteLocator()
  const before = await shapeEl.boundingBox()
  expect(before).not.toBeNull()

  const prose = page.locator('.nce-shape--editing .nce-note__tiptap-wrap .ProseMirror')
  await expect(prose).toBeVisible({ timeout: 3000 })
  const pbox = await prose.boundingBox()
  expect(pbox).not.toBeNull()

  await prose.click({ position: { x: 24, y: 24 } })
  await page.waitForTimeout(150)

  const lineY = pbox.y + Math.min(32, Math.max(18, pbox.height * 0.2))
  const wordX = pbox.x + 36
  await page.mouse.dblclick(wordX, lineY)
  await page.waitForTimeout(250)

  await page.mouse.move(wordX, lineY)
  await page.mouse.down()
  await page.mouse.move(pbox.x + pbox.width - 16, lineY, { steps: 22 })
  await page.mouse.up()
  await page.waitForTimeout(300)

  const after = await shapeEl.boundingBox()
  expect(after).not.toBeNull()
  expect(Math.abs(after.x - before.x)).toBeLessThan(4)
  expect(Math.abs(after.y - before.y)).toBeLessThan(4)

  const selText = await page.evaluate(() => window.getSelection()?.toString().trim() ?? '')
  expect(selText.length).toBeGreaterThan(6)
  expect(selText).toMatch(/\s/)
  expect(selText).toContain('alpha')
  expect(selText).toContain('beta')

  await page.screenshot({ path: `${SNAP_DIR}/16-note-multi-word-selection-proof.png`, fullPage: false })
  await snap('16-note-second-session-drag-select')
})
