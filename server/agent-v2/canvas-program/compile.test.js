import { describe, expect, it } from 'vitest'
import { compileCanvasProgram } from './compile.js'

function makeStoreState() {
  return {
    shapes: {
      'shape:purpose': {
        id: 'shape:purpose',
        type: 'image',
        x: 480,
        y: 333,
        w: 600,
        h: 240,
        props: { alt: 'MY PURPOSE instruction card', src: 'purpose.png' },
        meta: { visualSummary: 'MY PURPOSE headline and instructions' },
      },
      'shape:path': {
        id: 'shape:path',
        type: 'image',
        x: 1160,
        y: 333,
        w: 600,
        h: 240,
        props: { alt: 'A PATH instruction card', src: 'path.png' },
        meta: { visualSummary: 'A PATH headline and instructions' },
      },
      'note:black-1': {
        id: 'note:black-1',
        type: 'note',
        x: 520,
        y: 640,
        w: 150,
        h: 150,
        props: { content: 'Existing black note', color: 'black' },
      },
      'note:move-1': {
        id: 'note:move-1',
        type: 'note',
        x: 100,
        y: 100,
        w: 150,
        h: 150,
        props: { content: 'Move one', color: 'blue' },
      },
      'note:move-2': {
        id: 'note:move-2',
        type: 'note',
        x: 274,
        y: 100,
        w: 150,
        h: 150,
        props: { content: 'Move two', color: 'blue' },
      },
      'layout-existing-frame': {
        id: 'layout-existing-frame',
        type: 'frame',
        x: 320,
        y: 240,
        w: 1200,
        h: 760,
        props: { label: 'Existing Layout' },
      },
      'layout-existing-title': {
        id: 'layout-existing-title',
        type: 'text',
        parentId: 'layout-existing-frame',
        x: 360,
        y: 280,
        w: 320,
        h: 80,
        props: { content: 'Old title' },
      },
      'layout-existing-surface-title-card': {
        id: 'layout-existing-surface-title-card',
        type: 'primitive',
        parentId: 'layout-existing-frame',
        x: 340,
        y: 260,
        w: 360,
        h: 120,
        props: { geo: 'rectangle' },
      },
      'layout-overlap-frame': {
        id: 'layout-overlap-frame',
        type: 'frame',
        x: 120,
        y: 120,
        w: 1120,
        h: 680,
        props: { label: 'Overlapping Layout' },
        meta: { source: 'layout:briefing-poster' },
      },
      'layout-overlap-thesis': {
        id: 'layout-overlap-thesis',
        type: 'text',
        parentId: 'layout-overlap-frame',
        x: 160,
        y: 260,
        w: 340,
        h: 360,
        props: { content: 'Old thesis' },
        meta: { source: 'layout:briefing-poster', role: 'body', slotId: 'thesis' },
      },
    },
    camera: { x: 0, y: 0, zoom: 1 },
    pages: {},
    selectedIds: ['note:move-1', 'note:move-2'],
  }
}

describe('compileCanvasProgram', () => {
  it('compiles notes under scene anchors into deterministic create operations', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        anchors: [{ label: 'MY PURPOSE' }, { label: 'A PATH' }],
        steps: [{
          op: 'createNotesUnderAnchors',
          countPerAnchor: 2,
          noteSize: { w: 150, h: 150 },
          layout: { type: 'grid', columns: 2, gap: 20, offsetY: 40 },
          content: {
            'MY PURPOSE': ['Identity', 'Purpose'],
            'A PATH': ['Practice', 'Network'],
          },
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.requested).toBe(4)
    expect(result.operations).toHaveLength(4)
    expect(result.operations[0].params.config.text).toBe('Identity')
    // Preferred below-anchor y is 613, but note:black-1 occupies that lane —
    // occupancy-aware packing must move the grid into clear space instead.
    expect(result.operations[0].params.config.y).not.toBe(613)
    expect(result.plannedAnchors[0].placement.quality).toBe('collision-avoided')
    expect(result.plannedAnchors.map(anchor => anchor.source)).toEqual(['shape:purpose', 'shape:path'])
  })

  it('supports the human-intent createNotesAroundAnchors op name', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        anchors: [{ label: 'MY PURPOSE' }],
        steps: [{
          op: 'createNotesAroundAnchors',
          countPerAnchor: 1,
          content: { 'MY PURPOSE': ['Identity'] },
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.operations).toHaveLength(1)
    expect(result.operations[0].params.config.text).toBe('Identity')
  })

  it('ignores a tighter model budget so requested notes still land', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      budget: { maxCreates: 1 },
      program: {
        version: 1,
        anchors: [{ label: 'MY PURPOSE' }],
        steps: [{
          op: 'createNotesUnderAnchors',
          countPerAnchor: 2,
          content: { 'MY PURPOSE': ['Identity', 'Purpose'] },
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.operations).toHaveLength(2)
    expect(result.warnings.join(' ')).toMatch(/tighter execution budget/)
  })

  it('still rejects runaway programs above the hard create ceiling', () => {
    const items = Array.from({ length: 201 }, (_, i) => `Item ${i + 1}`)
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        anchors: [{ label: 'MY PURPOSE' }],
        steps: [{
          op: 'createNotesAroundAnchors',
          countPerAnchor: items.length,
          content: items,
        }],
      },
    })

    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toContain('over maxCreates')
    expect(result.operations).toHaveLength(0)
  })

  it('uses a flat content array with an ID-only anchor (A6-227)', () => {
    const ideas = [
      'Curiosity as a practice',
      'Failure is data',
      'Design for the room',
      'Stories beat slides',
      'Ask better questions',
      'Make thinking visible',
      'Constraints unlock craft',
      'Leave with one next step',
    ]
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        anchors: [{ id: 'shape:FFs6N2F5MebgN7ZrYI_MB' }],
        steps: [{
          op: 'createNotesUnderAnchors',
          countPerAnchor: 8,
          content: ideas,
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.operations).toHaveLength(8)
    expect(result.operations.map(op => op.params.config.text)).toEqual(ideas)
    expect(result.contentValidation).toMatchObject({
      ok: true,
      mappedAnchors: 1,
      notesRequested: 8,
      notesMapped: 8,
    })
    expect(result.operations.every(op => !/^shape:/i.test(op.params.config.text))).toBe(true)
  })

  it('accepts sole content-map entry when ID-only anchor keys mismatch (A6-227)', () => {
    const ideas = ['Warm-up ritual', 'Live critique', 'Peer teaching', 'Exit ticket']
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        anchors: [{ id: 'shape:FFs6N2F5MebgN7ZrYI_MB' }],
        steps: [{
          op: 'createNotesUnderAnchors',
          countPerAnchor: 4,
          content: { 'Lecture Ideas': ideas },
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.operations.map(op => op.params.config.text)).toEqual(ideas)
    expect(result.plannedAnchors[0].contentSource).toContain('sole-entry')
  })

  it('fails before mutation when ID-anchor content key mismatches with multiple keys (A6-227)', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        anchors: [{ id: 'shape:FFs6N2F5MebgN7ZrYI_MB' }],
        steps: [{
          op: 'createNotesUnderAnchors',
          countPerAnchor: 2,
          content: {
            'MY PURPOSE': ['A', 'B'],
            'A PATH': ['C', 'D'],
          },
        }],
      },
    })

    expect(result.ok).toBe(false)
    expect(result.operations).toHaveLength(0)
    expect(result.errors.join(' ')).toMatch(/Missing content for anchor "shape:FFs6N2F5MebgN7ZrYI_MB"/)
    expect(result.contentValidation.ok).toBe(false)
    expect(result.operations.every(op => !String(op?.params?.config?.text || '').includes('shape:'))).toBe(true)
  })

  it('fails when content is missing instead of inventing shape-id placeholders (A6-227)', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        anchors: [{ id: 'shape:purpose' }],
        steps: [{
          op: 'createNotesUnderAnchors',
          countPerAnchor: 3,
        }],
      },
    })

    expect(result.ok).toBe(false)
    expect(result.operations).toHaveLength(0)
    expect(result.errors.join(' ')).toMatch(/requires content/i)
    expect(result.contentValidation.ok).toBe(false)
  })

  it('maps multi-anchor content keyed by shape ids (A6-227)', () => {
    const purposeIdeas = ['Purpose A', 'Purpose B']
    const pathIdeas = ['Path A', 'Path B']
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        anchors: [
          { id: 'shape:purpose' },
          { id: 'shape:path' },
        ],
        steps: [{
          op: 'createNotesUnderAnchors',
          countPerAnchor: 2,
          content: {
            'shape:purpose': purposeIdeas,
            'shape:path': pathIdeas,
          },
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.operations).toHaveLength(4)
    expect(result.operations.map(op => op.params.config.text)).toEqual([
      ...purposeIdeas,
      ...pathIdeas,
    ])
    expect(result.contentValidation).toMatchObject({
      ok: true,
      mappedAnchors: 2,
      notesRequested: 4,
      notesMapped: 4,
    })
    expect(result.operations.every(op => !/^shape:/i.test(op.params.config.text))).toBe(true)
  })

  it('supports placing notes above anchors', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        anchors: [{ label: 'MY PURPOSE' }],
        steps: [{
          op: 'createNotesUnderAnchors',
          countPerAnchor: 1,
          noteSize: { w: 150, h: 150 },
          layout: { side: 'above', columns: 1, gap: 20, offsetY: 40 },
          content: { 'MY PURPOSE': ['Agency'] },
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.plannedAnchors[0].side).toBe('above')
    const purpose = makeStoreState().shapes['shape:purpose']
    expect(result.operations[0].params.config.y + result.operations[0].params.config.h)
      .toBeLessThanOrEqual(purpose.y)
  })

  it('supports placing note grids to the right of explicit selected anchors', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        anchors: [{ id: 'shape:purpose' }],
        steps: [{
          op: 'createNotesUnderAnchors',
          countPerAnchor: 3,
          noteSize: { w: 150, h: 150 },
          layout: { side: 'right', columns: 2, gap: 24, offsetX: 40 },
          content: { 'shape:purpose': ['Expand', 'Prototype', 'Navigate'] },
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.plannedAnchors[0].side).toBe('right')
    // Preferred right-of-purpose (x=1120) collides with shape:path; packer must
    // keep notes clear of that image while staying on the requested side.
    expect(result.plannedAnchors[0].placement.quality).toBe('collision-avoided')
    const purpose = makeStoreState().shapes['shape:purpose']
    const path = makeStoreState().shapes['shape:path']
    const occupiedImages = [purpose, path]
    for (const op of result.operations) {
      const cfg = op.params.config
      expect(cfg.x + cfg.w / 2).toBeGreaterThan(purpose.x + purpose.w / 2)
      for (const image of occupiedImages) {
        const overlaps = !(
          cfg.x + cfg.w <= image.x
          || image.x + image.w <= cfg.x
          || cfg.y + cfg.h <= image.y
          || image.y + image.h <= cfg.y
        )
        expect(overlaps).toBe(false)
      }
    }
  })

  it('inherits nearby note color when creating notes around an anchor', () => {
    const storeState = makeStoreState()
    storeState.selectedIds = []
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState,
      program: {
        version: 1,
        anchors: [{ label: 'MY PURPOSE' }],
        steps: [{
          op: 'createNotesAroundAnchors',
          countPerAnchor: 1,
          content: { 'MY PURPOSE': ['Matched style'] },
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.operations[0].params.config.color).toBe('black')
    expect(result.plannedAnchors[0].style).toEqual({ color: 'black', source: 'nearby' })
  })

  it('compiles applyTemplate into a frame plus role-typed slot creates', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        steps: [{
          op: 'applyTemplate',
          templateId: 'magazine-3col',
          title: 'ATLAS',
          origin: { x: 200, y: 200 },
          content: {
            title: 'ATLAS',
            body: '<p>Body</p>',
            headline: 'ADVISOR MOMENTS',
            hero: { src: 'https://example.com/x.jpg' },
          },
        }],
      },
    })

    expect(result.ok).toBe(true)
    const frameOps = result.operations.filter(op => op.params.type === 'frame')
    expect(frameOps).toHaveLength(1)
    expect(frameOps[0].params.config).toMatchObject({ x: 200, y: 200, w: 1200, label: 'ATLAS' })
    // frame + content-backed surfaces + title/body/headline/hero + badges
    expect(result.operations).toHaveLength(12)
    expect(result.operations.some(op => op.params.type === 'image')).toBe(true)
    expect(result.operations.filter(op => op.params.type === 'primitive').length).toBeGreaterThanOrEqual(7)
    expect(result.plannedAnchors[0].source).toBe('template:magazine-3col')
  })

  it('compiles an editorial template series into distinct, evenly spaced page frames', () => {
    const page = (number) => ({
      title: `${number} — Draft page`,
      content: {
        title: `Page ${number}`,
        deck: 'A draft to develop together.',
        leftColumn: '<p>First column.</p>',
        rightColumn: '<p>Second column.</p>',
        footer: `${number} / 3`,
      },
    })
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        steps: [{
          op: 'applyTemplateSeries',
          templateId: 'editorial-2col',
          columns: 3,
          gap: 80,
          origin: { x: 200, y: 300 },
          idPrefix: 'draft',
          pages: [page(1), page(2), page(3)],
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.plannedAnchors).toHaveLength(3)
    expect(result.plannedAnchors.every(anchor => anchor.source === 'template-series:editorial-2col')).toBe(true)
    const frames = result.operations.filter(op => op.params.type === 'frame')
    expect(frames).toHaveLength(3)
    expect(frames.map(op => op.params.config.id)).toEqual([
      'draft-page-1-frame',
      'draft-page-2-frame',
      'draft-page-3-frame',
    ])
    expect(frames.map(op => op.params.config.x)).toEqual([200, 1040, 1880])
    expect(frames.every(op => op.params.config.y === 300)).toBe(true)
    const bodySlots = result.operations.filter(op => (
      op.params.config?.meta?.slotId === 'left-column'
      || op.params.config?.meta?.slotId === 'right-column'
    ))
    expect(bodySlots).toHaveLength(6)
  })

  it('rejects an empty template series', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        steps: [{ op: 'applyTemplateSeries', templateId: 'editorial-2col', pages: [] }],
      },
    })

    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toContain('requires at least one page')
  })

  it('replaces an existing layout frame group instead of duplicating it', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        steps: [{
          op: 'applyTemplate',
          templateId: 'briefing-poster',
          replaceFrameId: 'layout-existing-frame',
          content: {
            title: 'Revised Atlas Plan',
            thesis: '<p>Start with a focused beta and measure advisor trust before expanding.</p>',
            insight1: 'Begin with pre-meeting briefs where value is easiest to inspect.',
            insight2: 'Review accepted recommendations and advisor edits every week.',
          },
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.operations[0]).toMatchObject({
      actionType: 'manipulate',
      params: {
        operation: 'delete',
        targets: [
          'layout-existing-title',
          'layout-existing-surface-title-card',
        ],
      },
    })
    const replacementFrame = result.operations.find(op => op.actionType === 'update' && op.params.type === 'frame')
    expect(replacementFrame.params.config).toMatchObject({
      id: 'layout-existing-frame',
      x: 320,
      y: 240,
      label: 'Revised Atlas Plan',
    })
    expect(result.operations.some(op => op.params.config?.id === 'layout-existing-thesis')).toBe(true)
    expect(result.plannedAnchors[0].replaceFrameId).toBe('layout-existing-frame')
    expect(result.plannedAnchors[0].replacedIds).toEqual([
      'layout-existing-frame',
      'layout-existing-title',
      'layout-existing-surface-title-card',
    ])
  })

  it('recovers a missing layout frame shell from its surviving children', () => {
    const storeState = makeStoreState()
    delete storeState.shapes['layout-existing-frame']
    // Briefing-poster children begin at the frame's 44px inset.
    storeState.shapes['layout-existing-title'].x = 386
    storeState.shapes['layout-existing-title'].y = 302
    storeState.shapes['layout-existing-surface-title-card'].x = 364
    storeState.shapes['layout-existing-surface-title-card'].y = 284

    const result = compileCanvasProgram({
      mode: 'commit',
      storeState,
      program: {
        version: 1,
        steps: [{
          op: 'applyTemplate',
          templateId: 'briefing-poster',
          replaceFrameId: 'layout-existing-frame',
          content: {
            title: 'Recovered Atlas Plan',
            thesis: '<p>Recover the durable layout group without placing a duplicate.</p>',
            insight1: 'The surviving children retain the stable parent reference.',
            insight2: 'The replacement should land at the original artifact origin.',
          },
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.warnings.join(' ')).toContain('Recovered missing layout frame')
    expect(result.operations[0]).toMatchObject({
      actionType: 'manipulate',
      params: {
        operation: 'delete',
        targets: expect.arrayContaining([
          'layout-existing-title',
          'layout-existing-surface-title-card',
        ]),
      },
    })
    expect(result.operations.find(op => op.params.type === 'frame').params.config).toMatchObject({
      id: 'layout-existing-frame',
      x: 320,
      y: 240,
      label: 'Recovered Atlas Plan',
    })
    expect(result.plannedAnchors[0]).toMatchObject({
      replaceFrameId: 'layout-existing-frame',
      placement: { quality: 'preferred' },
    })
  })

  it('auto-replaces an overlapping layout frame when rerunning a template at the same origin', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        steps: [{
          op: 'applyTemplate',
          templateId: 'briefing-poster',
          content: {
            title: 'Revised Atlas Plan',
            thesis: '<p>Start with a focused beta and measure advisor trust before expanding.</p>',
            insight1: 'Begin with pre-meeting briefs where value is easiest to inspect.',
            insight2: 'Review accepted recommendations and advisor edits every week.',
          },
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.warnings.join(' ')).toContain('Auto-replacing overlapping layout frame')
    expect(result.operations[0]).toMatchObject({
      actionType: 'manipulate',
      params: {
        operation: 'delete',
        targets: ['layout-overlap-thesis'],
      },
    })
    expect(result.operations.find(op => op.actionType === 'update' && op.params.type === 'frame').params.config.id).toBe('layout-overlap-frame')
  })

  it('allows duplicate layout frames when explicitly requested for comparison', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        steps: [{
          op: 'applyTemplate',
          templateId: 'briefing-poster',
          allowDuplicate: true,
          content: {
            title: 'Comparison Atlas Plan',
            thesis: '<p>Start with a focused beta and measure advisor trust before expanding.</p>',
            insight1: 'Begin with pre-meeting briefs where value is easiest to inspect.',
            insight2: 'Review accepted recommendations and advisor edits every week.',
          },
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.operations[0].actionType).toBe('create')
    expect(result.operations.find(op => op.params.config?.id === 'layout-overlap-frame')).toBeUndefined()
    expect(result.warnings.join(' ')).not.toContain('Auto-replacing')
  })

  it('supports deleting a layout frame group through canvas programs', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        steps: [{
          op: 'delete',
          frameId: 'layout-overlap-frame',
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.operations).toEqual([{
      id: 'op-delete-layout-overlap-frame',
      actionType: 'manipulate',
      params: {
        operation: 'delete',
        targets: ['layout-overlap-frame', 'layout-overlap-thesis'],
        params: { reason: 'canvas-program-delete' },
      },
    }])
  })

  it('accepts the apply_template op alias', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        steps: [{ op: 'apply_template', template: 'magazine-3col', content: { title: 'T', body: '<p>b</p>', headline: 'H' } }],
      },
    })
    expect(result.ok).toBe(true)
    expect(result.operations.some(op => op.params.type === 'frame')).toBe(true)
  })

  it('places a new magazine template in open space when the default origin is occupied', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: {
        shapes: {
          'mind:root': {
            id: 'mind:root',
            type: 'mindnode',
            x: 80,
            y: 80,
            w: 168,
            h: 44,
            props: { content: 'Thinking Partner' },
          },
          'mind:tools': {
            id: 'mind:tools',
            type: 'mindnode',
            x: 320,
            y: 200,
            w: 140,
            h: 44,
            props: { content: 'Tools' },
          },
          'note:loop': {
            id: 'note:loop',
            type: 'note',
            x: 40,
            y: 40,
            w: 180,
            h: 160,
            props: { content: 'LOOP', variant: 'sticky' },
          },
        },
      },
      program: {
        version: 1,
        steps: [{
          op: 'applyTemplate',
          templateId: 'magazine-3col',
          title: 'How to Do Evals',
          content: {
            title: 'How to Do Evals',
            body: '<p>Body</p>',
            headline: 'EVALS FOR A6',
          },
        }],
      },
    })

    expect(result.ok).toBe(true)
    const frame = result.operations.find(op => op.params.type === 'frame')
    expect(frame).toBeTruthy()
    // Default origin (120,120) overlaps the mind-map/notes cluster — must move.
    expect(frame.params.config.x === 120 && frame.params.config.y === 120).toBe(false)
    expect(result.plannedAnchors[0].placement.quality).toBe('collision-avoided')
    expect(result.warnings.some(w => /open space/i.test(w))).toBe(true)
  })

  it('treats nested mind nodes as occupied for applyTemplate packing', () => {
    // Only a nested child covers the default origin — top-level-only occupancy
    // would incorrectly leave the template at (120,120) on top of it.
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: {
        shapes: {
          'mind:root': {
            id: 'mind:root',
            type: 'mindnode',
            x: 900,
            y: 900,
            w: 120,
            h: 40,
            props: { content: 'Root' },
          },
          'mind:child': {
            id: 'mind:child',
            type: 'mindnode',
            parentId: 'mind:root',
            x: 100,
            y: 100,
            w: 220,
            h: 180,
            props: { content: 'Nested over default origin' },
          },
        },
      },
      program: {
        version: 1,
        steps: [{
          op: 'applyTemplate',
          templateId: 'magazine-3col',
          title: 'Nested occupancy',
          content: {
            title: 'Nested occupancy',
            body: '<p>Body</p>',
            headline: 'NESTED',
          },
        }],
      },
    })

    expect(result.ok).toBe(true)
    const frame = result.operations.find(op => op.params.type === 'frame')
    expect(frame).toBeTruthy()
    expect(frame.params.config.x === 120 && frame.params.config.y === 120).toBe(false)
    expect(result.plannedAnchors[0].placement.quality).toBe('collision-avoided')
  })

  it('honors an explicit applyTemplate origin even when the region is occupied', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: {
        shapes: {
          'note:blocking': {
            id: 'note:blocking',
            type: 'note',
            x: 200,
            y: 200,
            w: 150,
            h: 150,
            props: { content: 'Blocking' },
          },
        },
      },
      program: {
        version: 1,
        steps: [{
          op: 'applyTemplate',
          templateId: 'magazine-3col',
          origin: { x: 200, y: 200 },
          content: { title: 'T', body: '<p>b</p>', headline: 'H' },
        }],
      },
    })

    expect(result.ok).toBe(true)
    const frame = result.operations.find(op => op.params.type === 'frame')
    expect(frame.params.config).toMatchObject({ x: 200, y: 200 })
    expect(result.plannedAnchors[0].placement.quality).toBe('preferred')
  })

  it('returns layout recommendations for underfilled briefing slots', () => {
    const result = compileCanvasProgram({
      mode: 'preview',
      storeState: makeStoreState(),
      program: {
        version: 1,
        steps: [{
          op: 'applyTemplate',
          templateId: 'briefing-poster',
          content: {
            title: 'Beta',
            thesis: '<p>Start small.</p>',
            insight1: 'Trust.',
            insight2: 'Measure.',
          },
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.recommendations.some(item => item.slotId === 'thesis' && item.recommendations.includes('expand-copy'))).toBe(true)
    expect(result.plannedAnchors[0].variantId).toBe('two-insight')
  })

  it('errors clearly on an unknown template', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        steps: [{ op: 'applyTemplate', templateId: 'does-not-exist', content: {} }],
      },
    })
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toContain('Unknown layout template')
    expect(result.errors.join(' ')).toContain('magazine-3col')
  })

  it('compiles placeSelection into one centered group move under an anchor', () => {
    const result = compileCanvasProgram({
      mode: 'commit',
      storeState: makeStoreState(),
      program: {
        version: 1,
        anchors: [{ label: 'MY PURPOSE' }],
        steps: [{
          op: 'placeSelection',
          layout: { side: 'below', offsetY: 40 },
        }],
      },
    })

    expect(result.ok).toBe(true)
    expect(result.requested).toBe(1)
    expect(result.operations).toHaveLength(1)
    expect(result.operations[0]).toMatchObject({
      actionType: 'manipulate',
      params: {
        operation: 'move',
        targets: ['note:move-1', 'note:move-2'],
        params: { dx: 518, dy: 513 },
      },
    })
    expect(result.plannedAnchors[0].plannedBounds).toMatchObject({ x: 618, y: 613, w: 324, h: 150 })
  })

  it('packs eight notes on a dense mixed-media board into open right-side space', () => {
    const storeState = makeDenseMixedMediaBoard()
    const occupied = Object.values(storeState.shapes).map(shape => ({
      id: shape.id,
      x: shape.x,
      y: shape.y,
      w: shape.w,
      h: shape.h,
    }))
    const result = compileCanvasProgram({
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

    expect(result.ok).toBe(true)
    expect(result.operations).toHaveLength(8)
    expect(['collision-avoided', 'preferred']).toContain(result.plannedAnchors[0].placement.quality)

    const notes = result.operations.map(op => op.params.config)
    // Preferred right-of-hero packing collides with the slide stack; the packer
    // must land in the clear right workspace (past the x≈920 image edge).
    expect(Math.min(...notes.map(note => note.x))).toBeGreaterThanOrEqual(960)
    // Fit-and-finish: side packs should top-align with the lecture cluster, not
    // float above/below and create visual tension with the existing composition.
    const heroTop = storeState.shapes['img:lecture-hero'].y
    expect(Math.min(...notes.map(note => note.y))).toBe(heroTop)
    expect(result.plannedAnchors[0].placement.aligned?.top).toBe(true)
    for (const note of notes) {
      for (const other of occupied) {
        const overlaps = !(
          note.x + note.w + 24 <= other.x
          || other.x + other.w + 24 <= note.x
          || note.y + note.h + 24 <= other.y
          || other.y + other.h + 24 <= note.y
        )
        expect(overlaps).toBe(false)
      }
    }
  })
})

describe('compileCanvasProgram — stageArtifacts', () => {
  function stage(step, storeState = makeStoreState()) {
    return compileCanvasProgram({
      program: { version: 1, steps: [{ op: 'stageArtifacts', ...step }] },
      storeState,
    })
  }

  function configs(result) {
    return result.operations.filter(op => op.actionType === 'create').map(op => op.params.config)
  }

  it('stages a mixed drop into one tray frame with every artifact parented', () => {
    const result = stage({
      title: 'Session pickups',
      items: [
        { kind: 'document', title: 'Paper A', content: '<p>a</p>' },
        { kind: 'document', title: 'Paper B', content: '<p>b</p>' },
        { kind: 'note', text: 'TL;DR one' },
        { kind: 'note', text: 'TL;DR two' },
        { kind: 'note', text: 'TL;DR three' },
      ],
    })

    expect(result.ok).toBe(true)
    const created = configs(result)
    const frame = created.find(config => config.label === 'Session pickups')
    expect(frame).toBeTruthy()
    expect(frame.meta.source).toBe('layout:staging-tray')

    const items = created.filter(config => config.meta?.role === 'tray-item')
    expect(items).toHaveLength(5)
    expect(items.every(config => config.parentId === frame.id)).toBe(true)
    for (const item of items) {
      expect(item.x).toBeGreaterThanOrEqual(frame.x)
      expect(item.y).toBeGreaterThanOrEqual(frame.y)
      expect(item.x + item.w).toBeLessThanOrEqual(frame.x + frame.w)
      expect(item.y + item.h).toBeLessThanOrEqual(frame.y + frame.h)
    }

    const anchor = result.plannedAnchors[0]
    expect(anchor.tray.sections.map(section => section.label)).toEqual(['Documents', 'Notes'])
    expect(anchor.requested).toBe(5)
  })

  it('draws a divider rule and a count label per section', () => {
    const result = stage({
      items: [
        { kind: 'document', title: 'Paper A', content: '<p>a</p>' },
        { kind: 'note', text: 'one' },
        { kind: 'note', text: 'two' },
      ],
    })
    const created = configs(result)
    const labels = created.filter(config => config.meta?.role === 'tray-section-label').map(config => config.content)
    expect(labels).toEqual(['Documents · 1', 'Notes · 2'])
    // Header rule + one rule per section + footer rule.
    expect(created.filter(config => config.meta?.role === 'tray-rule')).toHaveLength(4)
  })

  it('packs a new tray into open space instead of covering the board', () => {
    const storeState = makeStoreState()
    const result = stage({
      items: Array.from({ length: 6 }, (_, i) => ({ kind: 'note', text: `n${i}` })),
    }, storeState)

    const frame = configs(result).find(config => config.meta?.role === 'frame')
    const occupied = Object.values(storeState.shapes).filter(shape => shape.type !== 'frame')
    for (const other of occupied) {
      const clear = frame.x + frame.w <= other.x
        || other.x + other.w <= frame.x
        || frame.y + frame.h <= other.y
        || other.y + other.h <= frame.y
      expect(clear).toBe(true)
    }
  })

  it('adopts existing shapes as update ops rather than duplicating them', () => {
    const result = stage({
      title: 'Tidy up',
      adopt: ['note:move-1', 'note:move-2'],
      items: [{ kind: 'note', text: 'new one' }],
    })

    const updates = result.operations.filter(op => op.actionType === 'update')
    expect(updates.map(op => op.params.id).sort()).toEqual(['note:move-1', 'note:move-2'])
    const frame = configs(result).find(config => config.meta?.role === 'frame')
    expect(updates.every(op => op.params.config.parentId === frame.id)).toBe(true)
    expect(result.plannedAnchors[0].tray.adoptedIds).toHaveLength(2)
  })

  it('warns instead of failing when an adopted id is not on the board', () => {
    const result = stage({ adopt: ['note:missing'], items: [{ kind: 'note', text: 'kept' }] })
    expect(result.ok).toBe(true)
    expect(result.warnings.some(warning => warning.includes('note:missing'))).toBe(true)
  })

  it('rejects an empty tray', () => {
    const result = stage({ items: [] })
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/at least one item/i)
  })

  it('splits a dumped checklist string into one tray note per row at 18pt', () => {
    const todos = Array.from({ length: 19 }, (_, i) => `Todo ${i + 1}`)
    const result = compileCanvasProgram({
      budget: { maxCreates: 8 },
      storeState: makeStoreState(),
      program: {
        version: 1,
        steps: [{
          op: 'stageArtifacts',
          title: 'AUG PTO — task cards',
          fontSize: '18pt',
          items: todos.map((text) => `- ${text}`).join('\n'),
        }],
      },
    })

    expect(result.ok).toBe(true)
    const notes = result.operations.filter(op => op.params?.type === 'note')
    expect(notes).toHaveLength(19)
    expect(notes.map(op => op.params.config.text)).toEqual(todos)
    expect(notes.every(op => op.params.config.fontSize === 18)).toBe(true)
    expect(result.warnings.join(' ')).toMatch(/tighter execution budget/)
  })

  it('splits a selected checklist card via fromShapeId', () => {
    const todos = ['Read book', 'Go to doctor', 'Clean garage abit']
    const html = `<h2>Aug PTO</h2><ul data-type="taskList">${
      todos.map((text) => `<li data-type="taskItem"><div><p>${text}</p></div></li>`).join('')
    }</ul>`
    const storeState = makeStoreState()
    storeState.shapes['note:aug-pto'] = {
      id: 'note:aug-pto',
      type: 'note',
      x: 40,
      y: 40,
      w: 264,
      h: 600,
      props: { variant: 'card', htmlContent: html, content: 'Aug PTO' },
    }
    storeState.selectedIds = ['note:aug-pto']

    const result = compileCanvasProgram({
      storeState,
      program: {
        version: 1,
        steps: [{
          op: 'stageArtifacts',
          title: 'AUG PTO — task cards',
          fromShapeId: 'note:aug-pto',
          fontSize: 18,
        }],
      },
    })

    expect(result.ok).toBe(true)
    const notes = result.operations.filter(op => op.params?.type === 'note')
    expect(notes.map(op => op.params.config.text)).toEqual(todos)
    expect(notes.every(op => op.params.config.fontSize === 18)).toBe(true)
  })

  it('replaces an existing tray in place', () => {
    const storeState = makeStoreState()
    storeState.shapes['tray-old-frame'] = {
      id: 'tray-old-frame', type: 'frame', x: 2400, y: 200, w: 800, h: 600, props: { label: 'Old tray' },
      meta: { source: 'layout:staging-tray', role: 'frame' },
    }
    storeState.shapes['tray-old-s1-item-1'] = {
      id: 'tray-old-s1-item-1', type: 'note', parentId: 'tray-old-frame', x: 2440, y: 320, w: 200, h: 200, props: {},
      meta: { source: 'layout:staging-tray', role: 'tray-item' },
    }

    const result = stage({
      replaceFrameId: 'tray-old-frame',
      items: [{ kind: 'note', text: 'fresh' }],
    }, storeState)

    const deletes = result.operations.filter(op => op.actionType === 'manipulate')
    expect(deletes[0].params.targets).toContain('tray-old-frame')
    const frame = configs(result).find(config => config.meta?.role === 'frame')
    expect(frame.x).toBe(2400)
    expect(frame.y).toBe(200)
  })
})

/**
 * Dense left/center mixed-media cluster with open workspace on the right
 * (~x≥1000). Mirrors the A6-226 UXR board where eight notes initially covered
 * images even though clean space existed to the right.
 */
describe('compileCanvasProgram — composeRecipe (A6-587 layout recipes)', () => {
  const program = step => ({ version: 1, steps: [{ op: 'composeRecipe', ...step }] })
  const emptyBoard = { shapes: {}, camera: { x: 0, y: 0, zoom: 1 }, pages: {}, selectedIds: [] }
  // The board after a build: each create op as the shape it makes.
  const boardFrom = (ops, base = {}) => {
    const shapes = { ...base }
    for (const op of ops) {
      if (op.actionType === 'manipulate' && op.params.operation === 'delete') for (const id of op.params.targets) delete shapes[id]
      if (op.actionType !== 'create') continue
      const { meta, ...config } = op.params.config
      shapes[config.id] = { id: config.id, type: op.params.type, x: config.x, y: config.y, w: config.w, h: config.h, parentId: config.parentId, props: config, meta }
    }
    return { ...emptyBoard, shapes }
  }
  const screens = to => ({
    screens: [
      { name: 'Log in', parts: [{ field: 'Email' }, { button: 'Log in' }, { link: 'Forgot password?', ...(to ? { to } : {}) }] },
      { name: 'Forgot password', parts: [{ field: 'Email' }, { button: 'Send reset link' }] },
    ],
  })

  it('is a supported op with aliases, and lists its recipes', () => {
    const r = compileCanvasProgram({ program: program({ recipe: 'timeline', inputs: { steps: [{ label: 'A', items: ['x'] }] } }), storeState: emptyBoard })
    expect(r.ok).toBe(true)
    expect(r.capabilities.supportedOps).toContain('composeRecipe')
    expect(r.capabilities.layoutRecipes).toEqual(['timeline', 'matrix', 'screens', 'journey'])
    const alias = compileCanvasProgram({ program: { version: 1, steps: [{ op: 'recipe', recipe: 'matrix', items: [] }] }, storeState: emptyBoard })
    expect(alias.ok).toBe(true)
  })

  it('takes inputs on the step itself too, and stores { id, inputs, style } on the root', () => {
    const r = compileCanvasProgram({ program: program({ recipe: 'timeline', title: 'Trip', steps: [{ label: 'Day 1', items: ['Fly in'] }], style: { font: 'sans' } }), storeState: emptyBoard })
    const root = r.operations.find(op => op.actionType === 'create' && !op.params.config.parentId)
    expect(root.params.config.meta.recipe).toEqual({ id: 'timeline', inputs: { title: 'Trip', steps: [{ label: 'Day 1', items: ['Fly in'] }] }, style: { font: 'sans' } })
    expect(root.params.config.layout).toMatchObject({ hug: true })
    expect(r.plannedAnchors[0]).toMatchObject({ recipe: 'timeline', liveLayout: true, names: expect.objectContaining({ 'Day 1': expect.any(String) }) })
  })

  it('refuses an unknown recipe or empty inputs with a reason, and notes unknown style keys', () => {
    const unknown = compileCanvasProgram({ program: program({ recipe: 'moodboard' }), storeState: emptyBoard })
    expect(unknown.errors.join(' ')).toMatch(/no layout recipe "moodboard"\. Recipes: timeline, matrix, screens, journey/)
    const empty = compileCanvasProgram({ program: program({ recipe: 'screens', inputs: {} }), storeState: emptyBoard })
    expect(empty.errors.join(' ')).toMatch(/screens needs screens/)
    const noted = compileCanvasProgram({ program: program({ recipe: 'matrix', items: [], style: { glow: 1 } }), storeState: emptyBoard })
    expect(noted.ok).toBe(true)
    expect(noted.warnings.join(' ')).toMatch(/composeRecipe matrix: style\.glow is not a style A6 knows/)
  })

  it('draws `to` as an arrow bound to the link and the named screen', () => {
    const r = compileCanvasProgram({ program: program({ recipe: 'screens', inputs: screens('Forgot password') }), storeState: emptyBoard })
    const arrows = r.operations.filter(op => op.params?.type === 'arrow')
    expect(arrows).toHaveLength(1)
    const ids = new Map(r.operations.filter(op => op.actionType === 'create').map(op => [op.params.config.meta?.name, op.params.config.id]))
    expect(arrows[0].params.config).toMatchObject({ startBinding: { shapeId: ids.get('Forgot password?') }, endBinding: { shapeId: ids.get('Forgot password') }, strokeWidth: 2 })
  })

  it('replace re-runs with merged inputs, keeps ids by part key, and keeps or drops its arrows', () => {
    const first = compileCanvasProgram({ program: program({ recipe: 'screens', inputs: screens('Forgot password') }), storeState: emptyBoard })
    const board = boardFrom(first.operations)
    const root = Object.values(board.shapes).find(s => s.type === 'frame' && !s.parentId)
    const named = name => Object.values(board.shapes).find(s => s.meta?.name === name)?.id

    // Same arrow wanted: no second arrow; the kept parts keep their ids.
    const again = compileCanvasProgram({ program: program({ replace: root.id, inputs: { title: 'Login flow' } }), storeState: board })
    expect(again.ok).toBe(true)
    expect(again.operations.filter(op => op.params?.type === 'arrow')).toEqual([])
    const kept = again.operations.filter(op => op.actionType === 'create').map(op => op.params.config.id)
    for (const name of ['Log in', 'Forgot password', 'Log in button', 'Forgot password?']) expect(kept).toContain(named(name))
    const newRoot = again.operations.find(op => op.actionType === 'create' && !op.params.config.parentId)
    expect(newRoot.params.config.id).toBe(root.id)
    expect(newRoot.params.config.meta.recipe.inputs).toMatchObject({ title: 'Login flow', screens: screens('Forgot password').screens })

    // The link no longer points anywhere: its arrow goes.
    const arrowId = Object.values(board.shapes).find(s => s.type === 'arrow').id
    const unlinked = compileCanvasProgram({ program: program({ replace: root.id, inputs: screens() }), storeState: board })
    const removed = unlinked.operations.filter(op => op.actionType === 'manipulate').flatMap(op => op.params.targets)
    expect(removed).toContain(arrowId)
  })

  it('journey: inserting a stage keeps every part\'s id, renumbers, and redraws only the arrows that changed', () => {
    const stage = (label, focus) => ({ label, cells: { Does: `${label} does`, Feels: `${label} feels`, 'Pain point': `${label} hurts` }, ...(focus ? { focus: true, tag: 'Biggest drop-off' } : {}) })
    const five = ['Discover', 'Sign up', 'First box', 'Cook', 'Reorder'].map(l => stage(l))
    const first = compileCanvasProgram({ program: program({ recipe: 'journey', inputs: { title: 'Meal kit', lanes: ['Does', 'Feels', 'Pain point'], stages: five } }), storeState: emptyBoard })
    expect(first.ok).toBe(true)
    const arrowsOf = ops => ops.filter(op => op.params?.type === 'arrow')
    expect(arrowsOf(first.operations).map(a => a.params.config).every(a => a.startBinding?.shapeId && a.endBinding?.shapeId && a.routing === 'direct')).toBe(true)
    expect(arrowsOf(first.operations)).toHaveLength(4)
    const board = boardFrom(first.operations)
    const root = Object.values(board.shapes).find(s => s.type === 'frame' && !s.parentId)
    const idOf = key => Object.values(board.shapes).find(s => s.meta?.key === key)?.id
    const before = Object.fromEntries(['stage:reorder', 'stage:reorder:head', 'stage:reorder:head:text', 'cell:reorder:feels', 'cell:cook:pain-point', 'lane:does', 'stage:first-box'].map(k => [k, idOf(k)]))
    const cookToReorder = Object.values(board.shapes).find(s => s.type === 'arrow' && s.meta.key === 'link:stage:cook:head->stage:reorder:head').id

    const six = [...five.slice(0, 2), stage('First box', true), five[3], stage('Share'), five[4]]
    const again = compileCanvasProgram({ program: program({ replace: 'Meal kit', inputs: { stages: six } }), storeState: board })
    expect(again.ok).toBe(true)
    const creates = again.operations.filter(op => op.actionType === 'create').map(op => op.params.config)
    const byKey = key => creates.find(c => c.meta?.key === key)
    expect(creates.find(c => !c.parentId).id).toBe(root.id)
    for (const [key, id] of Object.entries(before)) expect(byKey(key)?.id, key).toBe(id)
    // Renumbered: Reorder is stage 6 now, under the same id.
    expect(byKey('stage:reorder:head:text').content).toBe('6 Reorder')
    expect(byKey('stage:share:head:text').content).toBe('5 Share')
    expect(byKey('stage:reorder').meta.name).toBe('Stage 6 · Reorder')
    // Cook → Reorder goes; Cook → Share and Share → Reorder come; the rest stay.
    // (The page itself is cleared and redrawn under the kept ids in the same batch.)
    const removed = again.operations.filter(op => op.actionType === 'manipulate' && op.id.startsWith('op-recipe-arrows-')).flatMap(op => op.params.targets)
    expect(removed).toEqual([cookToReorder])
    expect(arrowsOf(again.operations).map(a => a.params.config.meta.key).sort()).toEqual(['link:stage:cook:head->stage:share:head', 'link:stage:share:head->stage:reorder:head'])
    // The stored inputs keep the title and lanes; the focus landed with its tag.
    expect(creates.find(c => !c.parentId).meta.recipe.inputs).toMatchObject({ title: 'Meal kit', lanes: ['Does', 'Feels', 'Pain point'] })
    expect(byKey('stage:first-box').stroke).toBeTruthy()
    expect(creates.some(c => c.content === 'Biggest drop-off')).toBe(true)
  })

  it('replace by the board\'s name works and a missing one is refused', () => {
    const missing = compileCanvasProgram({ program: program({ recipe: 'timeline', replace: 'Nope', inputs: { steps: [{ label: 'A' }] } }), storeState: emptyBoard })
    expect(missing.errors.join(' ')).toMatch(/nothing on the board is "Nope" to replace/)
  })
})

function makeDenseMixedMediaBoard() {
  return {
    shapes: {
      'img:lecture-hero': {
        id: 'img:lecture-hero',
        type: 'image',
        x: 120,
        y: 100,
        w: 420,
        h: 280,
        props: { alt: 'LECTURE CLUSTER hero collage', src: 'hero.png' },
        meta: { visualSummary: 'LECTURE CLUSTER mixed media hero' },
      },
      'img:slide-a': {
        id: 'img:slide-a',
        type: 'image',
        x: 560,
        y: 100,
        w: 360,
        h: 220,
        props: { alt: 'Lecture slide A', src: 'a.png' },
      },
      'img:slide-b': {
        id: 'img:slide-b',
        type: 'image',
        x: 120,
        y: 400,
        w: 360,
        h: 240,
        props: { alt: 'Lecture slide B', src: 'b.png' },
      },
      'img:slide-c': {
        id: 'img:slide-c',
        type: 'image',
        x: 500,
        y: 360,
        w: 400,
        h: 280,
        props: { alt: 'Lecture slide C', src: 'c.png' },
      },
      'img:slide-d': {
        id: 'img:slide-d',
        type: 'image',
        x: 120,
        y: 660,
        w: 780,
        h: 220,
        props: { alt: 'Lecture footer strip', src: 'd.png' },
      },
      'card:notes': {
        id: 'card:notes',
        type: 'card',
        x: 40,
        y: 100,
        w: 60,
        h: 700,
        props: { content: 'Left rail' },
      },
      'note:seed': {
        id: 'note:seed',
        type: 'note',
        x: 720,
        y: 680,
        w: 150,
        h: 150,
        props: { content: 'Seed sticky', color: 'yellow' },
      },
    },
    camera: { x: 0, y: 0, zoom: 1 },
    pages: {},
    selectedIds: [],
  }
}
