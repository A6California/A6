/**
 * `a6 capture --board` with no A6 window open writes the reference tray into
 * the board file. It uses the board engine, the same code the open window
 * runs, so a tray lands the same whether the board is open or closed.
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { compileReferenceTray, stageReferenceTray } from '../src/commands/capture.js'
import { initVault } from '../src/commands/init.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { executeLocalAction } from '../src/services/museLocalClient.js'
import { createProjectBoard, loadCanvas, saveCanvas } from '../src/storage/store.js'
import { tempCtx } from './helpers.js'

const BOARD = { kind: 'project', id: 'quiet-references' }
const ITEMS = [
  { kind: 'image', src: 'a6-asset://' + 'a'.repeat(64), alt: 'Hero. Fixture Press', section: 'Hero', page: { url: 'https://fixture.test/story', kind: 'crop', capturedAt: '2026-12-21T00:00:00.000Z' } },
  { kind: 'image', src: 'a6-asset://' + 'b'.repeat(64), alt: 'Pricing. Fixture Press', section: 'Pricing', page: { url: 'https://fixture.test/story', kind: 'crop', capturedAt: '2026-12-21T00:00:00.000Z' } },
  { kind: 'image', src: 'a6-asset://' + 'c'.repeat(64), alt: 'Fixture Two', section: 'References', page: { url: 'https://fixture.test/two', kind: 'fold', capturedAt: '2026-12-21T00:00:00.000Z' } },
]

/** A tray's ids carry a stamp made when it is compiled: compare trays with the stamp taken out. */
const withoutStamp = (value) => JSON.parse(JSON.stringify(value).replace(/tray-[a-z0-9]+-/g, 'tray-'))
const byId = (shapes) => Object.fromEntries(Object.values(shapes).map((shape) => [shape.id, shape]).sort(([a], [b]) => a.localeCompare(b)))

describe('a6 capture: a tray written to a closed board', () => {
  const clean = []
  let vault
  let ctx
  beforeEach(async () => {
    ({ vault, ctx } = await tempCtx())
    clean.push(join(vault, '..'))
    await initVault(vault, ctx)
    await createProjectBoard(vault, { title: 'Quiet references' }, ctx)
    // Something is on the board already, high in the stack.
    const empty = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    await saveCanvas(vault, {
      ...BOARD,
      snapshot: {
        ...empty.document,
        shapes: {
          before: { id: 'before', type: 'note', pageId: empty.document.currentPageId, parentId: null, x: 0, y: 0, w: 240, h: 240, rotation: 0, locked: false, zIndex: 7, props: { content: 'Here before' }, meta: {} },
        },
      },
      expectedRev: empty.contentRev,
    }, ctx)
    useCanvasStore.getState().reset()
    history.clear()
  })
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((path) => rm(path, { recursive: true, force: true })))
  })

  it('makes the same items an open window makes from the same tray', async () => {
    const start = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    const tray = await stageReferenceTray(vault, { board: BOARD, title: 'Quiet references', items: ITEMS, ctx: { ...ctx, place: 'file' } })
    expect(tray).toMatchObject({ delivered: false, wroteFile: true })
    const file = (await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)).document

    // The open window, from the same board, with the same tray.
    useCanvasStore.setState({ shapes: structuredClone(start.document.shapes), currentPageId: start.document.currentPageId })
    const compiled = compileReferenceTray({ storeState: { shapes: start.document.shapes, currentPageId: start.document.currentPageId }, title: 'Quiet references', items: ITEMS })
    const answer = await executeLocalAction(createCanvasAdapter(null), 'batch', { batch: { goal: 'Reference tray', operations: compiled.operations } })
    expect(answer.success).toBe(true)
    const inWindow = JSON.parse(JSON.stringify(useCanvasStore.getState().shapes))

    expect(Object.keys(file.shapes).length).toBe(compiled.operations.length + 1)
    expect(withoutStamp(byId(file.shapes))).toEqual(withoutStamp(byId(inWindow)))
  })

  it('stacks the tray as the window does, on the board\'s page, and keeps what was there', async () => {
    const tray = await stageReferenceTray(vault, { board: BOARD, title: 'Quiet references', items: ITEMS, ctx: { ...ctx, place: 'file' } })
    const loaded = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    const shapes = loaded.document.shapes
    expect(shapes.before).toMatchObject({ zIndex: 7, props: { content: 'Here before' } })
    const made = Object.values(shapes).filter((shape) => shape.id !== 'before')
    // As in the window: a new frame goes behind what is there, and what it holds goes on top.
    const frame = made.find((shape) => shape.type === 'frame')
    const inside = made.filter((shape) => shape !== frame)
    expect(frame.zIndex).toBeLessThan(7)
    expect(inside.every((shape) => shape.zIndex > 7 && shape.parentId === frame.id)).toBe(true)
    expect(new Set(made.map((shape) => shape.zIndex)).size).toBe(made.length)
    expect(made.every((shape) => shape.pageId === loaded.document.currentPageId)).toBe(true)

    // The answer names the frame and the pictures, and the view points at the tray.
    expect(shapes[tray.frameId]).toMatchObject({ type: 'frame', props: { label: 'Quiet references' } })
    expect(tray.imageIds).toHaveLength(ITEMS.length)
    expect(tray.imageIds.map((id) => shapes[id].props.src)).toEqual(ITEMS.map((item) => item.src))
    expect(loaded.view.camera.z).toBeGreaterThan(0)
  })
})
