/**
 * Compound note grids must avoid occupied mixed-media content.
 *
 * Seeds a dense left/center image cluster on /canvas-bench, compiles an
 * eight-note createNotesAroundAnchors program, and asserts the packer lands
 * in the open right-side workspace. Applies compiled creates via
 * window.__canvasStore (local bench has no __executeEmAction).
 */
import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { compileCanvasProgram } from '../../server/agent-v2/canvas-program/compile.js'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const ARTIFACT_DIR = process.env.CURSOR_ARTIFACTS_DIR
  || path.join(process.cwd(), 'test-results', 'note-grid-occupancy')

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true })
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(400)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
}

function denseBoardShapes() {
  return [
    {
      id: 'img:lecture-hero',
      type: 'image',
      x: 120,
      y: 100,
      w: 420,
      h: 280,
      props: {
        alt: 'LECTURE CLUSTER hero collage',
        src: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='420' height='280'%3E%3Crect width='100%25' height='100%25' fill='%23c4a484'/%3E%3Ctext x='50%25' y='50%25' fill='white' font-size='28' text-anchor='middle' dominant-baseline='middle'%3ELECTURE CLUSTER%3C/text%3E%3C/svg%3E",
      },
      meta: { visualSummary: 'LECTURE CLUSTER mixed media hero' },
    },
    {
      id: 'img:slide-a',
      type: 'image',
      x: 560,
      y: 100,
      w: 360,
      h: 220,
      props: {
        alt: 'Lecture slide A',
        src: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='360' height='220'%3E%3Crect width='100%25' height='100%25' fill='%237d8b99'/%3E%3Ctext x='50%25' y='50%25' fill='white' font-size='22' text-anchor='middle' dominant-baseline='middle'%3ESlide A%3C/text%3E%3C/svg%3E",
      },
    },
    {
      id: 'img:slide-b',
      type: 'image',
      x: 120,
      y: 400,
      w: 360,
      h: 240,
      props: {
        alt: 'Lecture slide B',
        src: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='360' height='240'%3E%3Crect width='100%25' height='100%25' fill='%236b7c6a'/%3E%3Ctext x='50%25' y='50%25' fill='white' font-size='22' text-anchor='middle' dominant-baseline='middle'%3ESlide B%3C/text%3E%3C/svg%3E",
      },
    },
    {
      id: 'img:slide-c',
      type: 'image',
      x: 500,
      y: 360,
      w: 400,
      h: 280,
      props: {
        alt: 'Lecture slide C',
        src: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='280'%3E%3Crect width='100%25' height='100%25' fill='%238b6b6b'/%3E%3Ctext x='50%25' y='50%25' fill='white' font-size='22' text-anchor='middle' dominant-baseline='middle'%3ESlide C%3C/text%3E%3C/svg%3E",
      },
    },
    {
      id: 'img:slide-d',
      type: 'image',
      x: 120,
      y: 660,
      w: 780,
      h: 220,
      props: {
        alt: 'Lecture footer strip',
        src: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='780' height='220'%3E%3Crect width='100%25' height='100%25' fill='%235c6b7a'/%3E%3Ctext x='50%25' y='50%25' fill='white' font-size='22' text-anchor='middle' dominant-baseline='middle'%3EFooter strip%3C/text%3E%3C/svg%3E",
      },
    },
    {
      id: 'card:notes',
      type: 'card',
      x: 40,
      y: 100,
      w: 60,
      h: 700,
      props: { content: 'Left rail' },
    },
    {
      id: 'note:seed',
      type: 'note',
      x: 720,
      y: 680,
      w: 150,
      h: 150,
      props: { content: 'Seed sticky', color: 'yellow' },
    },
  ]
}

function rectsOverlap(a, b, gap = 24) {
  return !(
    a.x + a.w + gap <= b.x
    || b.x + b.w + gap <= a.x
    || a.y + a.h + gap <= b.y
    || b.y + b.h + gap <= a.y
  )
}

test('eight-note grid avoids dense mixed-media occupancy (before/after evidence)', async () => {
  await resetCanvas()

  const board = denseBoardShapes()
  await page.evaluate((shapes) => {
    const store = window.__canvasStore()
    const existing = Object.keys(store.shapes || {})
    if (existing.length) store.deleteShapes(existing)
    for (const shape of shapes) store.addShape(shape)
    store.zoomToFit?.(window.innerWidth, window.innerHeight)
  }, board)
  await page.waitForTimeout(400)

  const beforePath = path.join(ARTIFACT_DIR, '01-before-dense-board.png')
  await page.screenshot({ path: beforePath, fullPage: false })

  const storeState = await page.evaluate(() => {
    const store = window.__canvasStore()
    return {
      shapes: store.shapes,
      camera: store.camera,
      pages: {},
      selectedIds: [],
    }
  })

  const compiled = compileCanvasProgram({
    mode: 'commit',
    storeState,
    viewport: { x: 0, y: 0, width: 1440, height: 900 },
    contentBounds: { x: 80, y: 80, width: 900, height: 900 },
    program: {
      version: 1,
      anchors: [{ label: 'LECTURE CLUSTER' }],
      steps: [{
        op: 'createNotesAroundAnchors',
        countPerAnchor: 8,
        noteSize: { w: 150, h: 150 },
        layout: { type: 'grid', side: 'right', columns: 2, gap: 24, offsetX: 40 },
        content: {
          'LECTURE CLUSTER': [
            'Hook', 'Thesis', 'Story', 'Evidence',
            'Analogy', 'Question', 'Recap', 'Call to action',
          ],
        },
      }],
    },
  })

  expect(compiled.ok).toBe(true)
  expect(compiled.operations).toHaveLength(8)
  expect(['collision-avoided', 'preferred']).toContain(compiled.plannedAnchors[0].placement.quality)

  const createdIds = await page.evaluate((ops) => {
    const store = window.__canvasStore()
    const ids = []
    for (const [index, op] of ops.entries()) {
      const config = op.params?.config || {}
      const id = config.id || `grid-note-${index}`
      store.addShape({
        id,
        type: 'note',
        x: config.x,
        y: config.y,
        w: config.w ?? 150,
        h: config.h ?? 150,
        props: {
          content: config.text || config.content || '',
          color: config.color || 'yellow',
          variant: 'sticky',
        },
      })
      ids.push(id)
    }
    store.setSelection(ids)
    store.zoomToFit?.(window.innerWidth, window.innerHeight)
    return ids
  }, compiled.operations)

  expect(createdIds).toHaveLength(8)
  await page.waitForTimeout(500)

  const afterPath = path.join(ARTIFACT_DIR, '02-after-note-grid-right.png')
  await page.screenshot({ path: afterPath, fullPage: false })

  const geometry = await page.evaluate((ids) => {
    const store = window.__canvasStore()
    const notes = ids.map(id => store.shapes[id]).filter(Boolean)
    const occupied = Object.values(store.shapes || {})
      .filter(shape => shape && !ids.includes(shape.id) && !['frame', 'group', 'arrow', 'line', 'draw'].includes(shape.type))
      .map(shape => ({
        id: shape.id,
        type: shape.type,
        x: shape.x,
        y: shape.y,
        w: shape.w ?? shape.width ?? 0,
        h: shape.h ?? shape.height ?? 0,
      }))
    return {
      notes: notes.map(shape => ({
        id: shape.id,
        x: shape.x,
        y: shape.y,
        w: shape.w,
        h: shape.h,
        text: shape.props?.content || shape.props?.text || '',
      })),
      occupied,
    }
  }, createdIds)

  const minX = Math.min(...geometry.notes.map(note => note.x))
  expect(minX).toBeGreaterThanOrEqual(960)

  for (const note of geometry.notes) {
    for (const other of geometry.occupied) {
      expect(
        rectsOverlap(note, other, 24),
        `${note.id} overlaps ${other.id} (${other.type})`,
      ).toBe(false)
    }
  }

  expect(fs.statSync(beforePath).size).toBeGreaterThan(10_000)
  expect(fs.statSync(afterPath).size).toBeGreaterThan(10_000)
})
