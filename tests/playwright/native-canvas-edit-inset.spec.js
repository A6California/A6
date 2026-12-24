/**
 * Notes and documents wrap at the same width and inset in edit mode as at rest.
 *
 * The edit surface (TipTap/ProseMirror) carries the note padding itself. If it
 * sizes as content-box, width:100% + padding makes it wider than the note:
 * lines run into the right edge, and the hidden-scrollbar wrap can scroll
 * sideways when the caret lands near the edge, which eats the left inset.
 *
 * Target: /canvas-bench. Shared page, shapes cleared between tests.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const CARD_HTML =
  '<p>Weekly notes from the team sync</p>' +
  '<ul>' +
  '<li><p>leadership connected for michel and colleagues across the whole region this week</p></li>' +
  '<li><p>short one</p><ul><li><p>a nested bullet that is long enough to wrap inside the card</p></li></ul></li>' +
  '</ul>' +
  '<p>A closing paragraph that is long enough to wrap twice inside this card note.</p>'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => { await page.close() })

async function clearAllShapes() {
  await page.evaluate(() => {
    window.__resetCanvas?.()
    window.__canvasStore().setCurrentTool?.('select')
  })
  await page.waitForTimeout(80)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setEditingId?.(null)
    const ids = Object.keys(store.shapes || {})
    if (ids.length) store.deleteShapes?.(ids)
  })
  await page.waitForTimeout(80)
}

/**
 * Text box (padding edges) and line layout of a shape's text surface,
 * in shape-local px. Lines are keyed by visible-character offsets so the
 * same text gives the same keys in view and edit DOM.
 */
async function measure(id) {
  return page.evaluate((shapeId) => {
    const root = document.querySelector(`.nce-shape[data-id="${shapeId}"]`)
    if (!root) return null
    const frame = root.querySelector('.nce-note, .nce-document')
    const surface =
      root.querySelector('.ProseMirror') ||
      root.querySelector('.nce-note__body')
    if (!frame || !surface) return null
    const fr = frame.getBoundingClientRect()
    const z = fr.width / frame.offsetWidth || 1
    const sr = surface.getBoundingClientRect()
    const cs = getComputedStyle(surface)
    const box = {
      left: (sr.left - fr.left) / z + parseFloat(cs.paddingLeft),
      right: (sr.right - fr.left) / z - parseFloat(cs.paddingRight),
    }

    const lines = []
    let offset = 0
    const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT)
    let node
    const range = document.createRange()
    while ((node = walker.nextNode())) {
      const text = node.textContent || ''
      for (let i = 0; i < text.length; i++) {
        if (/\s/.test(text[i])) continue
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        const r = range.getBoundingClientRect()
        if (!r.width && !r.height) continue
        const top = Math.round((r.top - fr.top) / z)
        const left = (r.left - fr.left) / z
        const right = (r.right - fr.left) / z
        const last = lines[lines.length - 1]
        if (last && Math.abs(last.top - top) <= 2) {
          last.left = Math.min(last.left, left)
          last.right = Math.max(last.right, right)
        } else {
          lines.push({ start: offset, top, left, right })
        }
        offset++
      }
    }

    const scroller = root.querySelector('.nce-note__tiptap-wrap')
    return {
      box,
      frameWidth: frame.offsetWidth,
      lines: lines.map((l) => ({ start: l.start, left: Math.round(l.left), right: Math.round(l.right) })),
      scroll: scroller
        ? { left: scroller.scrollLeft, overflowX: scroller.scrollWidth - scroller.clientWidth }
        : { left: 0, overflowX: 0 },
    }
  }, id)
}

function expectSameLayout(edit, rest, label) {
  expect(edit, `${label}: edit surface`).toBeTruthy()
  expect(rest, `${label}: rest surface`).toBeTruthy()
  expect(Math.abs(edit.box.left - rest.box.left), `${label}: left inset`).toBeLessThanOrEqual(0.5)
  expect(Math.abs(edit.box.right - rest.box.right), `${label}: right inset`).toBeLessThanOrEqual(0.5)
  expect(edit.scroll.left, `${label}: wrap scrolled sideways`).toBe(0)
  expect(edit.scroll.overflowX, `${label}: horizontal overflow`).toBeLessThanOrEqual(0)
  expect(edit.lines.map((l) => l.start), `${label}: line breaks`).toEqual(rest.lines.map((l) => l.start))
  for (let i = 0; i < rest.lines.length; i++) {
    expect(Math.abs(edit.lines[i].left - rest.lines[i].left), `${label}: line ${i} left`).toBeLessThanOrEqual(1)
  }
  for (const line of edit.lines) {
    expect(line.right, `${label}: line runs past the right inset`).toBeLessThanOrEqual(edit.box.right + 1)
  }
}

async function enterEdit(id, where) {
  const frame = await page.$(`.nce-shape[data-id="${id}"] .nce-note, .nce-shape[data-id="${id}"] .nce-document`)
  const bb = await frame.boundingBox()
  // Near the right edge is where the caret used to drag the wrap sideways.
  const x = where === 'right' ? bb.x + bb.width - 24 : bb.x + 40
  await page.mouse.dblclick(x, bb.y + 34)
  await page.waitForFunction((shapeId) => {
    const pm = document.querySelector(`.nce-shape[data-id="${shapeId}"] .ProseMirror[contenteditable="true"]`)
    return !!pm && window.__canvasStore().editingId === shapeId
  }, id, { timeout: 5000 })
}

async function exitEdit(id) {
  // Click out on empty canvas, the way people leave a note.
  await page.mouse.click(1180, 820)
  await page.waitForFunction((shapeId) => window.__canvasStore().editingId !== shapeId, id)
  await page.waitForTimeout(150)
}

/**
 * Enter and leave edit several times. Each entry is checked on its first
 * frame and after a keystroke, against the at-rest layout of the same text.
 */
async function assertStableAcrossSessions(id, label) {
  for (let round = 0; round < 3; round++) {
    const rest = await measure(id)
    expect(rest.box.right).toBeLessThanOrEqual(rest.frameWidth)

    await enterEdit(id, round % 2 === 0 ? 'right' : 'left')
    expectSameLayout(await measure(id), rest, `${label} round ${round} on entry`)
    await page.waitForTimeout(300)
    expectSameLayout(await measure(id), rest, `${label} round ${round} settled`)

    await page.keyboard.press('ControlOrMeta+Home')
    await page.keyboard.type('ok ')
    await page.waitForTimeout(150)
    const typed = await measure(id)

    await exitEdit(id)
    expectSameLayout(typed, await measure(id), `${label} round ${round} after typing`)
  }
}

test('card note with bullets keeps its inset and wraps in edit mode', async () => {
  await clearAllShapes()
  await page.evaluate((html) => {
    window.__canvasStore().addShape({
      id: 'inset-card',
      type: 'note',
      x: 80,
      y: 60,
      w: 304,
      h: 435,
      props: {
        content: 'Weekly notes from the team sync',
        htmlContent: html,
        variant: 'card',
        color: '#F5CA49',
        textAlign: 'left',
        fontSize: 14,
        fontFamily: 'sans',
      },
    })
  }, CARD_HTML)
  await page.waitForSelector('.nce-shape[data-id="inset-card"] .nce-note__body')
  await page.waitForTimeout(150)

  const rest = await measure('inset-card')
  expect(rest.box.left).toBeGreaterThanOrEqual(28)
  expect(rest.frameWidth - rest.box.right).toBeGreaterThanOrEqual(20)

  await assertStableAcrossSessions('inset-card', 'card')
})

test('sticky note keeps its inset and wraps in edit mode', async () => {
  await clearAllShapes()
  await page.evaluate(() => {
    window.__canvasStore().addShape({
      id: 'inset-sticky',
      type: 'note',
      x: 80,
      y: 60,
      w: 260,
      h: 260,
      props: {
        content: 'A sticky with a long enough thought to wrap',
        variant: 'sticky',
        color: '#F5CA49',
        fontSize: 28,
      },
    })
  })
  await page.waitForSelector('.nce-shape[data-id="inset-sticky"] .nce-note__body')
  await page.waitForTimeout(150)

  await assertStableAcrossSessions('inset-sticky', 'sticky')
})

test('document keeps its inset and wraps in edit mode', async () => {
  await clearAllShapes()
  const html =
    '<p>A document paragraph long enough to wrap across a few lines in this frame.</p>' +
    '<ul><li><p>leadership connected for michel and colleagues across the whole region</p></li></ul>'
  await page.evaluate((html) => {
    window.__canvasStore().addShape({
      id: 'inset-doc',
      type: 'document',
      x: 80,
      y: 80,
      w: 360,
      h: 360,
      props: {
        content: html,
        tags: [],
        background: '#FFFFFF',
        fontSize: 16,
        fontFamily: 'sans',
        textAlign: 'left',
        title: 'Inset proof',
      },
    })
  }, html)
  await page.waitForSelector('.nce-shape[data-id="inset-doc"] .nce-document .ProseMirror')
  await page.waitForTimeout(200)

  await assertStableAcrossSessions('inset-doc', 'document')
})
