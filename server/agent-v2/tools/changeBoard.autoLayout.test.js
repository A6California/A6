import { beforeEach, describe, expect, it } from 'vitest'
import { compileChanges } from './changeBoard.js'
import { handler as observeCanvas } from './observeCanvas.js'
import { buildSceneGraph } from '../scene/sceneContract.js'
import { compactShape } from '../../../src/runtime/canvas-bash-script.js'
import { useCanvasStore } from '../../../src/canvas-engine/core/store.js'
import { createCanvasAdapter } from '../../../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { executeEmCanvasAction } from '../../../src/services/museCanvasActionExecutor.js'
import { layoutPatches, solveLayout } from '../../../src/canvas-engine/layout/flowLayout.js'
import { serializeShape } from '../../../src/canvas-engine/export/svgSerializer.js'

/** Run a change_board call against the real native canvas store and settle flow layouts. */
async function runAndSettle(args) {
  const store = useCanvasStore.getState()
  const compiled = compileChanges(args, { shapes: store.shapes })
  expect(compiled.error, JSON.stringify(compiled.problems || compiled.error)).toBeUndefined()
  const adapter = createCanvasAdapter(null)
  const res = await executeEmCanvasAction(adapter, 'batch', {
    goal: args.goal || 'test',
    operations: compiled.operations,
  })
  expect(res.success).toBe(true)
  // Run the layout solver passes just like layoutController does on rAF.
  for (let pass = 0; pass < 6; pass++) {
    const shapes = Object.values(useCanvasStore.getState().shapes)
    const patches = layoutPatches(shapes)
    if (!patches.length) break
    useCanvasStore.getState().updateShapes(patches)
  }
  return { compiled, shapes: useCanvasStore.getState().shapes }
}

describe('change_board frame auto-layout (Em end-to-end)', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
  })

  it('converts a loose magazine board with photos into nested auto-layout frames in one batch', async () => {
    const store = useCanvasStore.getState()
    // Seed a loose magazine frame mirroring the user screenshot: outer pink frame + loose texts + 2 photos.
    store.addShape({ id: 'page', type: 'frame', x: 100, y: 100, w: 860, h: 1200, props: { label: 'Frame', background: '#FCE4EC' } })
    store.addShape({ id: 'title', type: 'text', parentId: 'page', x: 140, y: 140, w: 420, h: 36, props: { content: 'Thursday Design Edition', fontSize: 28 } })
    store.addShape({ id: 'sub', type: 'text', parentId: 'page', x: 140, y: 184, w: 420, h: 24, props: { content: '2x | Architecture + Product Highlight', fontSize: 16 } })
    store.addShape({ id: 'date', type: 'text', parentId: 'page', x: 760, y: 145, w: 120, h: 22, props: { content: 'Nov 26 2026', fontSize: 13 } })
    store.addShape({ id: 'hero', type: 'image', parentId: 'page', x: 140, y: 230, w: 600, h: 400, props: { src: 'hero.jpg', naturalWidth: 1200, naturalHeight: 800 } })
    store.addShape({ id: 'left-h', type: 'text', parentId: 'page', x: 140, y: 660, w: 300, h: 48, props: { content: 'A Modernist Home in BC', fontSize: 20 } })
    store.addShape({ id: 'left-b', type: 'text', parentId: 'page', x: 140, y: 720, w: 300, h: 260, props: { content: 'West Coast modernism...', fontSize: 15 } })
    store.addShape({ id: 'right-h', type: 'text', parentId: 'page', x: 520, y: 660, w: 300, h: 48, props: { content: 'Graham Leather Organizer', fontSize: 20 } })
    store.addShape({ id: 'right-b', type: 'text', parentId: 'page', x: 520, y: 720, w: 300, h: 160, props: { content: 'This sleek leather organizer...', fontSize: 15 } })
    store.addShape({ id: 'prod', type: 'image', parentId: 'page', x: 520, y: 900, w: 300, h: 200, props: { src: 'prod.jpg', naturalWidth: 900, naturalHeight: 600 } })

    const { compiled, shapes } = await runAndSettle({
      goal: 'Structure magazine page with nested auto-layout frames',
      changes: [
        // Turn outer frame into a vertical stack and hide its "Frame" label.
        { op: 'update', id: 'page', label: '', autoLayout: { mode: 'column', gap: 24, padding: 32 } },
        // Header row: left title stack + right date.
        { op: 'create', type: 'frame', ref: 'header', into: 'page', autoLayout: { mode: 'row', gap: 16, justify: 'space-between', align: 'start', padding: 0 } },
        { op: 'create', type: 'frame', ref: 'header-left', into: 'header', autoLayout: { mode: 'column', gap: 4, padding: 0 }, layoutItem: { grow: 1 } },
        { op: 'move', ids: ['title', 'sub'], into: 'header-left' },
        { op: 'move', ids: ['date'], into: 'header' },
        // Hero photo sits directly in page stack (2nd child after header).
        { op: 'move', ids: ['hero'], into: 'page' },
        // Two equal columns row (3rd child in page stack).
        { op: 'create', type: 'frame', ref: 'cols', into: 'page', autoLayout: { mode: 'row', gap: 24, align: 'start', padding: 0 } },
        { op: 'create', type: 'frame', ref: 'col-left', into: 'cols', autoLayout: { mode: 'column', gap: 12, padding: 0 }, layoutItem: { grow: 1 } },
        { op: 'move', ids: ['left-h', 'left-b'], into: 'col-left' },
        { op: 'create', type: 'frame', ref: 'col-right', into: 'cols', autoLayout: { mode: 'column', gap: 12, padding: 0 }, layoutItem: { grow: 1 } },
        { op: 'move', ids: ['right-h', 'right-b', 'prod'], into: 'col-right' },
      ],
    })

    const refId = (name) => compiled.created.find((c) => c.ref === name).id
    const headerId = refId('header')
    const colsId = refId('cols')
    const leftId = refId('col-left')
    const rightId = refId('col-right')

    // Outer frame hides its label, keeps its pink background, and hugs its content.
    expect(shapes.page.props.label).toBe('')
    expect(shapes.page.props.background).toBe('#FCE4EC')
    expect(shapes.page.props.layout).toMatchObject({ mode: 'stack', direction: 'column', gap: 24, padding: [32, 32, 32, 32] })

    // Nested layout frames default to transparent background and hidden label.
    expect(shapes[headerId].props.label).toBe('')
    expect(shapes[headerId].props.background).toBe('transparent')
    expect(shapes[colsId].props.background).toBe('transparent')

    // Z-order: every nested frame sits strictly ABOVE outer frame and BELOW existing content.
    expect(shapes[headerId].zIndex).toBeGreaterThan(shapes.page.zIndex)
    expect(shapes[leftId].zIndex).toBeGreaterThan(shapes[colsId].zIndex)
    expect(shapes.title.zIndex).toBeGreaterThan(shapes[headerId].zIndex)
    expect(shapes.hero.zIndex).toBeGreaterThan(shapes.page.zIndex)
    expect(shapes.prod.zIndex).toBeGreaterThan(shapes[rightId].zIndex)

    // Vertical flow order inside page: header -> hero -> cols.
    const innerW = 860 - 64 // 796
    expect(shapes[headerId].w).toBe(innerW)
    expect(shapes.hero.w).toBe(innerW)
    // Hero image preserves its 1200x800 (3:2) aspect ratio when stretched to innerW!
    expect(shapes.hero.h).toBeCloseTo(innerW / 1.5, 0)
    expect(shapes.hero.y).toBe(shapes[headerId].y + shapes[headerId].h + 24)
    expect(Math.abs(shapes[colsId].y - (shapes.hero.y + shapes.hero.h + 24))).toBeLessThanOrEqual(0.5)

    // Two equal-width columns (grow: 1) side-by-side inside cols row.
    const expectedColW = (innerW - 24) / 2 // 386
    expect(shapes[leftId].w).toBe(expectedColW)
    expect(shapes[rightId].w).toBe(expectedColW)
    expect(shapes[rightId].x).toBe(shapes[leftId].x + expectedColW + 24)
    expect(shapes[leftId].y).toBe(shapes[rightId].y)

    // Product image inside right column preserves its 900x600 (3:2) aspect ratio.
    expect(shapes.prod.w).toBe(expectedColW)
    expect(shapes.prod.h).toBeCloseTo(expectedColW / 1.5, 0)
    expect(shapes.prod.y).toBeGreaterThan(shapes['right-b'].y)

    // Scene graph stays compact (layout kind + flow-ordered regionGraph); outline and open.json expose full layout config & layoutItem.
    const scene = buildSceneGraph({ shapes, camera: { x: 0, y: 0, zoom: 1 }, pages: {} })
    const pageRow = scene.shapes.find((s) => s.id === 'page')
    expect(pageRow.label).toBeUndefined()
    expect(pageRow.layout).toBe('stack')
    const pageRegion = scene.regionGraph.regions.find((r) => r.id === 'page')
    expect(pageRegion.memberIds).toEqual([headerId, 'hero', colsId])

    const observed = await observeCanvas({ within: 'page' }, { getStoreState: () => ({ shapes, camera: { x: 0, y: 0, zoom: 1 }, pages: {} }) })
    expect(observed.outline.layoutConfig).toMatchObject({ mode: 'stack', direction: 'column', gap: 24, padding: 32 })
    const colsOutline = observed.outline.children.find((c) => c.id === colsId)
    expect(colsOutline.children.find((c) => c.id === leftId).layoutItem).toEqual({ grow: 1 })

    const compactPage = compactShape(shapes.page)
    expect(compactPage.layout).toMatchObject({ mode: 'stack', direction: 'column', gap: 24, padding: 32 })
    expect(compactShape(shapes[leftId]).layoutItem).toEqual({ grow: 1 })

    // SVG export draws nested transparent layout frames with no grey border.
    const svg = serializeShape(shapes.page, 0, 0, shapes)
    expect(svg).toContain('fill="none" stroke="none"')
  })

  it('supports adding items at end or at explicit index, partial layout updates, and clearing layout', async () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'list', type: 'frame', x: 0, y: 0, w: 300, h: 200, props: { label: 'List', layout: { mode: 'stack', direction: 'column', gap: 10, padding: 16 } } })
    store.addShape({ id: 'a', type: 'primitive', parentId: 'list', x: 16, y: 16, w: 268, h: 40, props: { geo: 'rectangle', label: 'A' } })
    store.addShape({ id: 'b', type: 'primitive', parentId: 'list', x: 16, y: 66, w: 268, h: 40, props: { geo: 'rectangle', label: 'B' } })

    // Append C at end and insert Top at index 0, plus partial autoLayout update (gap only).
    const { compiled, shapes } = await runAndSettle({
      changes: [
        { op: 'create', type: 'rectangle', ref: 'c', label: 'C', into: 'list', h: 40 },
        { op: 'create', type: 'rectangle', ref: 'top', label: 'Top', into: 'list', index: 0, h: 40 },
        { op: 'update', id: 'list', autoLayout: { gap: 20 } },
      ],
    })
    const cId = compiled.created.find((c) => c.ref === 'c').id
    const topId = compiled.created.find((c) => c.ref === 'top').id

    // Merged gap without losing padding or direction.
    expect(shapes.list.props.layout).toMatchObject({ mode: 'stack', direction: 'column', gap: 20, padding: [16, 16, 16, 16] })
    // Order: top -> a -> b -> c.
    expect(shapes[topId].y).toBe(16)
    expect(shapes.a.y).toBe(16 + 40 + 20)
    expect(shapes.b.y).toBe(16 + (40 + 20) * 2)
    expect(shapes[cId].y).toBe(16 + (40 + 20) * 3)

    // Turn auto-layout off cleanly.
    const cleared = await runAndSettle({
      changes: [{ op: 'update', id: 'list', autoLayout: 'none' }],
    })
    expect(cleared.shapes.list.props.layout).toBeNull()
  })

  it('ignores children leaving a frame in the same batch and honors index when reordering', async () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'page', type: 'frame', x: 0, y: 0, w: 600, h: 800, props: { label: 'Frame' } })
    store.addShape({ id: 't1', type: 'text', parentId: 'page', x: 20, y: 20, w: 200, h: 30, props: { content: 'Title' } })
    store.addShape({ id: 'hero', type: 'primitive', parentId: 'page', x: 20, y: 80, w: 500, h: 300, props: { geo: 'rectangle', label: 'Hero' } })
    store.addShape({ id: 'body', type: 'text', parentId: 'page', x: 20, y: 420, w: 500, h: 80, props: { content: 'Body' } })

    // Mirrors Em's real call: creates header and footer frames, moves t1/body out of page into them,
    // and places hero at index 1 in page — should land [header, hero, footer] in one batch!
    const { compiled, shapes } = await runAndSettle({
      changes: [
        { op: 'create', type: 'frame', ref: 'header', into: 'page', autoLayout: 'row' },
        { op: 'move', ids: ['t1'], into: 'header' },
        { op: 'create', type: 'frame', ref: 'footer', into: 'page', autoLayout: 'column' },
        { op: 'move', ids: ['body'], into: 'footer' },
        { op: 'move', ids: ['hero'], into: 'page', index: 1 },
        { op: 'update', id: 'page', autoLayout: { mode: 'column', gap: 20, padding: 24 } },
      ],
    })
    const headerId = compiled.created.find((c) => c.ref === 'header').id
    const footerId = compiled.created.find((c) => c.ref === 'footer').id
    expect(shapes[headerId].y).toBeLessThan(shapes.hero.y)
    expect(shapes.hero.y).toBeLessThan(shapes[footerId].y)

    // Reordering an existing child of a layout frame to index 0 moves it to the top.
    const reordered = await runAndSettle({
      changes: [{ op: 'move', ids: [footerId], into: 'page', index: 0 }],
    })
    expect(reordered.shapes[footerId].y).toBeLessThan(reordered.shapes[headerId].y)
  })

  it('resolves frame color words and transparent fill on create', async () => {
    const { compiled, shapes } = await runAndSettle({
      changes: [
        { op: 'create', type: 'frame', ref: 'card', label: '', color: 'pink', autoLayout: 'column', w: 400 },
        { op: 'create', type: 'frame', ref: 'inner', into: 'card', color: 'none', autoLayout: 'row' },
      ],
    })
    const cardId = compiled.created.find((c) => c.ref === 'card').id
    const innerId = compiled.created.find((c) => c.ref === 'inner').id
    expect(shapes[cardId].props.label).toBe('')
    expect(shapes[cardId].props.background).toMatch(/^#/)
    expect(shapes[innerId].props.background).toBe('transparent')

    // Updating an existing frame's color to "none" clears to transparent and confirms cleanly.
    const cleared = await runAndSettle({
      changes: [{ op: 'update', id: cardId, color: 'none' }],
    })
    expect(cleared.shapes[cardId].props.background).toBe('transparent')
  })

  it('preserves image aspect ratio in solveLayout unless layoutItem.aspect overrides it', () => {
    const shapes = [
      { id: 'f', type: 'frame', x: 0, y: 0, w: 400, h: 300, props: { layout: { mode: 'stack', padding: 0, gap: 10 } } },
      { id: 'img1', type: 'image', parentId: 'f', x: 0, y: 0, w: 200, h: 100, props: { naturalWidth: 1600, naturalHeight: 800 } },
      { id: 'img2', type: 'image', parentId: 'f', x: 0, y: 200, w: 200, h: 100, props: { naturalWidth: 1600, naturalHeight: 800, layoutItem: { aspect: 1 } } },
    ]
    const out = solveLayout(shapes, 'f')
    expect(out.get('img1')).toEqual({ x: 0, y: 0, w: 400, h: 200 })
    expect(out.get('img2')).toEqual({ x: 0, y: 210, w: 400, h: 400 })
  })
})
