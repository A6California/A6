/**
 * Entering a note must not reflow its text.
 *
 * A fixed-height card stores plain lines (newlines, no HTML). At rest those
 * lines stack on the note's line-height. The editor turns each line into a
 * paragraph with a bottom margin, so the lower lines drop and a tight box
 * clips the last sentence until you click away.
 *
 * A sticky is the same mismatch, vertically centered: the extra margin lifts
 * the whole block.
 *
 * Target: /canvas-bench. Zoom 0.57 matches the board where this showed up.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForSelector('.nce-shape[data-id="bench-note-yellow"]', { timeout: 20000 })
})

test.afterAll(async () => { await page.close() })

async function reset() {
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setEditingId(null)
    store.clearSelection()
    store.setCamera({ x: 40, y: 30, z: 0.57 })
  })
  await page.waitForTimeout(40)
}

/** Line tops and the lowest ink, in shape-local px. */
async function ink(id) {
  return page.evaluate((shapeId) => {
    const root = document.querySelector(`.nce-shape[data-id="${shapeId}"]`)
    const frame = root?.querySelector('.nce-note')
    const surface = root?.querySelector('.ProseMirror') || root?.querySelector('.nce-note__body')
    if (!frame || !surface) return null
    const fr = frame.getBoundingClientRect()
    const z = fr.width / frame.offsetWidth || 1
    const tops = []
    let bottom = 0
    let right = 0
    const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    let node
    while ((node = walker.nextNode())) {
      const text = node.textContent || ''
      for (let i = 0; i < text.length; i++) {
        if (/\s/.test(text[i])) continue
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        const r = range.getBoundingClientRect()
        if (!r.width && !r.height) continue
        const top = (r.top - fr.top) / z
        bottom = Math.max(bottom, (r.bottom - fr.top) / z)
        right = Math.max(right, (r.right - fr.left) / z)
        const last = tops[tops.length - 1]
        if (!last || Math.abs(last - top) > 2) tops.push(top)
      }
    }
    return {
      tops: tops.map((t) => Math.round(t)),
      bottom: Math.round(bottom),
      right: Math.round(right),
      frameH: frame.offsetHeight,
      frameW: frame.offsetWidth,
    }
  }, id)
}

async function enterEdit(id) {
  await page.evaluate((shapeId) => {
    const store = window.__canvasStore()
    store.setSelection([shapeId])
    store.setEditingId(shapeId)
  }, id)
  await page.waitForSelector(`.nce-shape[data-id="${id}"] .ProseMirror`, { timeout: 5000 })
  await page.waitForTimeout(40)
}

test('plain card lines stay put at zoom 0.57 when editing a fixed-height note', async () => {
  await reset()
  await page.evaluate(() => {
    window.__canvasStore().addShape({
      id: 'plain-card',
      type: 'note',
      x: 80,
      y: 80,
      w: 420,
      h: 200,
      props: {
        content: 'Line one of the note stays put.\nLine two should not jump.\nLine three is the one that used to vanish when the box was tight.',
        variant: 'card',
        color: '#FFFFFF',
        fontSize: 14,
        textAlign: 'left',
        fixedHeight: true,
      },
    })
  })
  await page.waitForTimeout(80)
  const rest = await ink('plain-card')
  expect(rest.tops.length).toBeGreaterThanOrEqual(3)

  // Size the box to the resting ink, the way a fixed note hugs its sentences.
  await page.evaluate((bottom) => {
    window.__canvasStore().updateShape('plain-card', { h: bottom + 4 })
  }, rest.bottom)
  await page.waitForTimeout(40)
  const fitted = await ink('plain-card')

  await enterEdit('plain-card')
  const edit = await ink('plain-card')
  expect(edit.tops).toEqual(fitted.tops)
  expect(edit.bottom).toBeLessThanOrEqual(edit.frameH)
  expect(Math.abs(edit.right - fitted.right)).toBeLessThanOrEqual(1)
})

test('sticky text stays on the same lines when you click in to edit', async () => {
  await reset()
  await page.evaluate(() => {
    window.__canvasStore().addShape({
      id: 'sticky-shift',
      type: 'note',
      x: 80,
      y: 80,
      w: 280,
      h: 220,
      props: {
        content: 'Turning fragmented information into relationship understanding.',
        variant: 'sticky',
        color: '#F5CA49',
        fontSize: 28,
        fontFamily: 'serif',
        textAlign: 'center',
        verticalAlign: 'middle',
        fixedHeight: true,
      },
    })
  })
  await page.waitForTimeout(80)
  const rest = await ink('sticky-shift')
  expect(rest.tops.length).toBeGreaterThanOrEqual(3)
  await enterEdit('sticky-shift')
  const edit = await ink('sticky-shift')
  expect(edit.tops.length).toBe(rest.tops.length)
  for (let i = 0; i < rest.tops.length; i++) {
    expect(Math.abs(edit.tops[i] - rest.tops[i]), `line ${i}`).toBeLessThanOrEqual(1)
  }
  expect(edit.bottom).toBeLessThanOrEqual(edit.frameH)
})

test('a rich card already in HTML does not move when editing', async () => {
  await reset()
  const html = '<p>Bringing the intelligence and experience together so the advisor-facing expression stays cohesive.</p><p>Our immediate focus stays on the December plan.</p>'
  await page.evaluate((html) => {
    window.__canvasStore().addShape({
      id: 'rich-card',
      type: 'note',
      x: 80,
      y: 80,
      w: 480,
      h: 220,
      props: {
        content: 'Bringing the intelligence and experience together',
        htmlContent: html,
        variant: 'card',
        color: '#FFFFFF',
        fontSize: 14,
        textAlign: 'left',
        fixedHeight: true,
      },
    })
  }, html)
  await page.waitForTimeout(80)
  const rest = await ink('rich-card')
  await enterEdit('rich-card')
  const edit = await ink('rich-card')
  expect(edit.tops).toEqual(rest.tops)
})

test('double-click a note at zoom 0.57 edits it and does not zoom', async () => {
  await reset()
  await page.evaluate(() => {
    window.__canvasStore().addShape({
      id: 'dbl-note',
      type: 'note',
      x: 120,
      y: 100,
      w: 914,
      h: 280,
      props: { content: 'Click the sentence, not the camera.', variant: 'card', color: '#FFFFFF', fontSize: 16, fixedHeight: true },
    })
  })
  await page.waitForTimeout(80)
  const z0 = await page.evaluate(() => window.__canvasStore().camera.z)
  const box = await page.locator('.nce-shape[data-id="dbl-note"]').boundingBox()
  await page.mouse.dblclick(box.x + box.width * 0.45, box.y + 48)
  await page.waitForTimeout(150)
  const after = await page.evaluate(() => {
    const s = window.__canvasStore()
    return { editing: s.editingId, z: s.camera.z }
  })
  expect(after.editing).toBe('dbl-note')
  expect(after.z).toBeCloseTo(z0, 2)
})
