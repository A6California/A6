/**
 * A6-317 — pasted text must stay fully readable after deselect/blur.
 *
 * Uses the DEV-only /canvas-bench route with a shared page.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'


const PASTE_TEXT = [
  'Evidence',
  '↓',
  'Pattern recognition',
  '↓',
  'Analogical mapping',
  '↓',
  'Candidate situations',
  '↓',
  'Advice for advisors who need transferable frameworks that transfer across domains',
].join('\n')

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
  await page.evaluate(() => {
    window.__resetCanvas?.()
    document.querySelectorAll('.nce-export-toast').forEach((el) => el.remove())
  })
  await page.waitForTimeout(200)
}

async function focusCanvas() {
  const canvas = page.locator('.nce-root')
  await canvas.click({ position: { x: 80, y: 80 } })
  await page.keyboard.press('Escape')
}

async function installPlainClipboard(text) {
  await page.evaluate((t) => {
    window.__testClipboardText = t
    window.__testClipboardItems = [{
      types: ['text/plain'],
      getType: async (type) => {
        if (type !== 'text/plain') throw new Error(`Unexpected clipboard type: ${type}`)
        return new Blob([t], { type: 'text/plain' })
      },
    }]
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        read: async () => window.__testClipboardItems,
        readText: async () => window.__testClipboardText,
        writeText: async () => {},
      },
    })
  }, text)
}

async function latestPastedTextShape() {
  return page.evaluate(() => {
    const store = window.__canvasStore()
    const shape = Object.values(store.shapes)
      .filter((s) => s.type === 'text' && !String(s.id).includes('bench'))
      .at(-1)
    if (!shape) return null
    const el = document.querySelector(`.nce-shape[data-id="${shape.id}"]`)
    const content = el?.querySelector('.nce-text__content, .ProseMirror, .nce-text__tiptap-wrap')
    return {
      id: shape.id,
      w: shape.w,
      h: shape.h,
      content: shape.props.content || '',
      htmlContent: shape.props.htmlContent || null,
      fixedHeight: shape.props.fixedHeight === true,
      editingId: store.editingId,
      selectedIds: [...store.selectedIds],
      visible: content?.innerText || '',
      contentScrollH: content?.scrollHeight ?? 0,
      shapeClientH: el?.clientHeight ?? 0,
    }
  })
}

test('canvas paste keeps full text and readable height after deselect', async () => {
  await resetCanvas()
  await focusCanvas()
  await installPlainClipboard(PASTE_TEXT)

  await page.keyboard.press('Control+V')
  await page.waitForTimeout(400)

  const afterPaste = await latestPastedTextShape()
  expect(afterPaste).toBeTruthy()
  expect(afterPaste.content).toBe(PASTE_TEXT)
  expect(afterPaste.h).toBeGreaterThan(80)
  expect(afterPaste.fixedHeight).toBe(false)

  await page.locator('.nce-root').click({ position: { x: 40, y: 40 } })
  await page.waitForTimeout(400)

  const afterDeselect = await latestPastedTextShape()
  expect(afterDeselect.content).toBe(PASTE_TEXT)
  expect(afterDeselect.h).toBeGreaterThan(80)
  expect(afterDeselect.fixedHeight).toBe(false)
  expect(afterDeselect.shapeClientH).toBeGreaterThan(80)
  expect(afterDeselect.visible).toContain('Advice for advisors')
  expect(afterDeselect.contentScrollH).toBeLessThanOrEqual(afterDeselect.shapeClientH + 2)
})

test('edit-paste then blur keeps full text and unlocks fixedHeight clamps', async () => {
  await resetCanvas()
  await page.evaluate((text) => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.addShape({
      id: 'locked-text',
      type: 'text',
      x: 280,
      y: 220,
      w: 100,
      h: 26,
      props: {
        content: '',
        fontSize: 18,
        color: 'rgba(0,0,0,0.85)',
        fontFamily: 'sans',
        textAlign: 'left',
        fixedHeight: true,
        _userMinH: 26,
      },
    })
    store.setSelection(['locked-text'])
    store.setEditingId('locked-text')
    window.__pastePlain = text
  }, PASTE_TEXT)

  await page.locator('.nce-shape--editing .ProseMirror').waitFor({ state: 'visible', timeout: 5000 })
  await page.locator('.nce-shape--editing .ProseMirror').click()
  await page.evaluate(() => {
    const el = document.querySelector('.nce-shape--editing .ProseMirror')
    el.focus()
    document.execCommand('insertText', false, window.__pastePlain)
  })
  await page.waitForTimeout(400)

  await page.locator('.nce-root').click({ position: { x: 40, y: 40 } })
  await page.waitForTimeout(500)

  const afterBlur = await page.evaluate(() => {
    const s = window.__canvasStore().shapes['locked-text']
    const el = document.querySelector('.nce-shape[data-id="locked-text"]')
    const content = el?.querySelector('.nce-text__content')
    return {
      content: s?.props?.content || '',
      h: s?.h,
      fixedHeight: s?.props?.fixedHeight === true,
      visible: content?.innerText || '',
      shapeClientH: el?.clientHeight ?? 0,
    }
  })

  expect(afterBlur.content).toBe(PASTE_TEXT)
  expect(afterBlur.fixedHeight).toBe(false)
  expect(afterBlur.h).toBeGreaterThan(80)
  expect(afterBlur.shapeClientH).toBeGreaterThan(80)
  expect(afterBlur.visible).toContain('Advice for advisors')
})

test('stale fixedHeight overflow recovers on view without editing', async () => {
  await resetCanvas()
  await page.evaluate((text) => {
    const store = window.__canvasStore()
    store.reset()
    store.addShape({
      id: 'overflow-text',
      type: 'text',
      x: 300,
      y: 200,
      w: 100,
      h: 26,
      props: {
        content: text,
        fontSize: 18,
        color: 'rgba(0,0,0,0.85)',
        fontFamily: 'sans',
        textAlign: 'left',
        fixedHeight: true,
        _userMinH: 26,
      },
    })
    store.setSelection(['overflow-text'])
  }, PASTE_TEXT)

  await expect.poll(async () => page.evaluate(() => {
    const s = window.__canvasStore().shapes['overflow-text']
    return {
      h: s?.h ?? 0,
      fixedHeight: s?.props?.fixedHeight === true,
      content: s?.props?.content || '',
    }
  }), { timeout: 2000 }).toMatchObject({
    content: PASTE_TEXT,
    fixedHeight: false,
  })

  const recovered = await page.evaluate(() => {
    const s = window.__canvasStore().shapes['overflow-text']
    return { h: s.h, fixedHeight: s.props.fixedHeight === true }
  })
  expect(recovered.h).toBeGreaterThan(80)
  expect(recovered.fixedHeight).toBe(false)
})
