import { describe, expect, it } from 'vitest'
import {
  buildEditionStampOps,
  captureSpecimenFromShapes,
  describeSpecimen,
  findFreeOrigin,
} from '../src/editions/specimen.js'
import { buildStarterPreviewOps, getStarterEdition, listStarterEditions } from '../src/editions/starters.js'
import { normalizeEdition } from '../src/vault/editions.js'

describe('Editions specimen capture and clone-first stamping', () => {
  it('captures a single blush document with no shadow and no frame losslessly (A6-634 case)', () => {
    const shapes = {
      'doc-1': {
        id: 'doc-1',
        type: 'document',
        x: 340,
        y: 220,
        w: 720,
        h: 900,
        props: {
          title: 'Morning Papers',
          content: '<h2>Papers</h2><p>One line.</p><h2>Signal</h2><p>Two.</p><h2>Question</h2><p>Three.</p>',
          background: '#FBF1EE',
          shadow: false,
        },
      },
    }

    const captured = captureSpecimenFromShapes(shapes, ['doc-1'])
    expect(captured.error).toBeUndefined()
    expect(captured.placement).toEqual({ x: 340, y: 220 })
    expect(captured.specimen.shapes).toHaveLength(1)
    expect(captured.specimen.shapes[0]).toMatchObject({
      slotId: 's1',
      role: 'rewrite',
      type: 'document',
      dx: 0,
      dy: 0,
      w: 720,
      h: 900,
      props: {
        title: 'Morning Papers',
        background: '#FBF1EE',
        shadow: false,
      },
    })
    expect(captured.specimen.shapes[0].example.headings).toEqual(['Papers', 'Signal', 'Question'])
    expect(captured.summary).toBe('one blush document (720×900, no shadow, 3 sections)')
  })

  it('captures multi-shape spreads with date headers, blank stickies, frames, and bound arrows', () => {
    const shapes = {
      'date-1': { id: 'date-1', type: 'text', x: 100, y: 80, w: 300, h: 32, props: { content: 'Wednesday, Nov 25', fontFamily: 'serif', fontSize: 22 } },
      'doc-1': { id: 'doc-1', type: 'document', x: 100, y: 124, w: 540, h: 600, props: { title: 'Brief', content: '<p>Hello</p>', background: '#FBF1EE', shadow: false } },
      'sticky-blank': { id: 'sticky-blank', type: 'note', x: 672, y: 124, w: 200, h: 200, props: { content: '', color: '#FEF9C3', variant: 'sticky', shadow: false } },
      'arr-1': { id: 'arr-1', type: 'arrow', x: 640, y: 200, w: 32, h: 1, props: { startBinding: { shapeId: 'doc-1' }, endBinding: { shapeId: 'sticky-blank' }, color: '#2A2929' } },
    }

    const captured = captureSpecimenFromShapes(shapes, ['date-1', 'doc-1', 'sticky-blank'])
    expect(captured.specimen.shapes).toHaveLength(4)
    const byType = Object.fromEntries(captured.specimen.shapes.map((s) => [s.type, s]))
    expect(byType.text.role).toBe('date')
    expect(byType.document.role).toBe('rewrite')
    expect(byType.note.role).toBe('keep')
    expect(byType.arrow.role).toBe('keep')
    expect(byType.arrow.bindings).toEqual({
      startSlotId: byType.document.slotId,
      endSlotId: byType.note.slotId,
    })
    expect(describeSpecimen(captured.specimen)).toContain('1 blank sticky')
  })

  it('clones every look prop verbatim on fresh runs and updates only dynamic slots in place on same-day reruns', () => {
    const captured = captureSpecimenFromShapes({
      'doc-1': {
        id: 'doc-1',
        type: 'document',
        x: 120,
        y: 120,
        w: 640,
        h: 760,
        props: { title: 'Morning', content: '<p>Old</p>', background: '#FBF1EE', shadow: false },
      },
      'sticky-1': {
        id: 'sticky-1',
        type: 'note',
        x: 790,
        y: 120,
        w: 200,
        h: 200,
        props: { content: '', color: '#FEF9C3', variant: 'sticky', shadow: false },
      },
    }, ['doc-1', 'sticky-1'])

    const edition = normalizeEdition({
      id: 'morning-desk',
      name: 'Morning Desk',
      intent: 'Brief me.',
      placement: captured.placement,
      specimen: captured.specimen,
    })

    const fresh = buildEditionStampOps(edition, {
      slotValues: { s1: { title: 'Morning', content: '<p>Fresh papers</p>' } },
      runDate: '2026-11-25',
    })
    expect(fresh.updatedInPlace).toBe(false)
    expect(fresh.ops).toHaveLength(2)
    expect(fresh.ops[0].params.config).toMatchObject({
      w: 640,
      h: 760,
      background: '#FBF1EE',
      shadow: false,
      content: '<p>Fresh papers</p>',
    })
    expect(fresh.ops[1].params.config).toMatchObject({
      w: 200,
      h: 200,
      color: '#FEF9C3',
      shadow: false,
      content: '',
      lockSize: true,
    })

    // Simulate the stamped shapes now sitting on the board (moved + recolored by user)
    const existingShapes = {
      [fresh.ops[0].params.config.id]: {
        id: fresh.ops[0].params.config.id,
        type: 'document',
        x: 400,
        y: 300,
        w: 700,
        h: 760,
        props: { title: 'Morning', content: '<p>Fresh papers</p>', background: '#EEF4EF', shadow: false },
        meta: fresh.ops[0].params.config.meta,
      },
      [fresh.ops[1].params.config.id]: {
        id: fresh.ops[1].params.config.id,
        type: 'note',
        x: 1120,
        y: 300,
        w: 200,
        h: 200,
        props: { content: 'Call print shop', color: '#FEF9C3', variant: 'sticky', shadow: false },
        meta: fresh.ops[1].params.config.meta,
      },
    }

    const rerun = buildEditionStampOps(edition, {
      slotValues: { s1: { title: 'Morning', content: '<p>Even fresher</p>' } },
      existingShapes,
      runDate: '2026-11-25',
      updateInPlace: true,
    })
    expect(rerun.updatedInPlace).toBe(true)
    // Only the rewrite slot gets an update op; blank keep sticky & user color/size are untouched
    expect(rerun.ops).toHaveLength(1)
    expect(rerun.ops[0].actionType).toBe('update')
    expect(rerun.ops[0].params.config.content).toBe('<p>Even fresher</p>')
    expect(rerun.ops[0].params.config.background).toBeUndefined()
  })

  it('nudges placement to free space when the preferred spot is occupied and resets off-screen daily captures to (120, 120)', () => {
    const occupied = {
      'u1': { id: 'u1', type: 'document', x: 100, y: 100, w: 600, h: 700 },
    }
    const origin = findFreeOrigin(occupied, { x: 120, y: 120 }, { w: 500, h: 600 })
    expect(origin.x >= 700 || origin.y >= 800).toBe(true)

    const farEdition = normalizeEdition({
      id: 'far-daily',
      name: 'Far Daily',
      destination: { kind: 'daily' },
      placement: { x: 2344, y: 449 },
      specimen: {
        bounds: { w: 646, h: 900 },
        shapes: [{ slotId: 's1', role: 'rewrite', type: 'document', dx: 0, dy: 0, w: 646, h: 900, props: { content: '<p>Hi</p>' } }],
      },
    })
    const stamped = buildEditionStampOps(farEdition, { runDate: '2026-11-26' })
    expect(stamped.origin).toEqual({ x: 120, y: 120 })
  })

  it('exposes crafted starter Editions and builds tweakable sample preview ops', () => {
    const starters = listStarterEditions()
    expect(starters.map((s) => s.id)).toEqual(['morning-page', 'studio-morning', 'weekly-review', 'evening-close'])

    const studio = getStarterEdition('studio-morning')
    const built = buildStarterPreviewOps(studio, {
      sampleSlots: { s2: { title: 'HCI Morning', content: '<h2>arXiv</h2><p>Sample paper summary.</p>' } },
    })
    expect(built.ops).toHaveLength(5)
    expect(built.ops[1].params.config.title).toBe('HCI Morning')
    expect(built.ops[1].params.config.background).toBe('#FBF1EE')
    expect(built.ops[1].params.config.shadow).toBe(false)
    // The 3 blank priority stickies stay empty
    expect(built.ops[2].params.config.content).toBe('')
    expect(built.ops[3].params.config.content).toBe('')
    expect(built.ops[4].params.config.content).toBe('')
  })
})
