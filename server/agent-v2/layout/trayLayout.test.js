import { describe, expect, it } from 'vitest'
import { TRAY_TOKENS, chooseSectionColumns, TRAY_KIND_SPECS, planStagingTray } from './trayLayout.js'

function makeNote(index) {
  return { kind: 'note', text: `Note ${index + 1}` }
}

function makeDoc(index) {
  return { kind: 'document', title: `Paper ${index + 1}`, content: `<p>Body ${index + 1}</p>` }
}

function makeShape(index) {
  return { kind: 'shape', geo: 'rectangle', label: `S${index + 1}` }
}

function plan(items, options = {}) {
  return planStagingTray({ items, title: 'Test tray', idPrefix: 'tray-test', origin: { x: 0, y: 0 }, ...options })
}

function childRects(result) {
  return result.ops
    .filter(op => op.opId !== result.frameId)
    .map(op => op.params.config)
    .map(config => ({ id: config.id, x: config.x, y: config.y, w: config.w, h: config.h, role: config.meta?.role }))
}

function rectsOverlap(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/** Mulberry32 — deterministic PRNG so a failing fuzz case is reproducible from its seed. */
function rng(seed) {
  let t = seed >>> 0
  return () => {
    t = (t + 0x6d2b79f5) >>> 0
    let r = Math.imul(t ^ (t >>> 15), 1 | t)
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

describe('chooseSectionColumns', () => {
  it('fills rows completely when the count divides evenly', () => {
    const grid = chooseSectionColumns(20, TRAY_KIND_SPECS.note, 1000)
    expect(grid.cols * grid.rows).toBe(20)
    expect(grid.emptyCells).toBe(0)
  })

  it('prefers a fuller last row over a wider-but-ragged grid', () => {
    const grid = chooseSectionColumns(7, TRAY_KIND_SPECS.note, 1000)
    expect(grid.emptyCells).toBeLessThanOrEqual(1)
  })

  it('keeps cells inside the kind size band even in a very wide tray', () => {
    const grid = chooseSectionColumns(2, TRAY_KIND_SPECS.note, TRAY_TOKENS.maxContentW)
    expect(grid.cellW).toBeLessThanOrEqual(TRAY_KIND_SPECS.note.maxW)
    expect(grid.cellW).toBeGreaterThanOrEqual(TRAY_KIND_SPECS.note.minW)
  })

  it('spreads a large section past its preferred column count to stay short', () => {
    // Twenty notes stacked at the preferred six-wide is five rows of tower.
    const grid = chooseSectionColumns(20, TRAY_KIND_SPECS.note, 1600)
    expect(grid.cols).toBeGreaterThan(TRAY_KIND_SPECS.note.maxCols)
    expect(grid.rows).toBeLessThanOrEqual(3)
    expect(grid.cellW).toBeGreaterThanOrEqual(TRAY_KIND_SPECS.note.minW)
  })
})

describe('content-driven cell heights', () => {
  it('keeps a staged TLDR compact instead of a half-empty page', () => {
    const short = plan([
      { kind: 'document', title: 'Paper', content: '<p>One line.</p>' },
      { kind: 'document', title: 'Paper 2', content: '<p>Also one line.</p>' },
    ])
    const [docs] = short.sections
    expect(docs.cell.h).toBe(TRAY_KIND_SPECS.document.minH)
  })

  it('gives a long paper a taller cell than a short one', () => {
    const body = `<p>${'Long staged body copy. '.repeat(80)}</p>`
    const long = plan([
      { kind: 'document', title: 'Paper', content: body },
      { kind: 'document', title: 'Paper 2', content: '<p>One line.</p>' },
    ])
    const short = plan([
      { kind: 'document', title: 'Paper', content: '<p>One line.</p>' },
      { kind: 'document', title: 'Paper 2', content: '<p>One line.</p>' },
    ])
    expect(long.sections[0].cell.h).toBeGreaterThan(short.sections[0].cell.h)
    expect(long.sections[0].cell.h).toBeLessThanOrEqual(TRAY_KIND_SPECS.document.maxH)
  })

  it('sizes every cell in a section to the longest item so the grid stays uniform', () => {
    const mixed = plan([
      { kind: 'document', title: 'Short', content: '<p>One line.</p>' },
      { kind: 'document', title: 'Long', content: `<p>${'More body copy. '.repeat(40)}</p>` },
    ])
    const heights = new Set(mixed.sections[0].items.map(item => item.rect.h))
    expect(heights.size).toBe(1)
  })

  it('leaves visual kinds on their fixed proportion', () => {
    const notes = plan([makeNote(0), makeNote(1), makeNote(2)])
    const [section] = notes.sections
    expect(section.cell.h).toBe(section.cell.w)
  })
})

describe('planStagingTray', () => {
  it('groups by kind and orders documents before notes', () => {
    const result = plan([
      makeNote(0), makeDoc(0), makeNote(1), makeDoc(1), makeShape(0),
    ])
    expect(result.sections.map(section => section.label)).toEqual(['Documents', 'Notes', 'Shapes'])
    expect(result.sections[0].rect.y).toBeLessThan(result.sections[1].rect.y)
  })

  it('honours explicit section labels and author order', () => {
    const result = plan([
      { kind: 'note', text: 'a', section: 'Open questions' },
      { kind: 'document', title: 'Paper', content: '<p>x</p>', section: 'Sources' },
      { kind: 'note', text: 'b', section: 'Open questions' },
    ])
    expect(result.sections.map(section => section.label)).toEqual(['Open questions', 'Sources'])
    expect(result.sections[0].items).toHaveLength(2)
  })

  it('parents every artifact to the tray frame', () => {
    const result = plan([makeNote(0), makeDoc(0)])
    const children = result.ops.filter(op => op.opId !== result.frameId)
    expect(children.length).toBeGreaterThan(0)
    expect(children.every(op => op.params.config.parentId === result.frameId)).toBe(true)
  })

  it('emits update ops (not creates) for adopted shapes', () => {
    const result = plan([
      { kind: 'note', adoptId: 'note-existing-1' },
      makeNote(1),
    ])
    const adopted = result.ops.find(op => op.params?.id === 'note-existing-1')
    expect(adopted.actionType).toBe('update')
    expect(adopted.params.config.parentId).toBe(result.frameId)
    expect(result.sections[0].items[0]).toMatchObject({ shapeId: 'note-existing-1', adopted: true })
  })

  it('is deterministic for the same input', () => {
    const items = [makeDoc(0), makeNote(0), makeNote(1), makeShape(0)]
    expect(JSON.stringify(plan(items))).toBe(JSON.stringify(plan(items)))
  })

  it('renders the founder scenario (20 notes + 6 documents) as an even grid', () => {
    const items = [
      ...Array.from({ length: 6 }, (_, i) => makeDoc(i)),
      ...Array.from({ length: 20 }, (_, i) => makeNote(i)),
    ]
    const result = plan(items)
    const [docs, notes] = result.sections
    expect(docs.label).toBe('Documents')
    expect(notes.label).toBe('Notes')
    // Both sections read as multi-column grids with at most one partial row.
    expect(docs.columns).toBeGreaterThanOrEqual(2)
    expect(notes.columns).toBeGreaterThanOrEqual(4)
    expect(docs.columns * docs.rows - 6).toBeLessThan(docs.columns)
    expect(notes.columns * notes.rows - 20).toBeLessThan(notes.columns)
    // Documents and notes share the same left rail.
    expect(docs.rect.x).toBe(notes.rect.x)
    expect(result.stats.frameAspect).toBeGreaterThan(0.5)
    expect(result.stats.frameAspect).toBeLessThan(3)
  })
})

describe('planStagingTray tidiness invariants (randomized)', () => {
  const KINDS = ['note', 'document', 'card', 'text', 'shape']

  function randomItems(random) {
    const noteCount = 4 + Math.floor(random() * 17) // 4..20
    const docCount = Math.floor(random() * 7) // 0..6
    const extras = Math.floor(random() * 5) // 0..4 of a random other kind
    const extraKind = KINDS[Math.floor(random() * KINDS.length)]
    return [
      ...Array.from({ length: noteCount }, (_, i) => makeNote(i)),
      ...Array.from({ length: docCount }, (_, i) => makeDoc(i)),
      ...Array.from({ length: extras }, (_, i) => (
        extraKind === 'shape'
          ? makeShape(i)
          : { kind: extraKind, text: `Extra ${i + 1}`, content: `<p>Extra ${i + 1}</p>`, title: `Extra ${i + 1}`, src: 'x.png' }
      )),
    ]
  }

  for (let seed = 1; seed <= 40; seed += 1) {
    it(`seed ${seed} produces a tidy, non-overlapping tray`, () => {
      const random = rng(seed)
      const items = randomItems(random)
      const result = plan(items)
      const { frame } = result
      const rects = childRects(result)

      // 1. Everything sits inside the frame's padded content box.
      for (const rect of rects) {
        expect(rect.x).toBeGreaterThanOrEqual(frame.x + TRAY_TOKENS.padding - 1)
        expect(rect.y).toBeGreaterThanOrEqual(frame.y + TRAY_TOKENS.padding - 1)
        expect(rect.x + rect.w).toBeLessThanOrEqual(frame.x + frame.w - TRAY_TOKENS.padding + 1)
        expect(rect.y + rect.h).toBeLessThanOrEqual(frame.y + frame.h - TRAY_TOKENS.padding + 1)
      }

      // 2. No two tray artifacts overlap.
      const itemRects = rects.filter(rect => rect.role === 'tray-item')
      expect(itemRects.length).toBe(items.length)
      for (let i = 0; i < itemRects.length; i += 1) {
        for (let j = i + 1; j < itemRects.length; j += 1) {
          expect(rectsOverlap(itemRects[i], itemRects[j])).toBe(false)
        }
      }

      for (const section of result.sections) {
        // 3. Uniform cells within a section.
        const widths = new Set(section.items.map(item => item.rect.w))
        const heights = new Set(section.items.map(item => item.rect.h))
        expect(widths.size).toBe(1)
        expect(heights.size).toBe(1)

        // 4. Column x positions are a small, evenly spaced set.
        const columns = [...new Set(section.items.map(item => item.rect.x))].sort((a, b) => a - b)
        expect(columns.length).toBe(Math.min(section.columns, section.items.length))
        for (let i = 1; i < columns.length; i += 1) {
          expect(columns[i] - columns[i - 1]).toBe(section.cell.w + TRAY_TOKENS.gutter)
        }

        // 5. Row spacing is one gutter, plus any strip reserved above a cell.
        expect(section.rowStride).toBe(section.cell.h + section.headroom + TRAY_TOKENS.gutter)
        const rows = [...new Set(section.items.map(item => item.rect.y))].sort((a, b) => a - b)
        for (let i = 1; i < rows.length; i += 1) {
          expect(rows[i] - rows[i - 1]).toBe(section.rowStride)
        }

        // 5b. The reserved strip above each cell stays inside the section block,
        //     so a document's title never lands on the divider rule above it.
        expect(rows[0] - section.rect.y).toBe(section.headroom)

        // 6. Rows fill left-to-right, and the partial row is never mostly holes —
        //    a last row trailing off is what makes a grid read as unfinished.
        const emptyCells = section.columns * section.rows - section.items.length
        expect(emptyCells).toBeLessThan(section.columns)
        expect(emptyCells / section.columns).toBeLessThanOrEqual(0.5)
      }

      // 7. Sections stack without overlapping and keep their reading order.
      for (let i = 1; i < result.sections.length; i += 1) {
        const previous = result.sections[i - 1].rect
        expect(result.sections[i].rect.y).toBeGreaterThan(previous.y + previous.h)
      }

      // 8. The tray reads as a board region, not a ribbon or a tower.
      expect(result.stats.frameAspect).toBeGreaterThan(0.6)
      expect(result.stats.frameAspect).toBeLessThan(3.2)

      // 9. The whole tray survives zoom-to-fit at a size a human can still read
      //    and drag. A tray you must zoom out past legibility to see is not a
      //    usable drop zone, however even its grid is.
      const fitZoom = Math.min(1440 / frame.w, 900 / frame.h)
      expect(fitZoom).toBeGreaterThan(0.45)

      expect(result.warnings).toEqual([])
    })
  }
})

describe('tray-item fitPolicy', () => {
  it('locks note and card cells so Em autofit cannot widen the grid', () => {
    const result = plan([
      { kind: 'note', text: 'Lead with the 3-week cost-avoidance window — pilot shows finance can defer the Q3 hire.' },
      { kind: 'note', text: 'Short' },
      { kind: 'card', text: 'A card that would otherwise grow past its tray cell' },
      { kind: 'document', title: 'Paper', content: '<p>Body</p>' },
    ])

    const noteOps = result.ops.filter(op =>
      op.actionType === 'create' && op.params?.type === 'note')
    expect(noteOps.length).toBe(3)
    for (const op of noteOps) {
      expect(op.params.config.meta.fitPolicy).toBe('fixed')
      expect(op.params.config.meta.role).toBe('tray-item')
    }

    const adopt = planStagingTray({
      items: [{ kind: 'note', text: 'Adopt me', adoptId: 'existing-note', adoptType: 'note' }],
      title: 'Adopt tray',
      idPrefix: 'tray-adopt',
      origin: { x: 0, y: 0 },
    })
    const update = adopt.ops.find(op => op.actionType === 'update')
    expect(update?.params?.config?.meta?.fitPolicy).toBe('fixed')
  })
})

describe('tray colours are the soft set agents use (A6-587)', () => {
  it('a note with no colour is the soft yellow; a shape with no fill the soft blue; a hex is kept', () => {
    const result = plan([makeNote(0), { kind: 'note', text: 'Mine', color: '#F5CA49' }, makeShape(0)])
    const configs = result.ops.map(op => op.params.config)
    expect(configs.find(c => c.text === 'Note 1').color).toBe('#FFE299')
    expect(configs.find(c => c.text === 'Mine').color).toBe('#F5CA49')
    expect(configs.find(c => c.label === 'S1').fill).toBe('#A8DAFF')
  })
})

describe('frame grid (reference hunt)', () => {
  const shot = (aspect, extra = {}) => ({
    kind: 'image',
    src: 'a6-asset://x',
    page: { url: 'https://example.com' },
    caption: 'Safe fit — the page names paper.',
    frameAspect: aspect,
    section: 'Keepers',
    ...extra,
  })

  it.each([
    ['window', 900 / 1440],
    ['full-page', 2.5],
    ['section', 0.75],
    ['image', 1],
  ])('gives every %s cell the same picture shape plus a caption band', (_frame, aspect) => {
    const items = [
      ...Array.from({ length: 5 }, () => shot(aspect)),
      ...Array.from({ length: 3 }, () => shot(aspect, { section: 'Near misses', frameScale: 0.7 })),
    ]
    const plan = planStagingTray({ items, title: 'Refs', idPrefix: 't' })
    const [keepers, near] = plan.sections
    expect((keepers.cell.h - 50) / keepers.cell.w).toBeCloseTo(aspect, 2)
    expect((near.cell.h - 50) / near.cell.w).toBeCloseTo(aspect, 2)
    expect(near.cell.w).toBeLessThan(keepers.cell.w)
    const images = plan.ops.filter((op) => op.params?.type === 'image')
    expect(images.every((op) => op.params.config.matteFrame && op.params.config.matteCaption)).toBe(true)
  })

  it('names a keeper with no picture in one footer line, not a sticky', () => {
    const items = [
      ...Array.from({ length: 4 }, () => shot(900 / 1440, { caption: 'Onyx Coffee Lab · Safe fit: coffee, roasters' })),
      ...Array.from({ length: 2 }, () => shot(900 / 1440, { section: 'Near misses', frameScale: 0.7, caption: 'Vox · Near miss' })),
    ]
    const hint = 'No picture: Condé Nast. Drag anything out, or right-click the tray and choose Keep this.'
    const plan = planStagingTray({ items, title: 'Refs', idPrefix: 't', hint })
    expect(plan.sections.map((section) => section.label)).toEqual([expect.stringMatching(/^Keepers/), expect.stringMatching(/^Near misses/)])
    expect(plan.ops.some((op) => op.params?.type === 'note')).toBe(false)
    const footer = plan.ops.filter((op) => op.params?.config?.meta?.role === 'tray-hint')
    expect(footer).toHaveLength(1)
    expect(footer[0].params.config.content).toBe(hint)
    const captions = plan.ops.filter((op) => op.params?.type === 'image').map((op) => op.params.config.matteCaption)
    expect(captions[0]).toBe('Onyx Coffee Lab · Safe fit: coffee, roasters')
  })

  it('keeps cover when a frame grid asks for it, contain otherwise', () => {
    const plan = planStagingTray({ items: [shot(0.75, { fit: 'cover' }), shot(0.75)], title: 'Refs', idPrefix: 't' })
    const fits = plan.ops.filter((op) => op.params?.type === 'image').map((op) => op.params.config.fit)
    expect(fits).toEqual(['cover', 'contain'])
  })
})
