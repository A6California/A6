// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  VIEWPORT_CULL_PAD,
  filterVisibleShapes,
  shapeCellBounds,
  shapeIntersectsViewport,
  transferSpatialGrid,
} from '../src/canvas-engine/utils/viewportCull.js'
import { derivePageShapes, deriveSelectedShapes } from '../src/canvas-engine/utils/pageShapesIndex.js'
import { ShapeLayer } from '../src/canvas-engine/rendering/ShapeLayer.jsx'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function createRng(seed) {
  let state = seed >>> 0
  return () => {
    state = (1664525 * state + 1013904223) >>> 0
    return state / 4294967296
  }
}

function bruteForcePageShapes(shapesMap, currentPageId) {
  const allShapes = Object.values(shapesMap || {})
    .filter((sh) => sh && sh.pageId === currentPageId)
    .sort((a, b) => a.zIndex - b.zIndex)
  return {
    allShapes,
    shapes: allShapes.filter((s) => s.type !== 'arrow'),
    arrows: allShapes.filter((s) => s.type === 'arrow'),
    lines: allShapes.filter((s) => s.type === 'line'),
  }
}

function bruteForceSelectedShapes(allShapes, selectedIds) {
  return allShapes.filter((s) => selectedIds.has(s.id))
}

function bruteForceVisible(shapes, viewport, { pad = VIEWPORT_CULL_PAD, keepIds } = {}) {
  const keep = keepIds instanceof Set ? keepIds : new Set(keepIds || [])
  return (shapes || []).filter((shape) => keep.has(shape.id) || shapeIntersectsViewport(shape, viewport, pad))
}

function expectExactArrayParity(actual, expected) {
  expect(actual.length).toBe(expected.length)
  for (let i = 0; i < expected.length; i += 1) {
    expect(actual[i]).toBe(expected[i])
  }
}

function assertPageIndexParity(derived, shapesMap, currentPageId, selectedIds) {
  const expected = bruteForcePageShapes(shapesMap, currentPageId)
  expectExactArrayParity(derived.allShapes, expected.allShapes)
  expectExactArrayParity(derived.shapes, expected.shapes)
  expectExactArrayParity(derived.arrows, expected.arrows)
  expectExactArrayParity(derived.lines, expected.lines)

  const expectedSelected = bruteForceSelectedShapes(expected.allShapes, selectedIds)
  const actualSelected = deriveSelectedShapes(shapesMap, selectedIds, currentPageId, derived.allIdxById)
  expectExactArrayParity(actualSelected, expectedSelected)
}

function makeBoardMap() {
  return {
    n1: { id: 'n1', pageId: 'page-1', type: 'note', x: 100, y: 120, w: 200, h: 160, zIndex: 1, props: { content: 'A' } },
    n2: { id: 'n2', pageId: 'page-1', type: 'note', x: 380, y: 120, w: 200, h: 160, zIndex: 2, props: { content: 'B' } },
    l1: { id: 'l1', pageId: 'page-1', type: 'line', x: 120, y: 320, w: 180, h: 20, zIndex: 3, props: {} },
    a1: { id: 'a1', pageId: 'page-1', type: 'arrow', x: 150, y: 150, w: 220, h: 40, zIndex: 4, props: {} },
    p2: { id: 'p2', pageId: 'page-2', type: 'note', x: 50, y: 50, w: 160, h: 120, zIndex: 1, props: { content: 'Page 2' } },
  }
}

describe('pageShapesIndex: derivePageShapes & deriveSelectedShapes parity', () => {
  it('returns the same result object when shapesMap and currentPageId are unchanged', () => {
    const map = makeBoardMap()
    const first = derivePageShapes(null, map, 'page-1')
    const second = derivePageShapes(first, map, 'page-1')
    expect(second).toBe(first)
    assertPageIndexParity(second, map, 'page-1', new Set(['n1', 'a1']))
  })

  it('patches moves/resizes/props incrementally and preserves unchanged bucket references', () => {
    const map0 = makeBoardMap()
    const s0 = derivePageShapes(null, map0, 'page-1')

    // Drag a note: shapes & allShapes update, arrows & lines preserve exact references
    const map1 = {
      ...map0,
      n1: { ...map0.n1, x: 135, y: 145, w: 210, props: { content: 'A moved' } },
    }
    const s1 = derivePageShapes(s0, map1, 'page-1')
    assertPageIndexParity(s1, map1, 'page-1', new Set(['n1', 'n2']))
    expect(s1.allShapes).not.toBe(s0.allShapes)
    expect(s1.shapes).not.toBe(s0.shapes)
    expect(s1.arrows).toBe(s0.arrows)
    expect(s1.lines).toBe(s0.lines)
    expect(s1.allIdxById).toBe(s0.allIdxById)
    expect(s1.shapeIdxById).toBe(s0.shapeIdxById)

    // Drag an arrow: arrows & allShapes update, shapes & lines preserve exact references
    const map2 = {
      ...map1,
      a1: { ...map1.a1, x: 180, y: 190 },
    }
    const s2 = derivePageShapes(s1, map2, 'page-1')
    assertPageIndexParity(s2, map2, 'page-1', new Set(['a1']))
    expect(s2.shapes).toBe(s1.shapes)
    expect(s2.lines).toBe(s1.lines)
    expect(s2.arrows).not.toBe(s1.arrows)

    // Drag a line: shapes, lines & allShapes update, arrows preserve exact reference
    const map3 = {
      ...map2,
      l1: { ...map2.l1, x: 160, y: 340 },
    }
    const s3 = derivePageShapes(s2, map3, 'page-1')
    assertPageIndexParity(s3, map3, 'page-1', new Set(['l1', 'n2']))
    expect(s3.arrows).toBe(s2.arrows)
    expect(s3.shapes).not.toBe(s2.shapes)
    expect(s3.lines).not.toBe(s2.lines)
  })

  it('preserves all 4 array references when only shapes on another page change', () => {
    const map0 = makeBoardMap()
    const s0 = derivePageShapes(null, map0, 'page-1')

    const map1 = {
      ...map0,
      p2: { ...map0.p2, x: 300, y: 400 },
    }
    const s1 = derivePageShapes(s0, map1, 'page-1')
    expect(s1.allShapes).toBe(s0.allShapes)
    expect(s1.shapes).toBe(s0.shapes)
    expect(s1.arrows).toBe(s0.arrows)
    expect(s1.lines).toBe(s0.lines)
    assertPageIndexParity(s1, map1, 'page-1', new Set(['p2', 'n1']))
  })

  it('falls back to full rebuild on zIndex, type, addition, deletion, replace, and page changes', () => {
    const map0 = makeBoardMap()
    let prev = derivePageShapes(null, map0, 'page-1')
    const sel = new Set(['n1', 'n2', 'l1', 'a1', 'p2'])

    // zIndex reorder
    const mapZ = { ...map0, n1: { ...map0.n1, zIndex: 10 } }
    prev = derivePageShapes(prev, mapZ, 'page-1')
    assertPageIndexParity(prev, mapZ, 'page-1', sel)

    // type change: note -> arrow, line -> arrow, arrow -> note
    const mapType = {
      ...mapZ,
      n2: { ...mapZ.n2, type: 'arrow' },
      l1: { ...mapZ.l1, type: 'note' },
      a1: { ...mapZ.a1, type: 'line' },
    }
    prev = derivePageShapes(prev, mapType, 'page-1')
    assertPageIndexParity(prev, mapType, 'page-1', sel)

    // addition
    const mapAdd = {
      ...mapType,
      n3: { id: 'n3', pageId: 'page-1', type: 'note', x: 0, y: 0, w: 100, h: 100, zIndex: 0 },
    }
    prev = derivePageShapes(prev, mapAdd, 'page-1')
    assertPageIndexParity(prev, mapAdd, 'page-1', sel)

    // deletion
    const mapDel = { ...mapAdd }
    delete mapDel.n3
    prev = derivePageShapes(prev, mapDel, 'page-1')
    assertPageIndexParity(prev, mapDel, 'page-1', sel)

    // simultaneous delete + add preserving total key count
    const mapSwapKey = { ...mapDel }
    delete mapSwapKey.n2
    mapSwapKey.n4 = { id: 'n4', pageId: 'page-1', type: 'note', x: 40, y: 40, w: 100, h: 100, zIndex: 5 }
    prev = derivePageShapes(prev, mapSwapKey, 'page-1')
    assertPageIndexParity(prev, mapSwapKey, 'page-1', new Set(['n1', 'n4']))

    // move shape across pages
    const mapMovePage = {
      ...mapSwapKey,
      n1: { ...mapSwapKey.n1, pageId: 'page-2' },
    }
    prev = derivePageShapes(prev, mapMovePage, 'page-1')
    assertPageIndexParity(prev, mapMovePage, 'page-1', new Set(['n1', 'n4']))

    // page switch
    prev = derivePageShapes(prev, mapMovePage, 'page-2')
    assertPageIndexParity(prev, mapMovePage, 'page-2', new Set(['n1', 'p2']))
  })

  it('handles deriveSelectedShapes for 0, 1, multiple, tied zIndex, off-page, and missing ids', () => {
    const map = {
      s1: { id: 's1', pageId: 'page-1', type: 'note', zIndex: 5 },
      s2: { id: 's2', pageId: 'page-1', type: 'note', zIndex: 5 },
      s3: { id: 's3', pageId: 'page-1', type: 'note', zIndex: 2 },
      other: { id: 'other', pageId: 'page-2', type: 'note', zIndex: 1 },
    }
    const derived = derivePageShapes(null, map, 'page-1')
    expect(deriveSelectedShapes(map, new Set(), 'page-1')).toEqual([])
    expect(deriveSelectedShapes(map, new Set(['missing', 'other']), 'page-1')).toEqual([])
    expect(deriveSelectedShapes(map, new Set(['s1']), 'page-1')).toEqual([map.s1])

    // 3-arg zIndex sort
    const threeArg = deriveSelectedShapes(map, new Set(['s1', 's3']), 'page-1')
    expect(threeArg.map((s) => s.id)).toEqual(['s3', 's1'])

    // 4-arg index sort preserves exact allShapes tie-break order regardless of Set insertion order
    const fourArgReverse = deriveSelectedShapes(map, new Set(['s2', 's1', 's3', 'other', 'missing']), 'page-1', derived.allIdxById)
    expectExactArrayParity(fourArgReverse, bruteForceSelectedShapes(derived.allShapes, new Set(['s2', 's1', 's3'])))
  })

  it('handles Object.create(null) maps and prototype-named shape ids safely', () => {
    const map0 = Object.assign(Object.create(null), {
      constructor: { id: 'constructor', pageId: 'page-1', type: 'note', x: 0, y: 0, w: 100, h: 100, zIndex: 1 },
      toString: { id: 'toString', pageId: 'page-1', type: 'note', x: 10, y: 10, w: 100, h: 100, zIndex: 2 },
    })
    const s0 = derivePageShapes(null, map0, 'page-1')
    assertPageIndexParity(s0, map0, 'page-1', new Set(['constructor', 'toString']))

    const map1 = {
      constructor: { ...map0.constructor, x: 25 },
      toString: map0.toString,
    }
    const s1 = derivePageShapes(s0, map1, 'page-1')
    assertPageIndexParity(s1, map1, 'page-1', new Set(['constructor', 'toString']))

    // Adding a prototype-named key not present in prev triggers rebuild
    const map2 = {
      constructor: map1.constructor,
      valueOf: { id: 'valueOf', pageId: 'page-1', type: 'note', x: 30, y: 30, w: 100, h: 100, zIndex: 3 },
    }
    const s2 = derivePageShapes(s1, map2, 'page-1')
    assertPageIndexParity(s2, map2, 'page-1', new Set(['constructor', 'valueOf']))
  })

  it('matches brute-force across an 80-step randomized sequence of canvas mutations', () => {
    const rand = createRng(20261217)
    const types = ['note', 'primitive', 'line', 'arrow', 'frame']
    const pages = ['page-1', 'page-2']
    let shapesMap = {}
    let nextId = 1
    for (let i = 0; i < 40; i += 1) {
      const id = `shape-${nextId++}`
      shapesMap[id] = {
        id,
        pageId: pages[i % 2],
        type: types[i % types.length],
        x: Math.round(rand() * 1000),
        y: Math.round(rand() * 1000),
        w: 100,
        h: 80,
        zIndex: i,
        props: { content: id },
      }
    }
    let currentPageId = 'page-1'
    let prev = derivePageShapes(null, shapesMap, currentPageId)

    for (let step = 0; step < 80; step += 1) {
      const op = step % 7
      const nextMap = { ...shapesMap }
      const keys = Object.keys(nextMap)
      if (op <= 2 && keys.length > 0) {
        const k = keys[Math.floor(rand() * keys.length)]
        nextMap[k] = { ...nextMap[k], x: nextMap[k].x + 17, y: nextMap[k].y - 9 }
      } else if (op === 3 && keys.length > 0) {
        const k = keys[Math.floor(rand() * keys.length)]
        nextMap[k] = { ...nextMap[k], zIndex: Math.floor(rand() * 60) }
      } else if (op === 4 && keys.length > 0) {
        const k = keys[Math.floor(rand() * keys.length)]
        nextMap[k] = { ...nextMap[k], type: types[Math.floor(rand() * types.length)] }
      } else if (op === 5) {
        const id = `shape-${nextId++}`
        nextMap[id] = {
          id,
          pageId: pages[Math.floor(rand() * pages.length)],
          type: types[Math.floor(rand() * types.length)],
          x: 50,
          y: 50,
          w: 90,
          h: 90,
          zIndex: Math.floor(rand() * 60),
        }
      } else if (op === 6 && keys.length > 5) {
        const k = keys[Math.floor(rand() * keys.length)]
        delete nextMap[k]
      }
      if (step % 19 === 0) currentPageId = currentPageId === 'page-1' ? 'page-2' : 'page-1'
      shapesMap = nextMap
      prev = derivePageShapes(prev, shapesMap, currentPageId)
      const sel = new Set(Object.keys(shapesMap).filter(() => rand() < 0.2))
      assertPageIndexParity(prev, shapesMap, currentPageId, sel)
    }
  })
})

describe('viewportCull: shapeCellBounds & transferSpatialGrid', () => {
  it('computes cell bounds and returns null for invalid/negative/oversized shapes', () => {
    expect(shapeCellBounds(null)).toBeNull()
    expect(shapeCellBounds(undefined)).toBeNull()
    expect(shapeCellBounds({ id: 'a', x: 0, y: 0, w: 511, h: 511 })).toEqual({ minCx: 0, maxCx: 0, minCy: 0, maxCy: 0 })
    expect(shapeCellBounds({ id: 'b', x: 0, y: 0, w: 512, h: 512 })).toEqual({ minCx: 0, maxCx: 1, minCy: 0, maxCy: 1 })
    expect(shapeCellBounds({ id: 'c', x: -512, y: -1, w: 511, h: 1 })).toEqual({ minCx: -1, maxCx: -1, minCy: -1, maxCy: 0 })
    expect(shapeCellBounds({ id: 'd', x: Number.POSITIVE_INFINITY, y: 0, w: 100, h: 100 })).toBeNull()
    expect(shapeCellBounds({ id: 'd-nan', x: Number.NaN, y: 0, w: 100, h: 100 })).toEqual({ minCx: 0, maxCx: 0, minCy: 0, maxCy: 0 })
    expect(shapeCellBounds({ id: 'e', x: 0, y: 0, w: -1, h: 100 })).toBeNull()
    expect(shapeCellBounds({ id: 'f', x: 0, y: 0, w: 100, h: -1 })).toBeNull()
    expect(shapeCellBounds({ id: 'wide', x: 0, y: 0, w: 10000, h: 100 })).toBeNull()
    expect(shapeCellBounds({ id: 'big', x: 0, y: 0, w: 2500, h: 2500 })).toBeNull()
  })

  it('reuses spatial grid inside a 512px cell and rebuilds cleanly when crossing cell boundaries', () => {
    const shapesMap0 = {}
    for (let i = 0; i < 180; i += 1) {
      const id = `n-${i}`
      shapesMap0[id] = {
        id,
        pageId: 'page-1',
        type: 'note',
        x: 1000 + (i % 15) * 600,
        y: 1000 + Math.floor(i / 15) * 600,
        w: 160,
        h: 120,
        zIndex: i,
      }
    }
    // Target shape inside cell (0,0): x=[50..210], y=[50..170]
    shapesMap0['n-0'] = { id: 'n-0', pageId: 'page-1', type: 'note', x: 50, y: 50, w: 160, h: 120, zIndex: 0 }
    // Oversized shape: spans > 16 cells
    shapesMap0['oversized'] = { id: 'oversized', pageId: 'page-1', type: 'frame', x: 100, y: 100, w: 9000, h: 120, zIndex: 180 }

    const p0 = derivePageShapes(null, shapesMap0, 'page-1')
    // Populate spatialGridCache for p0.shapes
    const vpOrigin = { x: 0, y: 0, w: 300, h: 300 }
    expectExactArrayParity(
      filterVisibleShapes(p0.shapes, vpOrigin, { pad: 0 }),
      bruteForceVisible(p0.shapes, vpOrigin, { pad: 0 }),
    )

    // Guard cases for transferSpatialGrid
    expect(transferSpatialGrid([], [], [0])).toBe(false)
    expect(transferSpatialGrid(p0.shapes, p0.shapes.slice(), [])).toBe(false)
    expect(transferSpatialGrid(p0.shapes, p0.shapes.slice(0, -1), [0])).toBe(false)

    // 1. Move n-0 within cell (0,0): x=50..210 -> x=290..450 (still inside [0..511])
    const shapesMap1 = {
      ...shapesMap0,
      'n-0': { ...shapesMap0['n-0'], x: 290 },
    }
    const p1 = derivePageShapes(p0, shapesMap1, 'page-1')
    // Check live coordinates are queried even on transferred grid: vpClip excludes x=290..450? Wait:
    // vpLeft=[0..250] sees n-0 at x=50, NOT at x=290! vpRight=[260..500] sees n-0 at x=290!
    for (const vp of [{ x: 0, y: 0, w: 250, h: 250 }, { x: 260, y: 0, w: 240, h: 250 }, vpOrigin]) {
      expectExactArrayParity(
        filterVisibleShapes(p1.shapes, vp, { pad: 0 }),
        bruteForceVisible(p1.shapes, vp, { pad: 0 }),
      )
    }

    // Explicitly verify transferSpatialGrid returns true on same-cell move and false on id mismatch / null
    const cloneSameCell = p1.shapes.slice()
    cloneSameCell[0] = { ...p1.shapes[0], x: 300 }
    expect(transferSpatialGrid(p1.shapes, cloneSameCell, [0])).toBe(true)

    const cloneDifferentId = p1.shapes.slice()
    cloneDifferentId[0] = { ...p1.shapes[0], id: 'other-id' }
    expect(transferSpatialGrid(p1.shapes, cloneDifferentId, [0])).toBe(false)

    const cloneNull = p1.shapes.slice()
    cloneNull[0] = null
    expect(transferSpatialGrid(p1.shapes, cloneNull, [0])).toBe(false)

    // 2. Move n-0 across the 512px boundary: x=290..450 -> x=600..760 (cell 1)
    const shapesMap2 = {
      ...shapesMap1,
      'n-0': { ...shapesMap1['n-0'], x: 600 },
    }
    const cloneCrossCell = p1.shapes.slice()
    cloneCrossCell[0] = shapesMap2['n-0']
    expect(transferSpatialGrid(p1.shapes, cloneCrossCell, [0])).toBe(false)

    const p2 = derivePageShapes(p1, shapesMap2, 'page-1')
    for (const vp of [{ x: 550, y: 0, w: 300, h: 300 }, { x: 0, y: 0, w: 500, h: 300 }]) {
      expectExactArrayParity(
        filterVisibleShapes(p2.shapes, vp, { pad: 0 }),
        bruteForceVisible(p2.shapes, vp, { pad: 0 }),
      )
    }
    // Populate cache for p2.shapes before next transfer test
    filterVisibleShapes(p2.shapes, vpOrigin, { pad: 0 })

    // 3. Oversized shape moving while remaining oversized transfers grid cleanly
    const ovIdx = p2.shapeIdxById.get('oversized')
    const cloneOversizedStay = p2.shapes.slice()
    cloneOversizedStay[ovIdx] = { ...p2.shapes[ovIdx], x: 5000, w: 9200 }
    expect(transferSpatialGrid(p2.shapes, cloneOversizedStay, [ovIdx])).toBe(true)
    expectExactArrayParity(
      filterVisibleShapes(cloneOversizedStay, vpOrigin, { pad: 0 }),
      bruteForceVisible(cloneOversizedStay, vpOrigin, { pad: 0 }),
    )
    expectExactArrayParity(
      filterVisibleShapes(cloneOversizedStay, { x: 5000, y: 50, w: 300, h: 300 }, { pad: 0 }),
      bruteForceVisible(cloneOversizedStay, { x: 5000, y: 50, w: 300, h: 300 }, { pad: 0 }),
    )

    // 4. Oversized -> normal and normal -> oversized transitions return false
    const cloneShrink = cloneOversizedStay.slice()
    cloneShrink[ovIdx] = { ...cloneOversizedStay[ovIdx], w: 200 }
    expect(transferSpatialGrid(cloneOversizedStay, cloneShrink, [ovIdx])).toBe(false)

    const cloneGrow = p2.shapes.slice()
    cloneGrow[0] = { ...p2.shapes[0], w: 9500 }
    expect(transferSpatialGrid(p2.shapes, cloneGrow, [0])).toBe(false)
  })
})

describe('ShapeLayer: shapesMap prop and fallback parity', () => {
  let host
  let root

  beforeEach(() => {
    useCanvasStore.getState().reset()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
  })

  function mountLayer(shapes, shapesMapProp) {
    const props = {
      shapes,
      selectedIds: new Set(),
      onShapePointerDown: () => {},
      onLineBodyStart: () => {},
    }
    if (shapesMapProp !== undefined) props.shapesMap = shapesMapProp
    act(() => {
      root.render(React.createElement(ShapeLayer, props))
    })
  }

  function readRenderedSummary() {
    const nodes = Array.from(host.querySelectorAll('.nce-shape'))
    return nodes.map((el) => ({
      id: el.dataset.id,
      left: el.style.left,
      top: el.style.top,
      clipPath: el.style.clipPath,
    }))
  }

  it('renders identical shapes, frame clips, and collapsed mindnode hiding with or without shapesMap', () => {
    const frame = {
      id: 'frame-1', pageId: 'page-1', type: 'frame', x: 100, y: 100, w: 300, h: 200, zIndex: 1,
      props: { label: 'Frame' },
    }
    const childNote = {
      id: 'note-child', pageId: 'page-1', type: 'note', parentId: 'frame-1',
      x: 120, y: 130, w: 140, h: 100, zIndex: 2, props: { content: 'In frame' },
    }
    const topNote = {
      id: 'note-top', pageId: 'page-1', type: 'note',
      x: 500, y: 100, w: 160, h: 120, zIndex: 3, props: { content: 'Top level' },
    }
    const mindRoot = {
      id: 'mind-root', pageId: 'page-1', type: 'mindnode',
      x: 100, y: 380, w: 180, h: 44, zIndex: 4, props: { content: 'Root' },
      meta: { mindmap: { mapId: 'm1', parentId: null, order: 0, collapsed: true } },
    }
    const mindChild = {
      id: 'mind-child', pageId: 'page-1', type: 'mindnode',
      x: 320, y: 380, w: 180, h: 44, zIndex: 5, props: { content: 'Hidden Child' },
      meta: { mindmap: { mapId: 'm1', parentId: 'mind-root', order: 1 } },
    }
    const shapesMap = {
      [frame.id]: frame,
      [childNote.id]: childNote,
      [topNote.id]: topNote,
      [mindRoot.id]: mindRoot,
      [mindChild.id]: mindChild,
    }
    const shapes = [frame, childNote, topNote, mindRoot, mindChild]

    act(() => {
      useCanvasStore.setState({ shapes: shapesMap })
    })

    // Without shapesMap prop (fallback path)
    mountLayer(shapes, undefined)
    const fallbackSummary = readRenderedSummary()
    expect(fallbackSummary.map((s) => s.id)).toEqual(['frame-1', 'note-child', 'note-top', 'mind-root'])
    expect(fallbackSummary.find((s) => s.id === 'note-child').clipPath).toContain('inset(')
    expect(fallbackSummary.find((s) => s.id === 'note-top').clipPath).toBe('')

    // With shapesMap prop
    mountLayer(shapes, shapesMap)
    const fastSummary = readRenderedSummary()
    expect(fastSummary).toEqual(fallbackSummary)

    // Updating a top-level note updates its position via shapesMap path while keeping child clip intact
    const movedTop = { ...topNote, x: 540, y: 125 }
    const nextMap = { ...shapesMap, [topNote.id]: movedTop }
    const nextShapes = [frame, childNote, movedTop, mindRoot, mindChild]
    act(() => {
      useCanvasStore.setState({ shapes: nextMap })
    })
    mountLayer(nextShapes, nextMap)
    const updatedSummary = readRenderedSummary()
    expect(updatedSummary.find((s) => s.id === 'note-top').left).toBe('540px')
    expect(updatedSummary.find((s) => s.id === 'note-top').top).toBe('125px')
    expect(updatedSummary.find((s) => s.id === 'note-child').clipPath).toBe(
      fastSummary.find((s) => s.id === 'note-child').clipPath,
    )
  })
})
