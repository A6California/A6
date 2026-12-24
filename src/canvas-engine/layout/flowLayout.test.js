import { describe, expect, it } from 'vitest'
import { layoutPatches, layoutRoots, multiplesColumns, normalizeLayout, solveLayout } from './flowLayout.js'

const frame = (id, layout, extra = {}) => ({ id, type: 'frame', x: 0, y: 0, w: 400, h: 300, props: { layout }, ...extra })
const box = (id, parentId, x, y, w, h, extra = {}) => ({ id, type: 'primitive', parentId, x, y, w, h, props: {}, ...extra })
const text = (id, parentId, x, y, w, h, props = {}) => ({ id, type: 'text', parentId, x, y, w, h, props: { fontSize: 20, lineHeight: 1.2, ...props } })

describe('normalizeLayout', () => {
  it('treats a frame without a mode as a plain frame', () => {
    expect(normalizeLayout(null)).toBe(null)
    expect(normalizeLayout({ columns: 3 })).toBe(null)
  })
  it('fills defaults and clamps', () => {
    const l = normalizeLayout({ mode: 'grid', columns: 40, gap: 10, padding: [1, 2] })
    expect(l.columns).toBe(12)
    expect(l.rowGap).toBe(10)
    expect(l.padding).toEqual([1, 2, 1, 2])
    expect(l.hug).toBe(true)
  })
})

describe('stack', () => {
  it('stacks children top to bottom with gap and padding, stretched to the width', () => {
    const shapes = [
      frame('f', { mode: 'stack', gap: 10, padding: 20 }),
      box('b', 'f', 5, 200, 50, 40),
      box('a', 'f', 5, 5, 50, 30),
    ]
    const out = solveLayout(shapes, 'f')
    expect(out.get('a')).toEqual({ x: 20, y: 20, w: 360, h: 30 })
    expect(out.get('b')).toEqual({ x: 20, y: 60, w: 360, h: 40 })
    // Hug: the frame grows or shrinks to its content.
    expect(out.get('f').h).toBe(20 + 30 + 10 + 40 + 20)
  })

  it('a shape dropped between two others is inserted there (reading order)', () => {
    const shapes = [
      frame('f', { mode: 'stack', gap: 0 }),
      box('a', 'f', 0, 0, 10, 50),
      box('b', 'f', 0, 50, 10, 50),
      box('new', 'f', 0, 40, 10, 20),
    ]
    const out = solveLayout(shapes, 'f')
    expect(out.get('a').y).toBe(0)
    expect(out.get('new').y).toBe(50)
    expect(out.get('b').y).toBe(70)
  })

  it('row stack shares spare width among growers and centres on the cross axis', () => {
    const shapes = [
      frame('f', { mode: 'stack', direction: 'row', gap: 10, align: 'center', hug: true }),
      box('a', 'f', 0, 0, 100, 40),
      box('b', 'f', 200, 0, 50, 80, { props: { layoutItem: { grow: 1 } } }),
    ]
    const out = solveLayout(shapes, 'f')
    expect(out.get('b').w).toBe(400 - 100 - 10)
    expect(out.get('a').y).toBe(20)
    expect(out.get('f').h).toBe(80)
  })

  it('fixed-height column with space-between pushes the last child to the bottom', () => {
    const shapes = [
      frame('f', { mode: 'stack', justify: 'space-between', hug: false }),
      box('a', 'f', 0, 0, 10, 50),
      box('b', 'f', 0, 60, 10, 50),
    ]
    const out = solveLayout(shapes, 'f')
    expect(out.get('b').y).toBe(250)
    expect(out.get('f').h).toBe(300)
  })
})

describe('grid', () => {
  it('places row-major in equal columns; a span takes several cells and wraps', () => {
    const shapes = [
      frame('g', { mode: 'grid', columns: 3, gap: 10, padding: 0 }, { w: 320 }),
      box('a', 'g', 0, 0, 10, 40),
      box('b', 'g', 120, 0, 10, 60, { props: { layoutItem: { span: 2 } } }),
      box('c', 'g', 0, 100, 10, 30, { props: { layoutItem: { span: 2 } } }),
    ]
    const out = solveLayout(shapes, 'g')
    expect(out.get('a')).toEqual({ x: 0, y: 0, w: 100, h: 60 }) // stretched to the row
    expect(out.get('b')).toEqual({ x: 110, y: 0, w: 210, h: 60 })
    expect(out.get('c')).toEqual({ x: 0, y: 70, w: 210, h: 30 })
    expect(out.get('g').h).toBe(100)
  })

  it('text is measured at its new width, never stretched', () => {
    const shapes = [
      frame('g', { mode: 'grid', columns: 2, gap: 0 }, { w: 200 }),
      text('t', 'g', 0, 0, 200, 24),
      box('b', 'g', 100, 0, 10, 100),
    ]
    const out = solveLayout(shapes, 'g', { measure: (s, w) => (w < 150 ? 48 : 24) })
    expect(out.get('t')).toEqual({ x: 0, y: 0, w: 100, h: 48 })
  })
})

describe('hierarchy', () => {
  it('a layout frame inside a layout frame lays out its own children and hugs them', () => {
    const shapes = [
      frame('page', { mode: 'stack', gap: 20, padding: 10 }, { w: 500 }),
      box('title', 'page', 0, 0, 10, 50),
      frame('cards', { mode: 'grid', columns: 2, gap: 10 }, { parentId: 'page', x: 0, y: 100, w: 10, h: 10 }),
      box('c1', 'cards', 0, 100, 10, 80),
      box('c2', 'cards', 300, 100, 10, 40),
    ]
    const out = solveLayout(shapes, 'page')
    expect(out.get('cards')).toEqual({ x: 10, y: 80, w: 480, h: 80 })
    expect(out.get('c2')).toEqual({ x: 255, y: 80, w: 235, h: 80 })
    expect(out.get('page').h).toBe(10 + 50 + 20 + 80 + 10)
    expect(layoutRoots(shapes).map(s => s.id)).toEqual(['page'])
  })

  it('a plain frame in the flow moves with everything inside it', () => {
    const shapes = [
      frame('page', { mode: 'stack', padding: 0 }),
      { id: 'plain', type: 'frame', parentId: 'page', x: 50, y: 50, w: 100, h: 100, props: {} },
      box('inside', 'plain', 60, 70, 10, 10),
    ]
    const out = solveLayout(shapes, 'page')
    expect(out.get('inside')).toEqual({ x: 10, y: 20, w: 10, h: 10 })
  })
})

describe('layoutPatches', () => {
  it('is idempotent: once applied, nothing is left to change', () => {
    let shapes = [
      frame('f', { mode: 'grid', columns: 2, gap: 8, padding: 8 }),
      box('a', 'f', 0, 0, 10, 10),
      box('b', 'f', 0, 0, 10, 10),
      box('free', null, 900, 900, 10, 10),
    ]
    const patches = layoutPatches(shapes)
    expect(patches.some(p => p.id === 'free')).toBe(false)
    shapes = shapes.map(s => ({ ...s, ...(patches.find(p => p.id === s.id) || {}) }))
    expect(layoutPatches(shapes)).toEqual([])
  })

  it('arrows and opted-out shapes keep their place', () => {
    const shapes = [
      frame('f', { mode: 'stack' }),
      box('a', 'f', 0, 0, 10, 10),
      box('badge', 'f', 300, 5, 40, 40, { props: { layoutItem: { ignore: true } } }),
      { id: 'arr', type: 'arrow', parentId: 'f', x: 1, y: 1, w: 5, h: 5, props: {} },
    ]
    const ids = layoutPatches(shapes).map(p => p.id)
    expect(ids).not.toContain('badge')
    expect(ids).not.toContain('arr')
  })
})

// A6-587 principles 6 and 7: a set from one template, and grow-not-squeeze.
describe('multiples', () => {
  const fixedH = shape => shape.h
  const member = (id, parentId, i, kids) => [
    frame(id, { mode: 'stack', gap: 8, padding: 10 }, { parentId, x: i * 10, y: 0, w: 100, h: 50 }),
    ...kids.map(([kid, h], k) => text(kid, id, i * 10, 10 + k * 40, 100, h)),
  ]
  const set = (n, max = 6, extra = []) => [
    frame('set', { mode: 'multiples', columns: max, gap: 20 }, { w: 1000 }),
    ...Array.from({ length: n }, (_, i) => member(`m${i}`, 'set', i, [[`m${i}-head`, 24], [`m${i}-a`, 24]])).flat(),
    ...extra,
  ]
  const settle = (shapes) => {
    let s = shapes
    for (let pass = 0; pass < 6; pass++) {
      const patches = layoutPatches(s, { measure: fixedH })
      if (!patches.length) break
      s = s.map(x => ({ ...x, ...(patches.find(p => p.id === x.id) || {}) }))
    }
    return Object.fromEntries(s.map(x => [x.id, x]))
  }

  it('picks columns that fill the rows: no lone member on the last row', () => {
    expect(multiplesColumns(5, 6)).toBe(5)
    expect(multiplesColumns(7, 6)).toBe(4) // 4 + 3, not 6 + 1
    expect(multiplesColumns(10, 6)).toBe(5)
    expect(multiplesColumns(13, 6)).toBe(5) // 5 + 5 + 3
    expect(multiplesColumns(9, 4)).toBe(3)
    for (let n = 2; n <= 40; n++) {
      for (const max of [2, 3, 4, 5, 6]) {
        const c = multiplesColumns(n, max)
        expect(c).toBeLessThanOrEqual(max)
        // A lone last member only when every count up to max leaves one.
        if (n > max && n % c === 1) for (let k = 2; k <= max; k++) expect(n % k).toBe(1)
      }
    }
  })

  it('gives every member the size of the largest, not its own hug', () => {
    const tall = text('m1-b', 'm1', 10, 100, 100, 96) // one member has a long extra item
    const board = settle(set(4, 6, [tall]))
    const hs = ['m0', 'm1', 'm2', 'm3'].map(id => board[id].h)
    const ws = ['m0', 'm1', 'm2', 'm3'].map(id => board[id].w)
    expect(new Set(hs).size).toBe(1)
    expect(new Set(ws).size).toBe(1)
    expect(hs[0]).toBe(10 + 24 + 8 + 24 + 8 + 96 + 10)
  })

  it('lines up slots across members, like subgrid', () => {
    // Member 2's heading wraps to two lines: every member's second slot moves down with it.
    const shapes = set(3)
    shapes.find(s => s.id === 'm2-head').h = 48
    const board = settle(shapes)
    const offset = (m, k) => board[`${m}-${k}`].y - board[m].y
    expect(['m0', 'm1', 'm2'].map(m => offset(m, 'head'))).toEqual([10, 10, 10])
    expect(['m0', 'm1', 'm2'].map(m => offset(m, 'a'))).toEqual([66, 66, 66])
  })

  it('syncs a slot only across members built the same way up to it', () => {
    // m0 has a tall chip (a box) where m1 and m2 have a line of text: headings
    // still line up everywhere, but m1's and m2's items keep their own rhythm.
    const shapes = [
      frame('set', { mode: 'multiples', gap: 20 }, { w: 1000 }),
      ...member('m0', 'set', 0, [['m0-head', 24]]), box('m0-chip', 'm0', 0, 60, 100, 60), text('m0-b', 'm0', 0, 130, 100, 24),
      ...member('m1', 'set', 1, [['m1-head', 24], ['m1-a', 24], ['m1-b', 24]]),
      ...member('m2', 'set', 2, [['m2-head', 24], ['m2-a', 24], ['m2-b', 24]]),
    ]
    const board = settle(shapes)
    const offset = id => board[id].y - board[board[id].parentId].y
    expect([offset('m0-head'), offset('m1-head'), offset('m2-head')]).toEqual([10, 10, 10])
    expect(offset('m1-b') - offset('m1-a')).toBe(24 + 8)
    expect(offset('m0-b')).toBe(10 + 24 + 8 + 60 + 8)
    expect(new Set(['m0', 'm1', 'm2'].map(id => board[id].h)).size).toBe(1)
  })

  it('wraps members into rows with equal gaps and the same columns', () => {
    const board = settle(set(7, 6))
    const xs = new Set(Array.from({ length: 7 }, (_, i) => board[`m${i}`].x))
    expect(xs.size).toBe(4)
    expect(board.m4.y - (board.m0.y + board.m0.h)).toBe(20)
    expect(board.m1.x - (board.m0.x + board.m0.w)).toBe(20)
  })

  it('re-solves to the same boxes (idempotent)', () => {
    const shapes = Object.values(settle(set(5)))
    expect(layoutPatches(shapes, { measure: fixedH })).toEqual([])
  })

  // A journey map's lanes: each member is a column of cells (boxes with their
  // own layout); a cell's height comes from its text.
  const cell = (id, parentId, y, textH) => [
    frame(id, { mode: 'stack', padding: 8 }, { parentId, y, w: 100, h: 20 }),
    text(`${id}-t`, id, 0, y, 100, textH),
  ]
  const lanes = (layout, heights) => [
    frame('set', { mode: 'multiples', gap: 20, ...layout }, { w: 1000 }),
    ...heights.flatMap((column, i) => [
      frame(`m${i}`, { mode: 'stack', gap: 8 }, { parentId: 'set', x: i * 10, w: 100, h: 50 }),
      ...column.flatMap((h, k) => cell(`m${i}-c${k}`, `m${i}`, k * 100, h)),
    ]),
  ]
  const HEIGHTS = [[24, 24], [72, 24], [24, 48]]

  it('without stretch, cells in a lane share a top but keep their own height', () => {
    const board = settle(lanes({}, HEIGHTS))
    expect(['m0-c0', 'm1-c0', 'm2-c0'].map(id => board[id].h)).toEqual([40, 88, 40])
    expect(new Set(['m0-c1', 'm1-c1', 'm2-c1'].map(id => board[id].y)).size).toBe(1)
  })

  it('with stretch, every cell in a lane takes the lane\'s height: one strip', () => {
    const board = settle(lanes({ stretch: true }, HEIGHTS))
    expect(['m0-c0', 'm1-c0', 'm2-c0'].map(id => board[id].h)).toEqual([88, 88, 88])
    expect(['m0-c1', 'm1-c1', 'm2-c1'].map(id => board[id].h)).toEqual([64, 64, 64])
    expect(new Set(['m0-c1', 'm1-c1', 'm2-c1'].map(id => board[id].y)).size).toBe(1)
    // The words stay at the top of a stretched cell.
    expect(board['m0-c0-t'].y - board['m0-c0'].y).toBe(8)
    expect(layoutPatches(Object.values(board), { measure: fixedH })).toEqual([])
    expect(normalizeLayout({ mode: 'stack', stretch: true }).stretch).toBeUndefined()
  })

  it('a lead member takes its own width on one row; the rest share the room', () => {
    const board = settle(lanes({ stretch: true, lead: 160 }, HEIGHTS))
    expect(board.m0.w).toBe(160)
    expect(board.m1.w).toBe(board.m2.w)
    expect(board.m1.x - (board.m0.x + 160)).toBe(20)
    expect(board.m2.x - (board.m1.x + board.m1.w)).toBe(20)
    expect(board.m2.x + board.m2.w).toBe(1000)
    // Wrapped into rows, every member is the same width again.
    const wrapped = settle(lanes({ lead: 160, columns: 2 }, [...HEIGHTS, [24, 24]]))
    expect(new Set(['m0', 'm1', 'm2', 'm3'].map(id => wrapped[id].w)).size).toBe(1)
  })
})

describe('grow, not squeeze', () => {
  it('a fixed-height frame grows to its content and keeps its gaps', () => {
    const shapes = [
      frame('f', { mode: 'stack', gap: 24, padding: 16, hug: false }, { h: 100 }),
      box('a', 'f', 0, 0, 10, 60),
      box('b', 'f', 0, 70, 10, 60),
    ]
    const out = solveLayout(shapes, 'f')
    expect(out.get('f').h).toBe(16 + 60 + 24 + 60 + 16)
    expect(out.get('b').y - (out.get('a').y + out.get('a').h)).toBe(24)
    // Room to spare stays: a fixed height is a floor.
    expect(solveLayout([{ ...shapes[0], h: 400 }, ...shapes.slice(1)], 'f').get('f').h).toBe(400)
  })

  it('minHeight is a floor that a grown frame shrinks back to', () => {
    const f = frame('f', { mode: 'stack', gap: 10, minHeight: 200 }, { h: 500 })
    expect(solveLayout([f, box('a', 'f', 0, 0, 10, 60)], 'f').get('f').h).toBe(200)
    expect(solveLayout([f, box('a', 'f', 0, 0, 10, 260)], 'f').get('f').h).toBe(260)
  })

  it('a free-standing row grows wider rather than squeeze its children', () => {
    const shapes = [
      frame('f', { mode: 'stack', direction: 'row', gap: 20 }, { w: 200 }),
      box('a', 'f', 0, 0, 150, 40),
      box('b', 'f', 200, 0, 150, 40),
    ]
    const out = solveLayout(shapes, 'f')
    expect(out.get('a').w).toBe(150)
    expect(out.get('b').x - (out.get('a').x + 150)).toBe(20)
    expect(out.get('f').w).toBe(320)
  })

  it('a group of more than nine items wraps into rows when marked wrap', () => {
    const kids = Array.from({ length: 11 }, (_, i) => box(`k${i}`, 'f', 0, i * 30, 10, 20))
    const wrapping = frame('f', { mode: 'stack', gap: 10, wrap: true })
    const out = solveLayout([wrapping, ...kids], 'f')
    expect(out.get('k0').y).toBe(out.get('k1').y)
    expect(out.get('k1').x).toBeGreaterThan(out.get('k0').x)
    expect(out.get('f').h).toBe(6 * 20 + 5 * 10)
    // Nine or fewer stay one column; unmarked stacks never wrap.
    const nine = solveLayout([wrapping, ...kids.slice(0, 9)], 'f')
    expect(new Set(kids.slice(0, 9).map(k => nine.get(k.id).x)).size).toBe(1)
    const plain = solveLayout([frame('f', { mode: 'stack', gap: 10 }), ...kids], 'f')
    expect(new Set(kids.map(k => plain.get(k.id).x)).size).toBe(1)
    // A wrapped stack re-solves to itself (reading order is row by row).
    const placed = [wrapping, ...kids].map(s => ({ ...s, ...(out.get(s.id) || {}) }))
    expect(layoutPatches(placed)).toEqual([])
  })
})
