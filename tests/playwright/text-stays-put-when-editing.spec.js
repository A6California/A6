/**
 * Text must not move when you click into it.
 *
 * Every text surface on the canvas renders twice: a static HTML view at rest
 * (shown while the shape is merely selected) and a TipTap editor while you
 * type. Each has its own CSS. When the two drift — a different list gutter,
 * heading margin or line-height — the words jump a few pixels the moment the
 * box goes from "selected" to "editing". That once happened to numbered lists:
 * the numbers sat 1.5em in at rest and 1.3em in while editing.
 *
 * This spec seeds one fixture per kind of content (headings, paragraphs,
 * bullets, numbers, 10+ numbers, nested lists, bold, highlight, line breaks)
 * into each text surface, records where every visible character sits at rest,
 * enters edit mode, and checks every character is still in the same place.
 * A failure names the character and how far it moved.
 *
 * Target: /canvas-bench. Shared page, canvas reset between tests.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

/** Most a character may move between rest and edit, in shape-local px. */
const TOLERANCE_PX = 0.5

const li = (text) => `<li><p>${text}</p></li>`

const FIXTURES = {
  'numbered list': '<p>Today\'s agenda</p><p>@ work</p><ol>' +
    li('list of designers and their focus now and for H1') +
    li('mapping the planning process so design shows up') +
    li('audit and visual examples of current prototype') +
    '</ol><p></p><p>@ home</p><ol>' + li('workout') + li('book dentist appointment') + '</ol>',
  'ten or more numbers': '<ol>' +
    Array.from({ length: 11 }, (_, i) => li(`item ${i + 1}`)).join('') + '</ol>',
  'bullets and nesting': '<ul>' + li('first bullet that runs long enough to wrap onto a second line') +
    '<li><p>parent</p><ul>' + li('nested bullet') + '</ul></li></ul>' +
    '<ol><li><p>numbered parent</p><ol>' + li('nested number') + '</ol></li></ol>',
  headings: '<h1>Heading one</h1><p>Body under it.</p><h2>Heading two</h2><p>More body.</p><h3>Heading three</h3><p>End.</p>',
  'inline marks and breaks': '<p>Plain, <strong>bold</strong>, <em>italic</em>, <mark>highlight</mark> and <s>struck</s>.</p>' +
    '<p>Line one<br>line two after a break</p>',
}

const SURFACES = {
  'text box': (html) => ({
    type: 'text',
    w: 320,
    h: 80,
    props: {
      content: '',
      htmlContent: html,
      fontSize: 18,
      color: 'rgba(0,0,0,0.85)',
      fontFamily: 'sans',
      textAlign: 'left',
    },
  }),
  'card note': (html) => ({
    type: 'note',
    w: 360,
    // Tall enough that nothing overflows: an overflowing note scrolls to the
    // caret on edit, which is a different (intended) move than this spec checks.
    h: 420,
    props: {
      content: '',
      htmlContent: html,
      variant: 'card',
      color: '#FFFFFF',
      fontSize: 14,
      textAlign: 'left',
    },
  }),
}

let page

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20000 })
})

test.afterAll(async () => { await page?.close() })

async function seed(id, shape, zoom) {
  await page.evaluate(({ id, shape, zoom }) => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setEditingId(null)
    store.clearSelection()
    store.setCamera({ x: 0, y: 0, z: zoom })
    store.addShape({ id, x: 60, y: 60, ...shape })
    // Selected (handles shown) is the resting state the bug was seen from.
    store.setSelection([id])
  }, { id, shape, zoom })
  await page.waitForSelector(`.nce-shape[data-id="${id}"]`)
}

/**
 * Every visible character's box in shape-local px, in reading order. Keyed by
 * order of non-space characters so the view DOM and the editor DOM (which
 * wraps list items in <p> and adds caret breaks) line up one to one.
 */
async function glyphs(id) {
  return page.evaluate((shapeId) => {
    const root = document.querySelector(`.nce-shape[data-id="${shapeId}"]`)
    if (!root) return null
    const surface = root.querySelector('.ProseMirror') ||
      root.querySelector('.nce-text__content, .nce-note__body')
    if (!surface) return null
    const rr = root.getBoundingClientRect()
    const z = rr.width / root.offsetWidth || 1
    const out = []
    const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    let node
    while ((node = walker.nextNode())) {
      const text = node.textContent || ''
      for (let i = 0; i < text.length; i++) {
        if (/[\s​]/.test(text[i])) continue
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        const r = range.getBoundingClientRect()
        if (!r.width && !r.height) continue
        out.push({
          ch: text[i],
          x: (r.left - rr.left) / z,
          y: (r.top - rr.top) / z,
        })
      }
    }
    // List markers are not text nodes. Their place follows each <li>'s
    // left edge and the list's gutter, so record those too.
    const items = [...surface.querySelectorAll('li')].map((el) => ({
      x: (el.getBoundingClientRect().left - rr.left) / z,
      gutter: parseFloat(getComputedStyle(el.parentElement).paddingLeft),
    }))
    return { chars: out, items }
  }, id)
}

/** Two frames: lets the shape's height sync and TipTap's mount land. */
async function settle() {
  await page.evaluate(() => document.fonts.ready.then(() =>
    new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))))
}

async function enterEdit(id) {
  await page.evaluate((shapeId) => window.__canvasStore().setEditingId(shapeId), id)
  await page.waitForSelector(`.nce-shape[data-id="${id}"] .ProseMirror`, { timeout: 5000 })
  await settle()
}

function drift(rest, edit) {
  const problems = []
  if (rest.chars.length !== edit.chars.length) {
    problems.push(`character count ${rest.chars.length} at rest vs ${edit.chars.length} editing`)
  }
  const n = Math.min(rest.chars.length, edit.chars.length)
  for (let i = 0; i < n; i++) {
    const a = rest.chars[i]
    const b = edit.chars[i]
    const dx = b.x - a.x
    const dy = b.y - a.y
    if (Math.abs(dx) > TOLERANCE_PX || Math.abs(dy) > TOLERANCE_PX) {
      problems.push(`char #${i} "${a.ch}" moved dx=${dx.toFixed(2)} dy=${dy.toFixed(2)}`)
      if (problems.length >= 5) break
    }
  }
  for (let i = 0; i < Math.min(rest.items.length, edit.items.length); i++) {
    const a = rest.items[i]
    const b = edit.items[i]
    if (Math.abs(a.x - b.x) > TOLERANCE_PX || Math.abs(a.gutter - b.gutter) > TOLERANCE_PX) {
      problems.push(`list item #${i} left ${a.x.toFixed(2)}→${b.x.toFixed(2)}, gutter ${a.gutter}→${b.gutter}px`)
      break
    }
  }
  return problems
}

for (const [surfaceName, makeShape] of Object.entries(SURFACES)) {
  for (const [fixtureName, html] of Object.entries(FIXTURES)) {
    for (const zoom of [1, 1.28]) {
      test(`${surfaceName}: ${fixtureName} stays put from selected to editing at zoom ${zoom}`, async () => {
        const id = `stay-put-${surfaceName}-${fixtureName}`.replace(/\W+/g, '-')
        await seed(id, makeShape(html), zoom)
        await settle()
        const rest = await glyphs(id)
        expect(rest?.chars.length, 'fixture renders text at rest').toBeGreaterThan(0)
        await enterEdit(id)
        const edit = await glyphs(id)
        expect(drift(rest, edit)).toEqual([])
      })
    }
  }
}
