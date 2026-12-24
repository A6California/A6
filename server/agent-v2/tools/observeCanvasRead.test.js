import { describe, expect, it } from 'vitest'
import { handler, readSchema, schema, MAX_READ_IDS } from './observeCanvas.js'

// The lean profiles read the board with one tool: observe_canvas reads chosen
// items in full (shapeIds), the job read_shape_content does for classic.
const longText = 'Alpha '.repeat(2000).trim()
const state = {
  shapes: {
    doc: { id: 'doc', type: 'document', x: 0, y: 0, w: 400, h: 600, props: { title: 'Plan', content: longText } },
    note: { id: 'note', type: 'note', x: 500, y: 0, w: 200, h: 200, props: { content: 'Ship on Friday, word for word.' } },
    page: { id: 'page', type: 'frame', x: 0, y: 800, w: 600, h: 400, props: { name: 'Page one' } },
    kid: { id: 'kid', type: 'text', parentId: 'page', x: 20, y: 820, w: 200, h: 40, props: { content: 'Heading' } },
    box: { id: 'box', type: 'primitive', x: 900, y: 0, w: 100, h: 100, props: { geo: 'rectangle', label: 'Box' } },
  },
}
const ctx = { getStoreState: () => state }

describe('observe_canvas reading items in full (shapeIds)', () => {
  it('returns a note\'s whole text, not the scene preview', async () => {
    const out = await handler({ shapeIds: ['note'] }, ctx)
    expect(out.items).toHaveLength(1)
    expect(out.items[0]).toMatchObject({ id: 'note', type: 'note', content: 'Ship on Friday, word for word.', hasMore: false })
  })

  it('reads one id sent as a plain string', async () => {
    const out = await handler({ shapeIds: 'note' }, ctx)
    expect(out.items[0]).toMatchObject({ id: 'note', content: 'Ship on Friday, word for word.' })
  })

  it('pages through one long item with offset', async () => {
    const first = await handler({ shapeIds: ['doc'] }, ctx)
    expect(first.items[0].hasMore).toBe(true)
    const next = await handler({ shapeIds: ['doc'], offset: first.items[0].nextOffset }, ctx)
    expect(next.items[0].offset).toBe(first.items[0].nextOffset)
    expect(first.items[0].content + next.items[0].content).toBe(longText.slice(0, first.items[0].returnedChars + next.items[0].returnedChars))
  })

  it('reads a page as its outline, any other item as its scene row, and names a missing id', async () => {
    const out = await handler({ shapeIds: ['page', 'box', 'gone'] }, ctx)
    expect(out.items[0]).toMatchObject({ id: 'page', count: 2 })
    expect(out.items[0].outline.children[0]).toMatchObject({ id: 'kid' })
    expect(out.items[1]).toMatchObject({ id: 'box' })
    expect(out.items[2]).toEqual({ id: 'gone', error: 'not on the board' })
  })

  it('reads at most MAX_READ_IDS and says so', async () => {
    const ids = Array.from({ length: MAX_READ_IDS + 2 }, () => 'note')
    const out = await handler({ shapeIds: ids }, ctx)
    expect(out.items).toHaveLength(MAX_READ_IDS)
    expect(out.note).toMatch(/first 10 of 12/)
  })

  it('without shapeIds still returns the whole board', async () => {
    const out = await handler({}, ctx)
    expect(out.shapes.map((s) => s.id)).toEqual(expect.arrayContaining(['doc', 'note', 'page', 'box']))
  })

  it('offers shapeIds and offset only in the lean schema; classic keeps its own', () => {
    expect(readSchema.function.parameters.properties).toHaveProperty('shapeIds')
    expect(readSchema.function.parameters.properties).toHaveProperty('offset')
    expect(readSchema.function.parameters.properties).toHaveProperty('within')
    expect(readSchema.function.parameters.properties).toHaveProperty('verify')
    expect(schema.function.parameters.properties).not.toHaveProperty('shapeIds')
    expect(readSchema.function.description).toMatch(/on screen/)
  })

  it('reads the board journal kept off the canvas, and says where an off-page item is', async () => {
    const offState = {
      currentPageId: 'page-1',
      shapes: {
        note: { id: 'note', type: 'note', pageId: 'page-1', x: 0, y: 0, w: 200, h: 200, props: { content: 'On the page' } },
        journal: { id: 'journal', type: 'document', pageId: 'a6-hidden', x: 0, y: 0, w: 640, h: 800, props: { title: 'Board journal', content: '<p>here</p>' }, meta: { a6Kind: 'board-journal' } },
        pic: { id: 'pic', type: 'image', pageId: 'a6-hidden', x: 0, y: 0, w: 10, h: 10, props: { src: '[image]' } },
      },
    }
    const out = await handler({ shapeIds: ['journal', 'pic', 'gone'] }, { getStoreState: () => offState })
    expect(out.items[0]).toMatchObject({ id: 'journal', type: 'document', where: 'kept off the canvas', title: 'Board journal', content: 'here', format: 'text' })
    expect(out.items[0].error).toBeUndefined()
    expect(out.items[1]).toMatchObject({ id: 'pic', where: 'kept off the canvas' })
    expect(out.items[1].error).toMatch(/only its text/)
    expect(out.items[2]).toEqual({ id: 'gone', error: 'not on the board' })
  })
})

describe('observe_canvas shows groups with what they hold', () => {
  const grouped = {
    shapes: {
      g: { id: 'g', type: 'group', x: 0, y: 0, w: 500, h: 200, props: { label: 'Ideas' } },
      a: { id: 'a', type: 'note', parentId: 'g', x: 300, y: 0, w: 200, h: 200, props: { content: 'Second' } },
      b: { id: 'b', type: 'note', parentId: 'g', x: 0, y: 0, w: 200, h: 200, props: { content: 'First' } },
      loose: { id: 'loose', type: 'note', x: 900, y: 0, w: 200, h: 200, props: { content: 'Loose' } },
    },
  }
  const groupCtx = { getStoreState: () => grouped }

  it('lists a group\'s label, member count and member ids in reading order', async () => {
    const out = await handler({}, groupCtx)
    const row = out.shapes.find((s) => s.id === 'g')
    expect(row).toMatchObject({ type: 'group', label: 'Ideas', memberCount: 2, memberIds: ['b', 'a'] })
    expect(out.shapes.find((s) => s.id === 'loose').memberIds).toBeUndefined()
  })

  it('outlines a group with within, named by its label', async () => {
    const out = await handler({ within: 'g' }, groupCtx)
    expect(out.outline).toMatchObject({ id: 'g', type: 'group', text: 'Ideas', memberCount: 2 })
    expect(out.outline.children.map((kid) => kid.id)).toEqual(['b', 'a'])
  })
})

describe('observe_canvas reading SVG graphics and icon stamps (shapeIds)', () => {
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><path d="M10 10 L190 90"/></svg>'
  const svgState = {
    shapes: {
      art: { id: 'art', type: 'computed', x: 0, y: 0, w: 200.4, h: 99.6, props: { renderer: 'svg', rendererVersion: '1', source: SVG } },
      flow: { id: 'flow', type: 'computed', x: 300, y: 0, w: 480, h: 320, props: { source: 'flowchart LR\n  A --> B', renderError: 'Parse error on line 2' } },
      star: { id: 'star', type: 'primitive', x: 0, y: 300, w: 96, h: 96, props: { geo: 'icon', icon: 'star', fill: '#C2410C' } },
      ring: { id: 'ring', type: 'primitive', x: 200, y: 300, w: 80, h: 80, props: { geo: 'icon', icon: 'heart', fill: 'none', stroke: '#1D4ED8' } },
      bare: { id: 'bare', type: 'primitive', x: 400, y: 300, w: 80, h: 80, props: { geo: 'icon', icon: 'flag', fill: 'transparent' } },
      box: { id: 'box', type: 'primitive', x: 600, y: 300, w: 100, h: 100, props: { geo: 'rectangle', label: 'Box' } },
    },
  }
  const svgCtx = { getStoreState: () => svgState }

  it('returns an svg item\'s renderer, size and whole source', async () => {
    const out = await handler({ shapeIds: ['art'] }, svgCtx)
    expect(out.items[0]).toMatchObject({ id: 'art', type: 'computed', renderer: 'svg', w: 200, h: 100, content: SVG, hasMore: false })
    expect(out.items[0].renderError).toBeNull()
  })

  it('a computed item with no renderer reads as Mermaid, with its render error', async () => {
    const out = await handler({ shapeIds: ['flow'] }, svgCtx)
    expect(out.items[0]).toMatchObject({ renderer: 'mermaid', w: 480, h: 320, renderError: 'Parse error on line 2', content: 'flowchart LR\n  A --> B' })
  })

  it('gives an icon stamp its Lucide paths as ready-to-edit SVG, in the colour it is drawn', async () => {
    const out = await handler({ shapeIds: ['star', 'ring', 'bare', 'box'] }, svgCtx)
    const [star, ring, bare, box] = out.items
    expect(star.iconSvg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="96" height="96" viewBox="-3.38 -3.38 30.77 30.77" fill="none" stroke="#C2410C" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11\.525/)
    expect(star.iconSvg).toMatch(/<\/svg>$/)
    expect(ring.iconSvg).toContain('stroke="#1D4ED8"')
    expect(bare.iconSvg).toContain('stroke="#2A2928"')
    expect(box.iconSvg).toBeUndefined()
  })

  it('pads the viewBox so the graphic draws at the stamp\'s 0.78 scale, paths still on the 24 grid', async () => {
    const out = await handler({ shapeIds: ['star'] }, svgCtx)
    const [, minX, minY, side] = /viewBox="(\S+) (\S+) (\S+) \S+"/.exec(out.items[0].iconSvg).map(Number)
    // 24 Lucide units fill 0.78 of the box, centred: same size and place as PrimitiveShape.jsx draws them.
    expect(24 / side).toBeCloseTo(0.78, 3)
    expect(minX).toBeCloseTo(-(side - 24) / 2, 2)
    expect(minY).toBe(minX)
    expect(out.items[0].iconSvg).toContain('<path d="M11.525')
  })

  it('colours an icon as PrimitiveShape.jsx does: only a missing fill is the default blue', async () => {
    const icon = (props) => ({ id: 'i', type: 'primitive', x: 0, y: 0, w: 80, h: 80, props: { geo: 'icon', icon: 'star', ...props } })
    const read = async (props) => (await handler({ shapeIds: ['i'] }, { getStoreState: () => ({ shapes: { i: icon(props) } }) })).items[0].iconSvg
    expect(await read({})).toContain('stroke="#6E9AC9"')
    for (const fill of [null, '', 'none', 'transparent']) {
      expect(await read({ fill })).toContain('stroke="#2A2928"')
      expect(await read({ fill, stroke: '#1D4ED8' })).toContain('stroke="#1D4ED8"')
    }
  })
})
