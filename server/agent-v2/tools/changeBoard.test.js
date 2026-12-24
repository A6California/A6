import { describe, expect, it } from 'vitest'
import { MAX_CHANGES, compileChanges, freeGridOrigin, handler, insideFrameGrid, readChangeArgs, schema } from './changeBoard.js'
import { layoutShapes } from '../../../src/canvas-engine/layout/arrangeShapes.js'

const shapes = {
  a: { id: 'a', type: 'note', x: 0, y: 0, w: 240, h: 240, props: { content: 'A' } },
  b: { id: 'b', type: 'note', x: 300, y: 0, w: 240, h: 240, props: { content: 'B' } },
  c: { id: 'c', type: 'note', x: 600, y: 0, w: 240, h: 240, props: { content: 'C' } },
}
let n = 0
const newId = () => `new-${++n}`
const compile = (changes, extra = {}) => {
  n = 0
  return compileChanges({ changes }, { shapes, newId, ...extra })
}

describe('change_board compile', () => {
  it('an update of a primitive\'s text sets its label, as its create does', () => {
    const withShape = { ...shapes, p: { id: 'p', type: 'primitive', x: 0, y: 400, w: 160, h: 100, props: { geo: 'rectangle', label: 'Old' } } }
    const out = compile([
      { op: 'update', id: 'p', text: 'New words' },
      { op: 'update', id: 'a', text: 'A2' },
      { op: 'update', id: 'p', text: 'ignored', label: 'Wins' },
    ], { shapes: withShape })
    expect(out.error).toBeUndefined()
    expect(out.operations[0].params).toEqual({ id: 'p', config: { label: 'New words' } })
    expect(out.operations[1].params).toEqual({ id: 'a', config: { content: 'A2' } })
    expect(out.operations[2].params.config.label).toBe('Wins')
  })

  it('turns one list into one batch, in order', () => {
    const out = compile([
      { op: 'update', id: 'a', text: 'A2', color: 'blue' },
      { op: 'move', ids: ['b', 'c'], dx: 10 },
      { op: 'delete', ids: ['c'] },
    ])
    expect(out.error).toBeUndefined()
    expect(out.operations.map((op) => op.actionType)).toEqual(['update', 'manipulate', 'manipulate', 'manipulate'])
    // Look words go through the board's style edit, as classic update_shape did, after the text.
    expect(out.operations[0].params).toEqual({ id: 'a', config: { content: 'A2' } })
    expect(out.operations[1].params).toEqual({ operation: 'style', targets: ['a'], params: { color: 'blue' } })
    expect(out.operations[2].params).toMatchObject({ operation: 'move', targets: ['b', 'c'], params: { dx: 10 } })
    expect(out.operations[3].params).toMatchObject({ operation: 'delete', targets: ['c'] })
    expect(out.counts).toEqual({ create: 0, update: 1, move: 2, connect: 0, delete: 1 })
  })

  it('applies nothing when an id is not on the board, and names it', () => {
    const out = compile([{ op: 'update', id: 'a', text: 'x' }, { op: 'delete', ids: ['ghost'] }])
    expect(out.operations).toBeUndefined()
    expect(out.error).toMatch(/Nothing was changed/)
    expect(out.error).toMatch(/ghost/)
  })

  it('places new items with no x,y together in free space, clear of what is there', () => {
    const out = compile([
      { op: 'create', type: 'note', text: 'one' },
      { op: 'create', type: 'note', text: 'two' },
      { op: 'create', type: 'note', text: 'three' },
    ])
    const creates = out.operations.filter((op) => op.actionType === 'create').map((op) => op.params.config)
    expect(creates).toHaveLength(3)
    for (const config of creates) {
      expect(config.variant).toBe('sticky')
      // Right of everything on the board (c ends at x=840).
      expect(config.x).toBeGreaterThan(840)
    }
    expect(new Set(creates.map((config) => config.x)).size).toBe(3)
    // The board lays them out again from their real sizes.
    expect(out.operations.at(-1).params).toMatchObject({ operation: 'layout', targets: ['new-1', 'new-2', 'new-3'] })
  })

  it('keeps a given place and does not re-lay it out', () => {
    const out = compile([{ op: 'create', type: 'card', text: 'here', x: 5005, y: 6 }])
    expect(out.operations).toHaveLength(1)
    expect(out.operations[0].params.config).toMatchObject({ variant: 'card', x: 5005, y: 6, content: 'here' })
  })

  it('lets a later change use a new item by its ref', () => {
    const out = compile([
      { op: 'create', type: 'note', text: 'new', ref: 'n1' },
      { op: 'connect', from: 'a', to: 'n1', label: 'leads to' },
    ])
    const arrow = out.operations.find((op) => op.params.type === 'arrow')
    expect(arrow.params.config.startBinding).toEqual({ shapeId: 'a' })
    expect(arrow.params.config.endBinding).toEqual({ shapeId: 'new-1' })
    expect(arrow.params.config.label).toBe('leads to')
    expect(out.created).toEqual([
      { id: 'new-1', ref: 'n1', type: 'note' },
      { id: 'new-2', type: 'arrow', from: 'a', to: 'new-1' },
    ])
  })

  it('arrange asks the board for a layout; it computes no coordinates itself', () => {
    const out = compile([{ op: 'arrange', ids: ['a', 'b', 'c'], layout: 'grid', columns: 2 }])
    expect(out.operations).toHaveLength(1)
    expect(out.operations[0].params).toEqual({ operation: 'layout', targets: ['a', 'b', 'c'], params: { layout: 'grid', columns: 2, gap: 40 } })
  })

  it('refuses a changed item after its delete in the same call', () => {
    const out = compile([{ op: 'delete', ids: ['a'] }, { op: 'update', id: 'a', text: 'x' }])
    expect(out.error).toMatch(/"a"/)
  })

  it('reads a new item\'s words from label or content, and refuses one with no words', () => {
    // Seen in the race: three cluster labels created as text with `label`, landing empty.
    const out = compile([{ op: 'create', type: 'text', label: 'Animals', x: 0, y: 0 }, { op: 'create', type: 'note', content: 'Otter', x: 0, y: 300 }])
    expect(out.operations.map((op) => op.params.config.content)).toEqual(['Animals', 'Otter'])
    expect(compile([{ op: 'create', type: 'text', x: 0, y: 0 }]).error).toMatch(/change 1 \(create text\): a new text needs "text"/)
    expect(compile([{ op: 'update', id: 'a', content: 'A3' }]).operations[0].params.config.content).toBe('A3')
  })

  it('sends a document, frame and shape their planned size, so a doc does not land sticky-sized', () => {
    const out = compile([
      { op: 'create', type: 'document', title: 'Brief', text: 'Body' },
      { op: 'create', type: 'frame', label: 'Box' },
      { op: 'create', type: 'rectangle', label: 'R' },
      { op: 'create', type: 'document', title: 'Wide', text: 'x', w: 600 },
      { op: 'create', type: 'note', text: 'fits its text' },
    ])
    const sizes = out.operations.filter((op) => op.actionType === 'create').map(({ params: { config } }) => [config.w, config.h])
    expect(sizes).toEqual([[680, 960], [1920, 1360], [160, 100], [600, 960], [undefined, undefined]])
  })

  it('turns Markdown into real headings and lists on a document, and leaves notes and HTML alone', () => {
    const withDoc = { ...shapes, d: { id: 'd', type: 'text-document', x: 0, y: 400, w: 400, h: 500, props: { title: 'Plan', content: '<p>Goals</p><p>Ship it</p>' } } }
    n = 0
    const out = compileChanges({ changes: [
      { op: 'update', id: 'd', text: '## Goals\n\n- Ship **it**\n- Then rest' },
      { op: 'update', id: 'a', text: '## not a doc' },
      { op: 'create', type: 'document', title: 'New', text: '# Title\n\nBody', x: 0, y: 0 },
      { op: 'update', id: 'd', text: '<h2>Kept</h2><p>as is</p>' },
    ] }, { shapes: withDoc, newId })
    const [doc, note, made, html] = out.operations.map((op) => op.params.config.content)
    expect(doc).toMatch(/<h2[^>]*>Goals<\/h2>/)
    expect(doc).toMatch(/<li>.*Ship <strong>it<\/strong>/s)
    expect(note).toBe('## not a doc')
    expect(made).toMatch(/<h1[^>]*>Title<\/h1>/)
    expect(html).toBe('<h2>Kept</h2><p>as is</p>')
  })

  it('a document rewrite clears an older rich copy, and an empty text does not hide content', () => {
    const rich = { d: { id: 'd', type: 'text-document', x: 0, y: 0, w: 400, h: 500, props: { title: 'Plan', content: 'old', htmlContent: '<p>old</p>' } } }
    n = 0
    const out = compileChanges({ changes: [
      { op: 'update', id: 'd', text: '## New' },
      { op: 'create', type: 'document', title: 'T', text: '', content: '## From content', x: 0, y: 900 },
    ] }, { shapes: rich, newId })
    expect(out.operations[0].params.config.htmlContent).toBe('')
    expect(out.operations[0].params.config.content).toMatch(/<h2[^>]*>New<\/h2>/)
    expect(out.operations[1].params.config.content).toMatch(/<h2[^>]*>From content<\/h2>/)
    // An empty text on an update is not a rewrite: content is used, or nothing is.
    expect(compileChanges({ changes: [{ op: 'update', id: 'd', text: '', content: '## Kept' }] }, { shapes: rich, newId }).operations[0].params.config.content).toMatch(/Kept/)
    expect(compileChanges({ changes: [{ op: 'update', id: 'd', text: '' }] }, { shapes: rich, newId }).error).toMatch(/update needs something/)
    // A document with no rich copy is left without the extra field.
    const plainDoc = { d: { id: 'd', type: 'text-document', x: 0, y: 0, w: 400, h: 500, props: { content: '<p>old</p>' } } }
    expect(compileChanges({ changes: [{ op: 'update', id: 'd', text: 'x' }] }, { shapes: plainDoc, newId }).operations[0].params.config).not.toHaveProperty('htmlContent')
  })

  it('a shortened document keeps its title and dateline when the new body brings none', () => {
    const head = '<h1>E-bikes</h1><p class="a6-doc-meta">Nov 21 · Research by A6</p>'
    const doc = { d: { id: 'd', type: 'document', x: 0, y: 0, w: 600, h: 900, props: { title: 'E-bikes', content: `${head}<h2>Long</h2><p>${'x'.repeat(200)}</p>` } } }
    const kept = compileChanges({ changes: [{ op: 'update', id: 'd', text: '## Pace\n\nShort.' }] }, { shapes: doc, newId }).operations[0].params.config.content
    expect(kept.startsWith(head)).toBe(true)
    expect(kept).toMatch(/<h2[^>]*>Pace<\/h2>/)
    // A body with its own title is taken as it comes.
    const own = compileChanges({ changes: [{ op: 'update', id: 'd', text: '# New title\n\nShort.' }] }, { shapes: doc, newId }).operations[0].params.config.content
    expect(own).not.toContain('E-bikes')
  })

  it('spaces hand-placed new items that would sit on each other, keeping the corner and columns', () => {
    // Seen in the race: ten cards in two columns with a 160 px row step under 240 px notes.
    const changes = Array.from({ length: 6 }, (_, i) => ({ op: 'create', type: 'note', text: `Point ${i + 1}`, x: 2000 + (i % 2) * 260, y: Math.floor(i / 2) * 160 }))
    const out = compile(changes)
    const spots = out.operations.filter((op) => op.actionType === 'create').map((op) => [op.params.config.x, op.params.config.y])
    expect(spots).toEqual([[2000, 0], [2280, 0], [2000, 280], [2280, 280], [2000, 560], [2280, 560]])
    expect(out.operations.at(-1).params).toMatchObject({ operation: 'layout', params: { columns: 2 } })
    expect(out.notes[0]).toMatch(/overlapped/)
    // Items that do not overlap stay exactly where the model put them.
    const fine = compile([{ op: 'create', type: 'note', text: 'a', x: 2000, y: 0 }, { op: 'create', type: 'note', text: 'b', x: 2300, y: 0 }])
    expect(fine.operations).toHaveLength(2)
    expect(fine.notes).toEqual([])
  })

  it('"beside" puts new items next to an item, and falls back to free space when that side is taken', () => {
    const doc = { d: { id: 'd', type: 'document', x: 0, y: 0, w: 640, h: 1500, props: { content: '<p>x</p>' } } }
    n = 0
    const out = compileChanges({ changes: Array.from({ length: 10 }, (_, i) => ({ op: 'create', type: 'note', text: `Card ${i + 1}`, beside: 'd' })) }, { shapes: doc, newId })
    const spots = out.operations.filter((op) => op.actionType === 'create').map((op) => op.params.config)
    expect(spots[0]).toMatchObject({ x: 720, y: 0 })
    expect(new Set(spots.map((c) => c.x)).size).toBe(2)
    expect(spots.every((c) => c.x >= 640 + 40)).toBe(true)
    const blocked = { ...doc, w: { id: 'w', type: 'note', x: 760, y: 100, w: 240, h: 240, props: { content: 'in the way' } } }
    n = 0
    const moved = compileChanges({ changes: [{ op: 'create', type: 'note', text: 'Card', beside: 'd' }] }, { shapes: blocked, newId })
    expect(moved.operations[0].params.config.x).toBeGreaterThan(1000)
    expect(compile([{ op: 'create', type: 'note', text: 'x', beside: 'ghost' }]).error).toMatch(/ghost/)
  })

  it('rejects an unknown op or an empty update with the change number', () => {
    expect(compile([{ op: 'paint', id: 'a' }]).error).toMatch(/change 1 \(paint "a"\): unknown op "paint"/)
    expect(compile([{ op: 'update', id: 'a' }]).error).toMatch(/change 1 \(update "a"\): update needs something/)
    expect(compileChanges({}, { shapes }).error).toMatch(/needs "changes"/)
  })
})

describe('change_board errors Em can fix in one retry', () => {
  const ids21 = Array.from({ length: 21 }, (_, i) => `img-${i}`)
  const many = Object.fromEntries(ids21.map((id, i) => [id, { id, type: 'image', x: i * 50, y: 0, w: 200, h: 150, props: {} }]))

  it('reads update_shape\'s layout form (the 21-image tidy turn) as one arrange, and says so', () => {
    // The call that failed with "change_board needs changes": a skill taught update_shape's shape.
    const out = compileChanges({ targets: ids21, operation: 'layout', params: { layout: 'grid', columns: 5, gap: 24 } }, { shapes: many, newId })
    expect(out.error).toBeUndefined()
    expect(out.operations).toHaveLength(1)
    expect(out.operations[0].params).toMatchObject({ operation: 'layout', targets: ids21, params: { layout: 'grid', columns: 5, gap: 24 } })
    expect(out.notes[0]).toMatch(/update_shape's form/)
  })

  it('keeps the 200-change cap in the handler, since the schema cannot carry it (Gemini serves no capped list of this item)', () => {
    expect(schema.function.parameters.properties.changes.maxItems).toBeUndefined()
    const changes = Array.from({ length: MAX_CHANGES + 1 }, () => ({ op: 'create', type: 'note', text: 'x' }))
    const out = compileChanges({ changes }, { shapes: many, newId })
    expect(out.code).toBe('too_many')
    expect(out.error).toMatch(/limit is 200/)
  })

  it('says a cut-off call was not complete JSON, and that nothing changed', () => {
    const cut = '{"goal":"Tidy","changes":[{"op":"arrange","ids":["img-0","img-1","im'
    const out = compileChanges(cut, { shapes: many, newId })
    expect(out.code).toBe('bad_arguments')
    expect(out.error).toMatch(/^Nothing was changed: the call's arguments were not complete JSON/)
    expect(out.error).toMatch(/split it into smaller/)
    expect(compileChanges({ changes: '[{"op":"delete","ids":["a"' }, { shapes, newId }).error).toMatch(/the "changes" list was not complete JSON/)
  })

  it('reads the list sent as text, one change with no list, or another list name', () => {
    expect(compile(JSON.stringify([{ op: 'update', id: 'a', text: 'x' }])).operations).toHaveLength(1)
    expect(compileChanges({ changes: { op: 'delete', id: 'a' } }, { shapes, newId }).operations[0].params).toMatchObject({ operation: 'delete', targets: ['a'] })
    expect(compileChanges({ op: 'move', ids: ['a'], dx: 5 }, { shapes, newId }).operations).toHaveLength(1)
    expect(compileChanges({ operations: [{ op: 'update', id: 'a', color: 'red' }] }, { shapes, newId }).operations).toHaveLength(1)
    expect(readChangeArgs({ goal: 'g', changes: [] }).error).toMatch(/needs "changes"/)
  })

  it('names what it got when there is no list at all', () => {
    const out = compileChanges({ goal: 'Tidy', layout: 'grid' }, { shapes, newId })
    expect(out.error).toMatch(/It got "goal", "layout" and no list/)
    expect(out.error).toMatch(/"op": "arrange"/)
  })

  it('reads common op words and target(s) as ids', () => {
    const out = compile([
      { op: 'remove', target: 'c' },
      { op: 'tidy', targets: ['a', 'b'], layout: 'row' },
      { operation: 'edit', shapeId: 'a', text: 'A2' },
    ])
    expect(out.error).toBeUndefined()
    expect(out.operations.map((op) => op.params.operation || op.actionType)).toEqual(['delete', 'layout', 'update'])
  })

  it('lists every problem at once, each with the change and what it would have touched', () => {
    const out = compile([
      { op: 'update', id: 'a', text: 'fine' },
      { op: 'update', id: 'b' },
      { op: 'delete', ids: ['ghost'] },
      { op: 'arrange', ids: ['a', 'b'], layout: 'spiral' },
      { op: 'connect', from: 'a' },
    ])
    expect(out.operations).toBeUndefined()
    expect(out.code).toBe('invalid_changes')
    expect(out.error).toMatch(/^Nothing was changed: 4 of 5 changes have problems/)
    expect(out.error).toMatch(/change 2 \(update "b"\): update needs something to set/)
    expect(out.error).toMatch(/change 3 \(delete "ghost"\): "ghost" is not on the board/)
    expect(out.error).toMatch(/change 4 \(arrange "a", "b"\): layout "spiral"/)
    expect(out.error).toMatch(/change 5 \(connect "a" → "\?"\): connect needs "from" and "to"/)
    expect(out.problems.map((p) => p.change)).toEqual([2, 3, 4, 5])
  })

  it('points an unknown id at the id it most likely meant', () => {
    const board = { 'shape:abc': { id: 'shape:abc', type: 'note', x: 0, y: 0, w: 240, h: 240, props: { content: 'Ideas' } } }
    const run = (changes) => compileChanges({ changes }, { shapes: board, newId }).error
    expect(run([{ op: 'delete', id: 'abc' }])).toMatch(/did you mean "shape:abc"/)
    expect(run([{ op: 'delete', id: 'Ideas' }])).toMatch(/that is an item's text; its id is "shape:abc"/)
    expect(run([{ op: 'connect', from: 'one', to: 'shape:abc' }, { op: 'create', type: 'note', text: 'x', ref: 'one' }])).toMatch(/ref "one" is made by change 2; a ref works only after/)
    expect(run([{ op: 'delete', id: 'shape:abc' }, { op: 'update', id: 'shape:abc', text: 'y' }])).toMatch(/deleted by change 1 earlier in this call/)
  })

  it('keeps code unknown_target when every problem is a missing id', () => {
    expect(compile([{ op: 'delete', ids: ['ghost'] }]).code).toBe('unknown_target')
  })

  it('auto-expands mind-map nodes on change_board move so the entire map moves together', () => {
    const board = {
      doc: { id: 'doc', type: 'document', x: 100, y: 200, w: 600, h: 700, props: {} },
      root: { id: 'root', type: 'mindnode', x: 760, y: 400, w: 168, h: 44, props: { content: 'Prompt' }, meta: { mindmap: { mapId: 'map-42', parentId: null } } },
      child: { id: 'child', type: 'mindnode', x: 1020, y: 360, w: 168, h: 44, props: { content: 'Voice' }, meta: { mindmap: { mapId: 'map-42', parentId: 'root' } } },
    }
    const out = compileChanges({ changes: [{ op: 'move', ids: ['doc', 'root'], side: 'below', anchor: 'doc' }] }, { shapes: board, newId })
    expect(out.error).toBeUndefined()
    expect(out.operations[0].params.targets).toEqual(['doc', 'root', 'child'])
    // Note counts only the 2 mind-map nodes, not the document moved alongside them.
    expect(out.notes.some((note) => /all 2 nodes/i.test(note))).toBe(true)
  })

  it('honors side and anchor on change_board create', () => {
    const board = { doc: { id: 'doc', type: 'document', x: 100, y: 200, w: 600, h: 700, props: {} } }
    const out = compileChanges({ changes: [{ op: 'create', type: 'note', text: 'Under doc', anchor: 'doc', side: 'below' }] }, { shapes: board, newId })
    expect(out.error).toBeUndefined()
    const cfg = out.operations[0].params.config
    expect(cfg.x).toBe(100)
    expect(cfg.y).toBeGreaterThanOrEqual(200 + 700 + 40)
  })

  it('moves any canvas object (image, doc, frame, diagram, notes) spatially with side + anchor', () => {
    const board = {
      doc: { id: 'doc', type: 'document', x: 100, y: 200, w: 600, h: 700, props: {} },
      img: { id: 'img', type: 'image', x: 760, y: 200, w: 400, h: 300, props: {} },
      diagram: { id: 'diagram', type: 'computed', x: 760, y: 560, w: 400, h: 300, props: {} },
    }
    const out = compileChanges({ changes: [{ op: 'move', ids: ['img'], side: 'left', anchor: 'doc' }] }, { shapes: board, newId })
    expect(out.error).toBeUndefined()
    const { dx, dy } = out.operations[0].params.params
    expect(board.img.x + dx + board.img.w).toBeLessThanOrEqual(board.doc.x - 48)
    expect(board.img.y + dy).toBe(board.doc.y)
  })
})

describe('change_board keeps arrows it deletes and connects again', () => {
  const diagram = {
    ...shapes,
    ab: { id: 'ab', type: 'arrow', x: 0, y: 0, w: 1, h: 1, props: { startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' }, routing: 'curved' } },
    ba: { id: 'ba', type: 'arrow', x: 0, y: 0, w: 1, h: 1, props: { startBinding: { shapeId: 'b' }, endBinding: { shapeId: 'a' }, label: 'No' } },
    bc: { id: 'bc', type: 'arrow', x: 0, y: 0, w: 1, h: 1, props: { startBinding: { shapeId: 'b' }, endBinding: { shapeId: 'c' } } },
  }

  it('updates a re-connected arrow in place: no delete, no new arrow, same ends and direction', () => {
    const out = compile([
      { op: 'move', ids: ['b'], dy: 120 },
      { op: 'delete', ids: ['ab', 'ba'] },
      { op: 'connect', from: 'a', to: 'b', routing: 'elbow' },
      { op: 'connect', from: 'b', to: 'a', routing: 'elbow', label: 'No' },
    ], { shapes: diagram })
    expect(out.error).toBeUndefined()
    expect(out.counts).toMatchObject({ delete: 0, connect: 0, update: 2 })
    expect(out.created).toEqual([])
    const updates = out.operations.filter((op) => op.actionType === 'update')
    expect(updates.map((op) => op.params.id)).toEqual(['ab', 'ba'])
    expect(updates[0].params.config).toMatchObject({ routing: 'elbow', label: '', arrowheadEnd: 'arrow', arrowheadStart: 'none' })
    expect(updates[1].params.config).toMatchObject({ routing: 'elbow', label: 'No' })
    expect(out.operations.some((op) => op.params?.operation === 'delete')).toBe(false)
  })

  it('still deletes arrows that are not drawn again, and a reversed arrow is a new one', () => {
    const out = compile([
      { op: 'delete', ids: ['ab', 'bc'] },
      { op: 'connect', from: 'b', to: 'a' },
    ], { shapes: diagram })
    expect(out.counts).toMatchObject({ delete: 2, connect: 1, update: 0 })
    expect(out.operations.find((op) => op.params?.operation === 'delete').params.targets).toEqual(['ab', 'bc'])
  })

  it('keeps one arrow per connect when the same pair is connected twice', () => {
    const out = compile([
      { op: 'delete', ids: ['ab'] },
      { op: 'connect', from: 'a', to: 'b' },
      { op: 'connect', from: 'a', to: 'b', label: 'again' },
    ], { shapes: diagram })
    expect(out.counts).toMatchObject({ delete: 0, connect: 1, update: 1 })
  })
})

describe('freeGridOrigin', () => {
  it('uses the view when it is free and the far right when it is not', () => {
    const size = { w: 240, h: 240 }
    const viewport = { x: 0, y: 0, w: 1400, h: 900 }
    expect(freeGridOrigin({ count: 2, size, occupied: [], viewport }).x).toBeGreaterThan(0)
    const occupied = [{ x: 0, y: 0, w: 1400, h: 900 }]
    expect(freeGridOrigin({ count: 2, size, occupied, viewport }).x).toBeGreaterThanOrEqual(1400)
  })
})

describe('change_board handler', () => {
  it('sends one batch and reports what landed', async () => {
    const batches = []
    const ctx = {
      getStoreState: () => ({ shapes }),
      clientBridge: {
        async applyCanvasBatch(batch) {
          batches.push(batch)
          return { success: true, applied: batch.operations.length, createdIds: batch.operations.filter((op) => op.actionType === 'create').map((op) => op.params.config.id), operationResults: batch.operations.map(() => ({ success: true })) }
        },
      },
    }
    const out = await handler({ goal: 'Add and fix', changes: [{ op: 'create', type: 'note', text: 'hi' }, { op: 'update', id: 'a', text: 'A!' }] }, ctx)
    expect(batches).toHaveLength(1)
    expect(batches[0].goal).toBe('Add and fix')
    expect(out).toMatchObject({ confirmed: true, requested: 2, applied: 2, counts: { create: 1, update: 1 } })
    expect(out.createdIds).toHaveLength(1)
    expect(out.summary).toMatch(/One undo step/)
  })

  it('does not call the board when the list is wrong', async () => {
    let called = false
    const ctx = { getStoreState: () => ({ shapes }), clientBridge: { async applyCanvasBatch() { called = true; return {} } } }
    const out = await handler({ changes: [{ op: 'delete', ids: ['nope'] }] }, ctx)
    expect(called).toBe(false)
    expect(out).toMatchObject({ confirmed: false, applied: 0 })
  })

  it('reports an operation the board refused', async () => {
    const ctx = {
      getStoreState: () => ({ shapes }),
      clientBridge: { async applyCanvasBatch() { return { success: false, applied: 0, operationResults: [{ success: false, error: 'locked' }] } } },
    }
    const out = await handler({ changes: [{ op: 'update', id: 'a', text: 'x' }] }, ctx)
    expect(out.confirmed).toBe(false)
    expect(out.errors[0]).toBe('change 1 (update "a"): locked')
  })

  it('names the failed change by its number when only part of the list landed', async () => {
    const ctx = {
      getStoreState: () => ({ shapes }),
      clientBridge: {
        async applyCanvasBatch(batch) {
          return { success: false, applied: 2, operationResults: batch.operations.map((op, i) => (i === 1 ? { success: false, error: 'locked' } : { success: true })) }
        },
      },
    }
    const out = await handler({ changes: [{ op: 'update', id: 'a', text: 'x' }, { op: 'move', ids: ['b'], dx: 5 }, { op: 'update', id: 'c', color: 'red' }] }, ctx)
    expect(out.errors).toEqual(['change 2 (move "b"): locked'])
    expect(out.summary).toMatch(/2 of 3 steps landed; 1 did not.*Send only the failed changes again/)
  })

  it('counts a change that landed only in part as not landed, so the count agrees with the errors', async () => {
    const ctx = {
      getStoreState: () => ({ shapes }),
      clientBridge: {
        async applyCanvasBatch(batch) {
          // The board counts the half-landed style edit as applied.
          return { success: true, applied: 3, operationResults: batch.operations.map((op, i) => (i === 1 ? { success: true, partial: true, error: 'stroke "not-a-colour" is not a colour' } : { success: true })) }
        },
      },
    }
    const out = await handler({ changes: [{ op: 'update', id: 'a', text: 'x' }, { op: 'update', id: 'b', stroke: 'not-a-colour' }, { op: 'update', id: 'c', text: 'y' }] }, ctx)
    expect(out).toMatchObject({ confirmed: false, requested: 3, applied: 2 })
    expect(out.errors).toHaveLength(1)
    expect(out.summary).toMatch(/2 of 3 steps landed; 1 did not/)
  })

  it('takes its goal from arguments that arrived as text', async () => {
    const batches = []
    const ctx = { getStoreState: () => ({ shapes }), clientBridge: { async applyCanvasBatch(batch) { batches.push(batch); return { success: true, applied: 1 } } } }
    await handler(JSON.stringify({ goal: 'Recolor', changes: [{ op: 'update', id: 'a', color: 'red' }] }), ctx)
    expect(batches[0].goal).toBe('Recolor')
  })

  it('draws an arrow with the routing, dash and ends asked for', () => {
    const out = compile([
      { op: 'connect', from: 'a', to: 'b', routing: 'elbow', dash: 'dashed', arrowheadStart: 'dot' },
      { op: 'connect', from: 'b', to: 'c', routing: 'straight' },
      { op: 'connect', from: 'a', to: 'c' },
    ])
    expect(out.error).toBeUndefined()
    const [elbow, straight, plain] = out.operations.map((op) => op.params.config)
    expect(elbow).toMatchObject({ routing: 'elbow', bend: 0, dash: 'dashed', arrowheadStart: 'dot', arrowheadEnd: 'arrow' })
    expect(straight).toMatchObject({ routing: 'direct', bend: 0 })
    expect(plain.routing).toBeUndefined()
  })

  it('draws an arrow 1px wide unless a width is asked for', () => {
    const out = compile([
      { op: 'connect', from: 'a', to: 'b' },
      { op: 'connect', from: 'b', to: 'c', strokeWidth: 3 },
    ])
    const [plain, heavy] = out.operations.map((op) => op.params.config)
    expect(plain.strokeWidth).toBe(1)
    expect(heavy.strokeWidth).toBe(3)
  })

  it('reads routing words the model reaches for, and refuses ones it cannot draw', () => {
    expect(compile([{ op: 'connect', from: 'a', to: 'b', routing: 'Orthogonal' }]).operations[0].params.config.routing).toBe('elbow')
    const out = compile([{ op: 'connect', from: 'a', to: 'b', routing: 'zigzag' }, { op: 'connect', from: 'a', to: 'b', arrowheadEnd: 'star' }, { op: 'connect', from: 'a', to: 'b', dash: 'wavy' }])
    expect(out.error).toMatch(/change 1.*routing "zigzag" is not one of curved, elbow, straight/)
    expect(out.error).toMatch(/change 2.*arrowheadEnd "star" is not one of/)
    expect(out.error).toMatch(/change 3.*dash "wavy" is not one of solid, dashed, dotted/)
  })

  it('restyles an existing arrow, and an arrow made earlier in the same call', () => {
    const board = { ...shapes, arr: { id: 'arr', type: 'arrow', x: 0, y: 0, w: 1, h: 1, props: { routing: 'curved' } } }
    n = 0
    const out = compileChanges({ changes: [
      { op: 'update', id: 'arr', routing: 'elbow', arrowheadStart: 'arrow', label: 'both ways' },
      { op: 'connect', from: 'b', to: 'c' },
      { op: 'update', id: 'new-1', routing: 'straight' },
    ] }, { shapes: board, newId })
    expect(out.error).toBeUndefined()
    expect(out.operations[0].params).toEqual({ id: 'arr', config: { label: 'both ways', routing: 'elbow', bend: 0, arrowheadStart: 'arrow' } })
    expect(out.operations[2].params).toEqual({ id: 'new-1', config: { routing: 'direct', bend: 0 } })
  })

  it('says routing is for arrows when it is asked of a note', () => {
    const out = compile([{ op: 'update', ids: ['a', 'b'], routing: 'elbow' }])
    expect(out.error).toMatch(/routing and arrowheads are for arrows; "a", "b" are not arrows/)
    expect(compile([{ op: 'update', id: 'a', dash: 'dashed' }]).error).toBeUndefined()
  })

  it('lines up right edges, centres or bottoms with an align change', () => {
    const out = compile([
      { op: 'align', ids: ['a', 'b', 'c'], align: 'right' },
      { op: 'align', ids: ['a', 'b'], align: 'centre' },
      { op: 'align', ids: ['b', 'c'], align: 'bottom' },
    ])
    expect(out.error).toBeUndefined()
    expect(out.operations.map((op) => op.params)).toEqual([
      { operation: 'align', targets: ['a', 'b', 'c'], params: { alignment: 'right' } },
      { operation: 'align', targets: ['a', 'b'], params: { alignment: 'center' } },
      { operation: 'align', targets: ['b', 'c'], params: { alignment: 'bottom' } },
    ])
    expect(out.counts.move).toBe(7)
  })

  it('refuses an align with one id or no edge, and says which', () => {
    const out = compile([{ op: 'align', ids: ['a'], align: 'left' }, { op: 'align', ids: ['a', 'b'] }, { op: 'align', ids: ['a', 'b'], align: 'diagonal' }])
    expect(out.error).toMatch(/change 1.*align needs 2 or more ids/)
    expect(out.error).toMatch(/change 2.*align needs "align": one of left, center, right, top, middle, bottom/)
    expect(out.error).toMatch(/change 3.*align "diagonal" is not one of/)
  })

  it('arranges a row by its bottoms and a column by its right edges', () => {
    const out = compile([
      { op: 'arrange', ids: ['a', 'b', 'c'], layout: 'row', align: 'bottom' },
      { op: 'arrange', ids: ['a', 'b'], layout: 'column', align: 'right' },
      { op: 'arrange', ids: ['a', 'b'], layout: 'column', align: 'left' },
    ])
    expect(out.error).toBeUndefined()
    expect(out.operations.map((op) => `${op.params.operation}${op.params.params.alignment ? `:${op.params.params.alignment}` : ''}`))
      .toEqual(['layout', 'align:bottom', 'layout', 'align:right', 'layout'])
  })

  it('keeps the edge in update_shape\'s layout form', () => {
    n = 0
    const out = compileChanges({ operation: 'layout', targets: ['a', 'b'], params: { layout: 'row', alignment: 'bottom' } }, { shapes, newId })
    expect(out.error).toBeUndefined()
    expect(out.operations.map((op) => op.params.operation)).toEqual(['layout', 'align'])
    expect(out.operations[1].params.params.alignment).toBe('bottom')
  })

  it('says when an arrange align does not fit its layout', () => {
    expect(compile([{ op: 'arrange', ids: ['a', 'b'], layout: 'row', align: 'right' }]).error).toMatch(/align "right" does not fit a row: use top, middle, bottom/)
    expect(compile([{ op: 'arrange', ids: ['a', 'b'], align: 'right' }]).error).toMatch(/align on arrange is for a row or a column/)
  })

  describe('into a frame', () => {
    const board = {
      ...shapes,
      box: { id: 'box', type: 'frame', x: 1000, y: 0, w: 400, h: 300, props: { label: 'Box' } },
      kid: { id: 'kid', type: 'note', x: 1032, y: 64, w: 150, h: 150, parentId: 'box', props: { content: 'Kid' } },
    }
    const run = (changes) => {
      n = 0
      return compileChanges({ changes }, { shapes: board, newId })
    }
    const inside = (rect, frame) => rect.x >= frame.x && rect.y >= frame.y && rect.x + rect.w <= frame.x + frame.w && rect.y + rect.h <= frame.y + frame.h

    it('makes a frame and its items in one call, the frame sized to hold them', () => {
      const out = run([
        { op: 'create', type: 'frame', label: 'Risks', ref: 'risks' },
        { op: 'create', type: 'note', text: 'Late', into: 'risks' },
        { op: 'create', type: 'note', text: 'Costly', into: 'risks' },
        { op: 'create', type: 'note', text: 'Scope', into: 'risks' },
      ])
      expect(out.error).toBeUndefined()
      const [frame, ...kids] = out.operations.filter((op) => op.actionType === 'create').map((op) => op.params.config)
      expect(kids.every((kid) => kid.parentId === frame.id)).toBe(true)
      for (const kid of kids) expect(inside({ x: kid.x, y: kid.y, w: 240, h: 240 }, frame)).toBe(true)
      expect(out.operations.find((op) => op.id === `fill-${frame.id}`).params.targets).toEqual(kids.map((kid) => kid.id))
      // Clear of what is on the board.
      expect(frame.x).toBeGreaterThan(1400)
    })

    it('puts new items in an existing frame below what is there, and grows it', () => {
      const out = run([{ op: 'create', type: 'note', text: 'More', into: 'box' }, { op: 'create', type: 'note', text: 'Again', into: 'box' }])
      expect(out.error).toBeUndefined()
      const kids = out.operations.filter((op) => op.actionType === 'create').map((op) => op.params.config)
      expect(kids.every((kid) => kid.parentId === 'box' && kid.y >= 64 + 150 + 40 && kid.x >= 1032)).toBe(true)
      const grow = out.operations.find((op) => op.id === 'grow-box')
      expect(grow.params.config.h).toBeGreaterThan(300)
    })

    it('moves existing items into a frame, and an update with into does the same', () => {
      const out = run([{ op: 'move', ids: ['a', 'b'], into: 'box' }, { op: 'update', id: 'c', color: 'red', into: 'box' }])
      expect(out.error).toBeUndefined()
      const updates = out.operations.filter((op) => op.actionType === 'update' && op.params.id !== 'box')
      expect(updates.map((op) => op.params.id)).toEqual(['a', 'b', 'c'])
      for (const op of updates) {
        expect(op.params.config.parentId).toBe('box')
        expect(op.params.config.y).toBeGreaterThanOrEqual(64 + 150 + 40)
      }
      expect(out.operations.find((op) => op.params.operation === 'style').params).toEqual({ operation: 'style', targets: ['c'], params: { color: 'red' } })
      expect(out.counts.move).toBe(2)
    })

    it('reads into from update_shape\'s move form', () => {
      n = 0
      const out = compileChanges({ operation: 'move', targets: ['a'], params: { parentId: 'box' } }, { shapes: board, newId })
      expect(out.error).toBeUndefined()
      expect(out.operations[0].params.config).toMatchObject({ parentId: 'box' })
    })

    it('reads parentId as into, and refuses an item that is not a frame', () => {
      expect(run([{ op: 'create', type: 'note', text: 'x', parentId: 'box' }]).operations[0].params.config.parentId).toBe('box')
      const out = run([{ op: 'create', type: 'note', text: 'x', into: 'a' }, { op: 'move', ids: ['b'], into: 'ghost' }])
      expect(out.error).toMatch(/change 1.*into "a" is a note, not a frame/)
      expect(out.error).toMatch(/change 2.*into "ghost" is not on the board/)
    })
  })

  it('sizes a grid inside a frame by what fits, or grows a new frame to the grid', () => {
    expect(insideFrameGrid({ frame: { x: 0, y: 0, w: 600, h: 400 }, count: 4, size: { w: 240, h: 240 } })).toMatchObject({ x: 32, y: 64, columns: 2, grow: { h: 64 + 240 * 2 + 40 + 32 } })
    expect(insideFrameGrid({ frame: { x: 0, y: 0, w: 800, h: 600 }, count: 3, size: { w: 240, h: 240 }, sized: false })).toMatchObject({ columns: 3, grow: { w: 32 + 240 * 3 + 80 + 32, h: 64 + 240 + 32 } })
  })

  it('is one tool with one list', () => {
    expect(schema.function.name).toBe('change_board')
    expect(schema.function.parameters.required).toEqual(['changes'])
  })
})

// Espen, Nov 15 2026: new work landed on top of existing work. Classic's
// create_shape moved a new item off anything it covered; change_board trusted x/y.
describe('change_board: hand-placed new work does not cover the board', () => {
  const inked = {
    ...shapes,
    ink: { id: 'ink', type: 'draw', x: 1000, y: 0, w: 300, h: 300, props: {} },
    box: { id: 'box', type: 'frame', x: 2000, y: 0, w: 800, h: 800, props: { label: 'Box' } },
  }
  const made = (out) => out.operations.filter((op) => op.actionType === 'create').map((op) => op.params.config)

  it('moves a new note off a note it would cover', () => {
    const out = compile([{ op: 'create', type: 'note', text: 'New', x: 10, y: 10 }])
    const [note] = made(out)
    expect(note.x >= 240 || note.y >= 240).toBe(true)
    expect(out.notes.join(' ')).toMatch(/covered something already on the board/)
  })

  it("does not land on a person's ink", () => {
    const out = compileChanges({ changes: [{ op: 'create', type: 'note', text: 'New', x: 1020, y: 20 }] }, { shapes: inked, newId })
    const [note] = made(out)
    expect(note.x >= 1300 || note.y >= 300).toBe(true)
  })

  it('moves a hand-placed group together, keeping its arrangement', () => {
    const out = compile([
      { op: 'create', type: 'note', text: 'One', x: 0, y: 0 },
      { op: 'create', type: 'note', text: 'Two', x: 300, y: 0 },
    ])
    const [one, two] = made(out)
    expect(two.x - one.x).toBe(300)
    expect(two.y).toBe(one.y)
    expect(one.x >= 240 || one.y >= 240).toBe(true)
  })

  it('leaves a spot that is free, or inside a frame, as given', () => {
    const free = made(compile([{ op: 'create', type: 'note', text: 'New', x: 5000, y: 5000 }]))[0]
    expect(free).toMatchObject({ x: 5000, y: 5000 })
    const inFrame = made(compileChanges({ changes: [{ op: 'create', type: 'note', text: 'New', x: 2100, y: 100 }] }, { shapes: inked, newId }))[0]
    expect(inFrame).toMatchObject({ x: 2100, y: 100 })
  })
})

let seq = 0
const arrangeId = () => `em-${++seq}`

/** A tiny board: creates, moves and layouts from a compiled batch, in order. */
function runBatch(operations) {
  const shapes = {}
  const editor = {
    getShape: (id) => shapes[id],
    getShapePageBounds: (id) => (shapes[id] ? { x: shapes[id].x, y: shapes[id].y, w: shapes[id].w, h: shapes[id].h } : null),
    updateShapes: (updates) => { for (const u of updates) Object.assign(shapes[u.id], { x: u.x, y: u.y }) },
  }
  for (const op of operations) {
    if (op.actionType === 'create') {
      const c = op.params.config
      shapes[c.id] = { id: c.id, type: op.params.type, x: c.x, y: c.y, w: c.w, h: c.h }
    } else if (op.actionType === 'manipulate' && op.params.operation === 'layout') {
      layoutShapes(editor, op.params.targets, op.params.params)
    }
  }
  return shapes
}

// Test run 2026-11-22: six new 260×105 boxes, arrange grid columns 3 gap 200, came out 40px apart.
describe('arrange keeps its gap on new items', () => {
  const box = (ref) => ({ op: 'create', type: 'rectangle', ref, text: ref, w: 260, h: 105 })
  const refs = ['plan', 'recruit', 'methods', 'act', 'analyze', 'conduct']

  it('lays the boxes out 200px apart on both axes, in the arrange order', () => {
    const out = compileChanges({ changes: [...refs.map(box), { op: 'arrange', ids: refs, layout: 'grid', columns: 3, gap: 200 }] }, { shapes: {}, newId: arrangeId })
    expect(out.error).toBeUndefined()
    const layouts = out.operations.filter((op) => op.params?.operation === 'layout')
    expect(layouts).toHaveLength(1)
    expect(layouts[0].params.params).toMatchObject({ layout: 'grid', columns: 3, gap: 200 })
    const id = Object.fromEntries(out.created.map((c) => [c.ref, c.id]))
    const shapes = runBatch(out.operations)
    const at = (ref) => shapes[id[ref]]
    expect(at('recruit').x - at('plan').x).toBe(260 + 200)
    expect(at('methods').x - at('recruit').x).toBe(260 + 200)
    expect(at('act').y - at('plan').y).toBe(105 + 200)
    expect(at('act').x).toBe(at('plan').x)
  })

  it('still places new items it does not arrange', () => {
    const out = compileChanges({ changes: [box('a'), box('b'), box('c'), box('d'), { op: 'arrange', ids: ['a', 'b'], layout: 'row', gap: 120 }] }, { shapes: {}, newId: arrangeId })
    const layouts = out.operations.filter((op) => op.params?.operation === 'layout')
    const ids = Object.fromEntries(out.created.map((c) => [c.ref, c.id]))
    expect(layouts.map((op) => op.params.targets)).toEqual([[ids.a, ids.b], [ids.c, ids.d]])
    const shapes = runBatch(out.operations)
    expect(shapes[ids.b].x - shapes[ids.a].x).toBe(260 + 120)
  })
})

describe('new items joined by arrows get room for them', () => {
  const step = (ref) => ({ op: 'create', type: 'rectangle', ref, text: ref, w: 200, h: 100 })

  it('places them 120px apart when the same call connects them', () => {
    const out = compileChanges({ changes: [step('a'), step('b'), step('c'), { op: 'connect', from: 'a', to: 'b' }, { op: 'connect', from: 'b', to: 'c' }] }, { shapes: {}, newId: arrangeId })
    const layout = out.operations.find((op) => op.id === 'place-new')
    expect(layout.params.params.gap).toBe(120)
    const ids = Object.fromEntries(out.created.map((c) => [c.ref, c.id]))
    const shapes = runBatch(out.operations)
    const [a, b] = [shapes[ids.a], shapes[ids.b]]
    expect(Math.abs(b.x - a.x) + Math.abs(b.y - a.y) - (b.x !== a.x ? a.w : a.h)).toBe(120)
  })

  it('keeps the usual gap for new items with no arrows between them', () => {
    const out = compileChanges({ changes: [step('a'), step('b')] }, { shapes: {}, newId: arrangeId })
    expect(out.operations.find((op) => op.id === 'place-new').params.params.gap).toBe(40)
  })
})

describe('change_board schema clarity', () => {
  it('explains on the delete op that removing 3+ items shows an Apply approval card', () => {
    const deleteLine = schema.function.description.split('\n').find((line) => line.startsWith('- delete:'))
    expect(deleteLine).toMatch(/3 or more/i)
    expect(deleteLine).toMatch(/approval card/i)
  })
})

// A6-628: Em could not copy a photo and place it. A picture's src reaches her as "[image]",
// and create needs a URL, so there was no way to make a second one.
describe('change_board duplicate copies items already on the board', () => {
  const photo = { id: 'img', type: 'image', x: 0, y: 0, w: 400, h: 300, props: { src: '[image]' } }
  const sources = { img: 'data:image/png;base64,iVBORw0KGgo=' }
  const board = { ...shapes, img: photo }
  const dup = (changes, extra = {}) => compile(changes, { shapes: board, imageSources: sources, ...extra })

  it('copies a photo whose source Em only sees as [image], next to the original', () => {
    const out = dup([{ op: 'duplicate', ids: ['img'] }])
    expect(out.error).toBeUndefined()
    const [op] = out.operations
    expect(op.actionType).toBe('create')
    expect(op.params.type).toBe('image')
    // The board copies the item itself: no src travels, so nothing is lost or re-uploaded.
    expect(op.params.config).toMatchObject({ id: 'new-1', copyOf: 'img', w: 400, h: 300 })
    expect(op.params.config.src).toBeUndefined()
    // Beside the original, clear of it.
    expect(op.params.config.x).toBeGreaterThanOrEqual(photo.x + photo.w)
    expect(op.params.config.y).toBe(photo.y)
    expect(out.created).toEqual([{ id: 'new-1', type: 'image', copyOf: 'img' }])
    expect(out.counts.duplicate).toBe(1)
  })

  it('places the copy as create does: beside with side, into a frame, or at x,y', () => {
    const withFrame = { ...board, f: { id: 'f', type: 'frame', x: 2000, y: 0, w: 600, h: 400, props: { label: 'F' } } }
    const below = dup([{ op: 'duplicate', id: 'img', beside: 'img', side: 'below' }])
    expect(below.operations[0].params.config.y).toBeGreaterThanOrEqual(photo.y + photo.h)
    const into = dup([{ op: 'duplicate', id: 'img', into: 'f' }], { shapes: withFrame })
    const config = into.operations[0].params.config
    expect(config.parentId).toBe('f')
    expect(config.x).toBeGreaterThanOrEqual(2000)
    expect(into.created[0].into).toBe('f')
    const at = dup([{ op: 'duplicate', id: 'a', x: 5000, y: 6000 }])
    expect(at.operations[0].params.config).toMatchObject({ copyOf: 'a', x: 5000, y: 6000 })
  })

  it('names a single copy by ref, for later changes in the same call', () => {
    const out = dup([{ op: 'duplicate', id: 'img', ref: 'copy' }, { op: 'connect', from: 'img', to: 'copy' }])
    expect(out.error).toBeUndefined()
    expect(out.operations[1].params.config.endBinding).toEqual({ shapeId: 'new-1' })
  })

  it('copies a frame with what it holds, in place inside the copy, and an arrow between its items', () => {
    const framed = {
      f: { id: 'f', type: 'frame', x: 0, y: 0, w: 600, h: 400, props: { label: 'F' } },
      k1: { id: 'k1', type: 'note', parentId: 'f', x: 40, y: 80, w: 200, h: 200, props: { content: '1' } },
      k2: { id: 'k2', type: 'image', parentId: 'f', x: 300, y: 80, w: 200, h: 150, props: { src: 'https://example.com/p.png' } },
      ar: { id: 'ar', type: 'arrow', parentId: 'f', x: 0, y: 0, w: 1, h: 1, props: { startBinding: { shapeId: 'k1' }, endBinding: { shapeId: 'k2' } } },
    }
    const out = compile([{ op: 'duplicate', id: 'f', x: 1000, y: 500 }], { shapes: framed })
    expect(out.error).toBeUndefined()
    const configs = out.operations.map((op) => op.params.config)
    const byCopy = Object.fromEntries(configs.map((c) => [c.copyOf, c]))
    expect(byCopy.f).toMatchObject({ x: 1000, y: 500 })
    expect(byCopy.k1).toMatchObject({ parentId: byCopy.f.id, x: 1040, y: 580 })
    expect(byCopy.k2).toMatchObject({ parentId: byCopy.f.id, x: 1300, y: 580 })
    expect(byCopy.ar.copyEnds).toEqual({ k1: byCopy.k1.id, k2: byCopy.k2.id })
    // The arrow comes after both ends exist.
    expect(configs.indexOf(byCopy.ar)).toBe(configs.length - 1)
    expect(out.counts.duplicate).toBe(1)
  })

  it('copies a frame and an item inside it once, with the frame', () => {
    const framed = {
      f: { id: 'f', type: 'frame', x: 0, y: 0, w: 600, h: 400, props: {} },
      k1: { id: 'k1', type: 'note', parentId: 'f', x: 40, y: 80, w: 200, h: 200, props: { content: '1' } },
    }
    const out = compile([{ op: 'duplicate', ids: ['f', 'k1'] }], { shapes: framed })
    expect(out.operations.filter((op) => op.params.config?.copyOf === 'k1')).toHaveLength(1)
  })

  it('refuses what it cannot copy, and says what to do instead', () => {
    const odd = {
      ...board,
      ar: { id: 'ar', type: 'arrow', x: 0, y: 0, props: { startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' } } },
      mm: { id: 'mm', type: 'mindnode', x: 0, y: 0, props: {}, meta: { mindmap: { mapId: 'm1' } } },
      blank: { id: 'blank', type: 'image', x: 0, y: 0, w: 10, h: 10, props: { src: '[image]' } },
    }
    const out = compile([
      { op: 'duplicate', ids: ['ar'] },
      { op: 'duplicate', ids: ['mm'] },
      { op: 'duplicate', ids: ['blank'] },
      { op: 'duplicate', ids: ['nope'] },
      { op: 'duplicate' },
    ], { shapes: odd, imageSources: {} })
    expect(out.error).toMatch(/Nothing was changed/)
    const said = out.problems.map((p) => `${p.change}: ${p.problem}`).join('\n')
    expect(said).toMatch(/1: .*arrow.*connect/)
    expect(said).toMatch(/2: .*mind-map node/)
    expect(said).toMatch(/3: .*no source A6 can copy/)
    expect(said).toMatch(/4: "nope" is not on the board/)
    expect(said).toMatch(/5: duplicate needs "id" or "ids"/)
  })

  it('reads copy and clone as duplicate', () => {
    expect(dup([{ op: 'copy', id: 'img' }]).operations[0].params.config.copyOf).toBe('img')
    expect(dup([{ op: 'clone', id: 'a' }]).operations[0].params.config.copyOf).toBe('a')
  })

  it('the handler reads the picture sources the board sent and says what was duplicated', async () => {
    const sent = []
    const ctx = {
      getStoreState: () => ({ shapes: board, imageSources: sources }),
      clientBridge: {
        applyCanvasBatch: async (batch) => {
          sent.push(batch)
          return { success: true, confirmed: true, applied: batch.operations.length, operationResults: batch.operations.map(() => ({ success: true })), createdIds: batch.operations.map((op) => op.params.config.id) }
        },
      },
    }
    const out = await handler({ goal: 'Copy the photo', changes: [{ op: 'duplicate', id: 'img' }] }, ctx)
    expect(out.confirmed).toBe(true)
    expect(out.summary).toMatch(/1 duplicated/)
    expect(sent[0].operations[0].params.config.copyOf).toBe('img')
  })

  it('tells Em about duplicate, and that copying a picture needs no src', () => {
    expect(schema.function.parameters.properties.changes.items.properties.op.enum).toContain('duplicate')
    const line = schema.function.description.split('\n').find((l) => l.startsWith('- duplicate:'))
    expect(line).toMatch(/photo|picture/)
    expect(line).toMatch(/beside/)
    expect(line).toMatch(/into/)
  })
})

describe('change_board svg items', () => {
  const STAR = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><path d="M10 10 L190 90" stroke="#2A2928"/></svg>'
  const shapes = {
    a: { id: 'a', type: 'note', x: 0, y: 0, w: 240, h: 240, props: { content: 'A' } },
    art: { id: 'art', type: 'computed', x: 400, y: 0, w: 200, h: 100, props: { renderer: 'svg', rendererVersion: '1', source: STAR } },
    flow: { id: 'flow', type: 'computed', x: 800, y: 0, w: 480, h: 320, props: { renderer: 'mermaid', source: 'flowchart LR\n  A --> B' } },
  }
  let svgN = 0
  const svgNewId = () => `new-${++svgN}`
  const compile = (changes) => {
    svgN = 0
    return compileChanges({ changes }, { shapes, newId: svgNewId })
  }
  const createOf = (out) => out.operations.find((op) => op.actionType === 'create')
  const renderOf = (out) => out.operations.find((op) => op.params?.operation === 'render')

  it('creates an svg item from its markup and draws it', () => {
    const out = compile([{ op: 'create', type: 'svg', source: STAR }])
    expect(out.error).toBeUndefined()
    const create = createOf(out)
    expect(create.params.type).toBe('computed')
    expect(create.params.config).toMatchObject({ id: 'new-1', renderer: 'svg', rendererVersion: '1', source: STAR, w: 200, h: 100 })
    expect(renderOf(out).params.targets).toEqual(['new-1'])
    expect(out.notes.join(' ')).toMatch(/SVG graphic \(new-1\)/)
  })

  it('takes markup inside a code fence, after an XML prolog, or under svg/content/text', () => {
    for (const change of [
      { source: `\`\`\`svg\n${STAR}\n\`\`\`` },
      { source: `\`\`\`\n${STAR}\n\`\`\`` },
      { source: `<?xml version="1.0"?>\n${STAR}` },
      { svg: STAR },
      { content: STAR },
      { text: STAR },
    ]) {
      const out = compile([{ op: 'create', type: 'svg', ...change }])
      expect(out.error).toBeUndefined()
      expect(createOf(out).params.config.source).toBe(STAR)
    }
  })

  it('creates type "computed" with renderer "svg" the same way', () => {
    const out = compile([{ op: 'create', type: 'computed', renderer: 'svg', source: STAR }])
    expect(createOf(out).params.config).toMatchObject({ renderer: 'svg', rendererVersion: '1', source: STAR })
  })

  it('a computed or mermaid create without renderer "svg" stays a Mermaid diagram', () => {
    const out = compile([{ op: 'create', type: 'computed', source: 'flowchart LR\n  A --> B' }])
    expect(createOf(out).params.config.renderer).toBe('mermaid')
  })

  it('refuses markup that is missing or not one whole <svg> element, with what to send', () => {
    for (const change of [{}, { source: '   ' }, { source: '<g><path d="M0 0"/></g>' }, { source: '<svg viewBox="0 0 10 10"><path d="M0 0"/>' }, { source: 'flowchart LR\n A --> B' }]) {
      const out = compile([{ op: 'create', type: 'svg', ...change }])
      expect(out.error).toBeTruthy()
      expect(out.problems[0].problem).toMatch(/a new svg item needs "source": complete <svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="\.\.\.">\.\.\.<\/svg> markup\./)
    }
  })

  it('refuses markup over the source size limit', () => {
    const big = `<svg viewBox="0 0 10 10">${'<path d="M0 0"/>'.repeat(10_000)}</svg>`
    const out = compile([{ op: 'create', type: 'svg', source: big }])
    expect(out.problems[0].problem).toMatch(/exceeds/)
  })

  it('sizes from w and h when both are given, else width/height, else viewBox, else 320×240', () => {
    const sized = (change) => createOf(compile([{ op: 'create', type: 'svg', ...change }])).params.config
    expect(sized({ source: STAR, w: 500, h: 250 })).toMatchObject({ w: 500, h: 250 })
    expect(sized({ source: '<svg width="80" height="40" viewBox="0 0 24 12"><path d="M0 0"/></svg>' })).toMatchObject({ w: 80, h: 40 })
    // The size the render fits it to: whole pixels, rounded up.
    expect(sized({ source: '<svg viewBox="0 0 640.4 359.6"><path d="M0 0"/></svg>' })).toMatchObject({ w: 641, h: 360 })
    expect(sized({ source: '<svg width="100%"><path d="M0 0"/></svg>' })).toMatchObject({ w: 320, h: 240 })
    // One side given: that side wins, the other comes from the markup.
    expect(sized({ source: STAR, w: 400 })).toMatchObject({ w: 400, h: 100 })
  })

  it('plans the size the render will fit it to: 24 px floor, 2880 cap, width/height kept', () => {
    const sized = (source) => createOf(compile([{ op: 'create', type: 'svg', source }])).params.config
    // A 12-unit icon grows to the 24 px floor on its short side, aspect kept.
    expect(sized('<svg viewBox="0 0 12 6"><path d="M0 0"/></svg>')).toMatchObject({ w: 48, h: 24 })
    // A huge viewBox shrinks into the 2880 box, aspect kept.
    expect(sized('<svg viewBox="0 0 5760 1440"><path d="M0 0"/></svg>')).toMatchObject({ w: 2880, h: 720 })
    // Explicit width/height win over the viewBox.
    expect(sized('<svg width="300" height="150" viewBox="0 0 24 12"><path d="M0 0"/></svg>')).toMatchObject({ w: 300, h: 150 })
  })

  it('keeps an explicit w and h: the render is told not to refit the box', () => {
    const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>'
    const out = compile([{ op: 'create', type: 'svg', source: ICON, w: 400, h: 400 }])
    expect(createOf(out).params.config).toMatchObject({ w: 400, h: 400 })
    expect(renderOf(out).params).toMatchObject({ operation: 'render', targets: ['new-1'], params: { fit: false } })
    // Without both sides, the render fits the box to the output as before.
    const fitted = compile([{ op: 'create', type: 'svg', source: ICON, w: 400 }])
    expect(renderOf(fitted).params.params).toBeUndefined()
  })

  it('draws <svg> markup sent as a diagram, computed item or flowchart as SVG, not Mermaid', () => {
    for (const type of ['diagram', 'computed', 'flowchart']) {
      for (const change of [{ source: STAR }, { source: `<?xml version="1.0"?>\n${STAR}` }, { text: `\`\`\`svg\n${STAR}\n\`\`\`` }]) {
        const out = compile([{ op: 'create', type, ...change }])
        expect(out.error).toBeUndefined()
        expect(createOf(out).params.config).toMatchObject({ renderer: 'svg', source: STAR })
      }
    }
    // Mermaid code under those types stays Mermaid.
    expect(createOf(compile([{ op: 'create', type: 'flowchart', source: 'flowchart LR\n  A --> B' }])).params.config.renderer).toBe('mermaid')
  })

  it('needs lowercase <svg> and </svg>: XML is case-sensitive and <SVG> draws blank', () => {
    for (const source of ['<SVG viewBox="0 0 10 10"><path d="M0 0"/></SVG>', '<Svg viewBox="0 0 10 10"><path d="M0 0"/></Svg>', '<svg viewBox="0 0 10 10"><path d="M0 0"/></SVG>']) {
      const out = compile([{ op: 'create', type: 'svg', source }])
      expect(out.error).toBeTruthy()
      expect(out.problems[0].problem).toMatch(/a new svg item needs "source"/)
    }
  })

  it('an update with source on an svg item saves the new markup and draws it again', () => {
    const next = STAR.replace('#2A2928', '#C2410C')
    const out = compile([{ op: 'update', id: 'art', source: `\`\`\`svg\n${next}\n\`\`\`` }])
    expect(out.error).toBeUndefined()
    expect(out.operations[0]).toMatchObject({ actionType: 'update', params: { id: 'art', config: { source: next } } })
    expect(renderOf(out).params.targets).toEqual(['art'])
  })

  it('an update with source works on Mermaid and SVG items together', () => {
    const out = compile([{ op: 'update', ids: ['art', 'flow'], source: STAR }])
    expect(out.error).toBeUndefined()
    expect(renderOf(out).params.targets).toEqual(['art', 'flow'])
  })

  it('source on an item that is not a diagram or SVG graphic names it', () => {
    const out = compile([{ op: 'update', id: 'a', source: STAR }])
    expect(out.problems[0].problem).toMatch(/source is code for a diagram or SVG graphic; "a" is not a diagram/)
  })

  it('the schema names "svg" next to "mermaid", and source as its new code on update', () => {
    const { description, parameters } = schema.function
    expect(description).toMatch(/"mermaid" \(source: Mermaid code[^]*?\), "svg" \(source: complete <svg viewBox="…">…<\/svg> markup/)
    expect(description).toContain('On a Mermaid diagram or SVG graphic, source is its new code.')
    expect(parameters.properties.changes.items.properties.source.description).toMatch(/svg/)
  })
})
