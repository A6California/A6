import { describe, expect, it } from 'vitest'
import { composeLayout } from './composeLayout.js'
import { normalizeLayoutTree, expandRepeats } from './layoutTree.js'
import { compileCanvasProgram } from '../canvas-program/compile.js'
import { contrastRatio } from '../../../src/canvas-engine/utils/colorContrast.js'
import { CATEGORY, EMPHASIS, EMPHASIS_TINT, SPACE, TYPE } from '../../../src/canvas-engine/layout/boardTokens.js'

const item = n => ({ type: 'stack', gap: 'xs', children: [
  { type: 'text', role: 'numeral', text: `0${n} /` },
  { type: 'text', role: 'heading', text: `Rule ${n}` },
  { type: 'text', role: 'body', text: 'A short line about why this rule matters.' },
] })

const RAMS = {
  type: 'stack',
  gap: 'l',
  children: [
    { type: 'text', role: 'title', text: 'Ten Rules for Good Things' },
    { type: 'rule' },
    { type: 'grid', columns: 4, gap: 'm', children: [1, 2, 3, 4, 5, 6, 7, 8].map(item) },
  ],
}

describe('normalizeLayoutTree', () => {
  it('drops what it cannot draw and says so', () => {
    const { tree, warnings } = normalizeLayoutTree({ type: 'stack', children: [{ type: 'video' }, { text: 'Hi' }] })
    expect(tree.children).toEqual([{ type: 'text', role: 'body', text: 'Hi' }])
    expect(warnings[0]).toMatch(/video/)
  })
  it('expands a repeated, numbered item into a sequence', () => {
    const { tree } = normalizeLayoutTree({ type: 'grid', columns: 4, children: [{ ...item(1), repeat: 3 }] })
    const out = expandRepeats(tree)
    expect(out.children.map(c => c.children[0].text)).toEqual(['01 /', '02 /', '03 /'])
  })
})

describe('composeLayout', () => {
  it('sets a long word smaller so it fits its tile instead of breaking mid-word', () => {
    const tiles = { type: 'grid', columns: 6, gap: 's', children: [1, 2, 3, 4, 5, 6].map(n => ({ type: 'stack', children: [
      { type: 'text', role: 'heading', text: n === 5 ? 'Photograph Shelves' : `Tile ${n}` },
    ] })) }
    const r = composeLayout({ format: 'postcard', trees: [{ type: 'stack', children: [tiles] }], origin: { x: 0, y: 0 }, idPrefix: 'w' })
    const texts = r.ops.filter(o => o.params.type === 'text').map(o => o.params.config)
    const long = texts.find(t => t.content === 'Photograph Shelves')
    const short = texts.find(t => t.content === 'Tile 1')
    expect(long.fontSize).toBeLessThan(short.fontSize)
    expect('Photograph'.length * long.fontSize * 0.56).toBeLessThanOrEqual(long.w)
  })

  it('draws the tree as nested layout frames, laid out on the page', () => {
    const r = composeLayout({ format: 'poster', trees: [RAMS], origin: { x: 0, y: 0 }, idPrefix: 't' })
    expect(r.ok).toBe(true)
    const frames = r.ops.filter(o => o.params.type === 'frame').map(o => o.params.config)
    expect(frames[0].layout).toMatchObject({ mode: 'stack', hug: false })
    expect(frames[0]).toMatchObject({ w: 1200, h: 1700 })
    const grid = frames.find(f => f.layout.mode === 'grid')
    expect(grid.layout.columns).toBe(4)
    expect(grid.meta.zIndexHint).toBe('content')
    // Four numbered items across, then the next row below.
    const items = frames.filter(f => f.parentId === grid.id)
    expect(new Set(items.slice(0, 4).map(f => f.y)).size).toBe(1)
    expect(items[4].y).toBeGreaterThan(items[0].y)
    expect(items[1].x).toBeGreaterThan(items[0].x + items[0].w - 1)
    // Text is left to measure itself on the canvas.
    const texts = r.ops.filter(o => o.params.type === 'text').map(o => o.params.config)
    expect(texts.every(t => !t.fixedHeight)).toBe(true)
  })

  it('draws two or three options side by side', () => {
    const two = { ...RAMS, children: [RAMS.children[0], { ...RAMS.children[2], columns: 2 }] }
    const r = composeLayout({ format: 'poster', trees: [RAMS, two], names: ['Four across', 'Two across'], origin: { x: 0, y: 0 } })
    expect(r.pages.map(p => p.label)).toEqual(['Option A · Four across', 'Option B · Two across'])
    expect(r.pages[1].rect.x).toBeGreaterThan(1200)
  })

  it('names a page after its title, never the blank card (A6-589)', () => {
    const rootOf = r => r.ops.find(o => o.params.type === 'frame' && !o.params.config.parentId).params.config
    const r = composeLayout({ format: 'board', trees: [RAMS], origin: { x: 0, y: 0 } })
    expect(r.pages[0].label).toBe('Ten Rules for Good Things')
    expect(rootOf(r).meta.name).toBe('Ten Rules for Good Things')
    expect(rootOf(r).label).toBe('Ten Rules for Good Things')
    expect(JSON.stringify(r)).not.toMatch(/Untitled style/)

    // A long title is trimmed to 40 characters; a heading of the page itself names it when there is no title.
    const long = composeLayout({ format: 'board', trees: [{ type: 'stack', children: [{ type: 'text', role: 'title', text: '  A very long title for a planning board that runs on  ' }] }] })
    expect(long.pages[0].label).toBe('A very long title for a planning board t')
    const headed = composeLayout({ format: 'board', trees: [{ type: 'stack', children: [{ type: 'text', role: 'heading', text: 'Packing list' }, { type: 'text', text: 'Boots' }] }] })
    expect(headed.pages[0].label).toBe('Packing list')

    // A heading inside a box names the box, not the page; with no text of its own the page is "Page".
    const days = composeLayout({ format: 'board', trees: [{ type: 'row', children: [1, 2].map(n => ({ type: 'stack', children: [{ type: 'text', role: 'heading', text: `Day ${n}` }] })) }] })
    expect(days.pages[0].label).toBe('Page')
    expect(Object.keys(days.pages[0].names)).toEqual(expect.arrayContaining(['Page', 'Day 1', 'Day 2']))

    // The name the agent passes wins.
    const named = composeLayout({ format: 'board', trees: [RAMS], names: ['Rules'] })
    expect(named.pages[0].label).toBe('Rules')
  })

  it('two pages on one board get distinct names from their titles (A6-589)', () => {
    const page = title => ({ op: 'composeLayout', format: 'board', layout: { type: 'stack', children: [{ type: 'text', role: 'title', text: title }, { type: 'text', text: 'One line.' }] } })
    const out = compileCanvasProgram({ program: { version: 1, steps: [page('Trip plan'), page('Packing list')] }, storeState: { shapes: [] } })
    expect(out.errors).toEqual([])
    const roots = out.operations.filter(o => o.actionType === 'create' && o.params.type === 'frame' && !o.params.config.parentId).map(o => o.params.config)
    expect(roots.map(r => r.meta.name)).toEqual(['Trip plan', 'Packing list'])
    expect(JSON.stringify(out)).not.toMatch(/Untitled style/)
  })

  it('shrinks type when the content would run off the page', () => {
    const long = { type: 'stack', children: Array.from({ length: 30 }, (_, i) => ({ type: 'text', role: 'heading', text: `A long heading number ${i} that takes some room` })) }
    const r = composeLayout({ format: 'square', trees: [long], origin: { x: 0, y: 0 } })
    expect(r.pages[0].shrink).toBeLessThan(1)
  })
})

describe('compile: composeLayout op', () => {
  it('compiles to create ops and a planned page anchor', () => {
    const out = compileCanvasProgram({ program: { version: 1, steps: [{ op: 'composeLayout', format: 'poster', layout: RAMS }] }, storeState: { shapes: [] } })
    expect(out.errors).toEqual([])
    expect(out.operations.length).toBeGreaterThan(20)
    expect(out.plannedAnchors[0].liveLayout).toBe(true)
  })
})

describe('composeLayout names (A6-585 phase 3)', () => {
  const day = n => ({ type: 'stack', children: [
    { type: 'text', role: 'heading', text: `Day ${n}` },
    { type: 'text', role: 'body', text: 'Walk the ridge.' },
  ] })
  const tree = { type: 'stack', children: [
    { type: 'text', role: 'title', text: 'Trip' },
    { type: 'grid', columns: 3, name: 'Days', children: [day(1), day(2), day(2)] },
    { type: 'shape', shape: 'rect', label: 'Budget' },
  ] }

  it('names boxes by their first line, keeps a given name, and makes repeats unique', () => {
    const r = composeLayout({ format: 'postcard', trees: [tree], names: ['Plan'], origin: { x: 0, y: 0 }, idPrefix: 'n' })
    const names = r.pages[0].names
    expect(Object.keys(names)).toEqual(expect.arrayContaining(['Plan', 'Days', 'Day 1', 'Day 2', 'Day 2 2', 'Budget']))
    // Text is found by what it says, so it is not named.
    expect(Object.keys(names)).not.toContain('Walk the ridge.')
    for (const [name, id] of Object.entries(names)) {
      const op = r.ops.find(o => JSON.stringify(o).includes(`"${id}"`) && JSON.stringify(o).includes('"meta"'))
      expect(op, name).toBeTruthy()
      expect(JSON.stringify(op)).toContain(`"name":"${name}"`)
    }
  })
})

describe('composeLayout board defaults (A6-587)', () => {
  // The T10 login and T8 2x2 trees, exactly as the oracles send them.
  const field = text => ({ type: 'stack', padding: 's', fill: 'surface', children: [{ type: 'text', role: 'body', text }] })
  const button = text => ({ type: 'stack', padding: 's', fill: 'ink', align: 'center', children: [{ type: 'text', role: 'label', text }] })
  const login = { type: 'stack', gap: 'm', padding: 'l', children: [
    { type: 'text', role: 'title', text: 'Log in' }, field('Email'), field('Password'), button('Log in'),
    { type: 'text', role: 'caption', text: 'Forgot password?' },
  ] }
  const quadrant = (title, items) => ({ type: 'stack', gap: 's', padding: 'm', fill: 'surface', children: [
    { type: 'text', role: 'heading', text: title }, ...items.map(text => ({ type: 'text', role: 'body', text })),
  ] })
  const matrix = { type: 'stack', gap: 'm', children: [
    { type: 'text', role: 'label', text: 'Impact (up) vs effort (right)' },
    { type: 'grid', columns: 2, gap: 'm', children: [
      quadrant('High impact, low effort', ['Search']), quadrant('High impact, high effort', ['Sync']),
      quadrant('Low impact, low effort', ['Themes']), quadrant('Low impact, high effort', ['Plugins']),
    ] },
  ] }
  const configs = r => Object.fromEntries(r.ops.map(o => [o.params.config.id, o.params.config]))
  /** The fill actually behind a shape: the nearest box with a fill. */
  const behind = (by, c) => {
    let p = by[c.parentId]
    while (p && p.background === 'transparent') p = by[p.parentId]
    return p?.background
  }

  it('every text clears AA on the fill it sits on; the label on the ink button is light', () => {
    for (const [format, tree] of [['story', login], ['square', matrix]]) {
      const by = configs(composeLayout({ format, trees: [tree], origin: { x: 0, y: 0 }, idPrefix: format }))
      for (const c of Object.values(by).filter(c => c.content)) {
        const need = c.fontSize >= 24 ? 3 : 4.5
        expect(contrastRatio(c.color, behind(by, c)), `${format}: "${c.content}"`).toBeGreaterThanOrEqual(need)
      }
    }
    const by = configs(composeLayout({ format: 'story', trees: [login], origin: { x: 0, y: 0 }, idPrefix: 'b' }))
    const label = Object.values(by).find(c => c.content === 'Log in' && c.fontSize < 24)
    expect(behind(by, label)).toBe('#1A1917')
    expect(contrastRatio(label.color, '#1A1917')).toBeGreaterThanOrEqual(4.5)
  })

  it('a box filled with surface is visible on the page, with no style card', () => {
    const by = configs(composeLayout({ format: 'square', trees: [matrix], origin: { x: 0, y: 0 }, idPrefix: 'v' }))
    const page = Object.values(by).find(c => !c.parentId)
    const quads = Object.values(by).filter(c => c.type === undefined && c.layout && c.parentId && c.background !== 'transparent')
    expect(quads).toHaveLength(4)
    for (const q of quads) {
      expect(q.background).toBe('#F3ECE7')
      expect(q.background).not.toBe(page.background)
    }
  })

  it('a box keeps its stroke and radius on the frame it becomes', () => {
    const tree = { type: 'stack', children: [
      { type: 'stack', name: 'Card', fill: 'paper', stroke: 'rule', radius: 16, children: [{ type: 'text', text: 'Hi' }] },
      { type: 'stack', name: 'Plain', children: [{ type: 'text', text: 'There' }] },
    ] }
    const r = composeLayout({ format: 'square', trees: [tree], origin: { x: 0, y: 0 }, idPrefix: 's' })
    const card = r.ops.find(o => o.params.config.meta.name === 'Card').params.config
    expect(card).toMatchObject({ stroke: '#BDB5AF', strokeWidth: 2, borderRadius: 16 })
    const plain = r.ops.find(o => o.params.config.meta.name === 'Plain').params.config
    expect(plain.stroke).toBeUndefined()
    expect(plain.borderRadius).toBeUndefined()
  })

  it('on a board, spacing words are the fixed token px; print pages still scale', () => {
    const tree = { type: 'stack', gap: 'l', padding: 'xl', children: [
      { type: 'grid', columns: 2, gap: 'm', children: [{ type: 'stack', gap: 'xs', padding: 's', children: [{ type: 'text', text: 'A' }] }, { type: 'text', text: 'B' }] },
    ] }
    for (const format of ['square', 'story', 'slide']) {
      const layouts = Object.values(configs(composeLayout({ format, trees: [tree], origin: { x: 0, y: 0 }, idPrefix: format }))).filter(c => c.layout).map(c => c.layout)
      expect(layouts.map(l => [l.gap, l.padding]), format).toEqual([[SPACE.l, SPACE.xl], [SPACE.m, 0], [SPACE.xs, SPACE.s]])
    }
    const poster = Object.values(configs(composeLayout({ format: 'poster', trees: [tree], origin: { x: 0, y: 0 }, idPrefix: 'p' }))).filter(c => c.layout)
    // Poster unit is 2% of 1200px = 24px: l = 3 units.
    expect(poster[0].layout.gap).toBe(72)
    // A card with its own spacing keeps it on a board format too: 3% of 1080px rounds to 32px, l = 3 units.
    const own = Object.values(configs(composeLayout({ card: { spacing: { unit: 0.03 } }, format: 'square', trees: [tree], origin: { x: 0, y: 0 }, idPrefix: 'o' }))).filter(c => c.layout)
    expect(own[0].layout.gap).toBe(96)
  })

  it('emphasis is a call-out box, white is white, and category names are the soft set', () => {
    const tree = { type: 'stack', children: [
      { type: 'stack', name: 'Mark', fill: 'emphasis', children: [{ type: 'text', role: 'heading', tone: 'emphasis', text: 'Quick win' }] },
      { type: 'stack', name: 'Screen', fill: 'white', children: [{ type: 'text', text: 'Hi' }] },
      { type: 'stack', name: 'Tag', fill: 'blue', children: [{ type: 'text', text: 'Travel' }] },
      { type: 'shape', name: 'Dot', fill: 'pink' },
    ] }
    const { tree: clean } = normalizeLayoutTree(tree)
    expect(clean.children[0].fill).toBe('emphasis')
    expect(clean.children[2].fill).toBe('blue')
    const r = composeLayout({ format: 'square', trees: [tree], origin: { x: 0, y: 0 }, idPrefix: 'e' })
    const named = name => r.ops.find(o => o.params.config.meta.name === name).params.config
    // A6-593: an emphasis box is a pale brick call-out with a brick edge, not a solid block.
    expect(named('Mark').background).toBe(EMPHASIS_TINT)
    expect(named('Mark').stroke).toBe(EMPHASIS)
    expect(named('Screen').background).toBe('#FFFFFF')
    expect(named('Tag').background).toBe(CATEGORY.blue)
    expect(named('Dot').fill).toBe(CATEGORY.pink)
    // Brick heading text on the page reads.
    const heading = r.ops.map(o => o.params.config).find(c => c.content === 'Quick win')
    expect(contrastRatio(heading.color, EMPHASIS_TINT)).toBeGreaterThanOrEqual(3)
    const onPaper = composeLayout({ format: 'square', trees: [{ type: 'stack', children: [{ type: 'text', role: 'heading', tone: 'emphasis', text: 'Look' }] }], origin: { x: 0, y: 0 }, idPrefix: 'p' })
    expect(onPaper.ops.map(o => o.params.config).find(c => c.content === 'Look').color).toBe(EMPHASIS)
  })

  it('on a board, headings and labels are sans and the user\'s words are serif, on the type scale', () => {
    for (const format of ['square', 'slide', 'story']) {
      const by = configs(composeLayout({ format, trees: [matrix], origin: { x: 0, y: 0 }, idPrefix: format }))
      const text = content => Object.values(by).find(c => c.content === content)
      expect(text('High impact, low effort'), format).toMatchObject({ fontFamily: 'sans', fontSize: TYPE.heading.fontSize, fontWeight: 600 })
      expect(text('Search'), format).toMatchObject({ fontFamily: 'serif', fontSize: TYPE.body.fontSize, fontWeight: 400 })
      expect(text('Impact (up) vs effort (right)'), format).toMatchObject({ fontFamily: 'sans', fontSize: TYPE.label.fontSize, textTransform: 'uppercase', letterSpacing: 0.06 })
    }
    const by = configs(composeLayout({ format: 'story', trees: [login], origin: { x: 0, y: 0 }, idPrefix: 't' }))
    const title = Object.values(by).find(c => c.content === 'Log in' && c.fontSize >= 24)
    expect(title).toMatchObject({ fontFamily: 'serif', fontSize: TYPE.title.fontSize, fontWeight: 500, lineHeight: 1.1 })
    expect(Object.values(by).find(c => c.content === 'Forgot password?')).toMatchObject({ fontFamily: 'sans', fontSize: TYPE.meta.fontSize })
  })

  it('print pages keep their style-card scaling, and a saved card keeps its own type', () => {
    const page = configs(composeLayout({ format: 'poster', trees: [matrix], origin: { x: 0, y: 0 }, idPrefix: 'pp' }))
    const head = Object.values(page).find(c => c.content === 'High impact, low effort')
    expect(head.fontFamily).toBe('serif')
    expect(head.fontSize).not.toBe(TYPE.heading.fontSize)
    const saved = { type: { heading: { family: 'mono', weight: 700, scale: 1.2 }, display: { family: 'sans', scale: 3 } } }
    const own = configs(composeLayout({ card: saved, format: 'square', trees: [matrix], origin: { x: 0, y: 0 }, idPrefix: 'sv' }))
    const ownHead = Object.values(own).find(c => c.content === 'High impact, low effort')
    expect(ownHead.fontFamily).toBe('sans')
    expect(ownHead.fontSize).not.toBe(TYPE.heading.fontSize)
  })
})

// Espen, Nov 15 2026: a magazine page landed off-screen, on top of his ink.
// Placement skipped 'draw' shapes and always started at the board's corner.
describe('compile: a new page lands in open space where the person is looking', () => {
  const page = { op: 'composeLayout', format: 'board', layout: { type: 'stack', children: [{ type: 'text', role: 'title', text: 'Magic' }, { type: 'text', text: 'One line.' }] } }
  const root = out => out.operations.find(o => o.actionType === 'create' && o.params.type === 'frame' && !o.params.config.parentId).params.config
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + (a.w ?? 0) && a.y < b.y + b.h && b.y < a.y + (a.h ?? 0)

  it("does not cover a person's ink", () => {
    const ink = { id: 'ink', type: 'draw', x: 0, y: 0, w: 1400, h: 1200, props: {} }
    const out = compileCanvasProgram({ program: { version: 1, steps: [page] }, storeState: { shapes: { ink } } })
    expect(out.errors).toEqual([])
    expect(overlaps(root(out), ink)).toBe(false)
  })

  it('lands in the view when there is room there', () => {
    const viewport = { x: 4000, y: 3000, width: 2400, height: 1800 }
    const out = compileCanvasProgram({ program: { version: 1, steps: [page] }, storeState: { shapes: {} }, viewport })
    const r = root(out)
    expect(r.x).toBeGreaterThanOrEqual(4000)
    expect(r.y).toBeGreaterThanOrEqual(3000)
    expect(r.x).toBeLessThan(6400)
  })
})
