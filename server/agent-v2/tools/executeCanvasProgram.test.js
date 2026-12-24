import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { saveStyleCard } from '../../../src/vault/styles.js'
import quietEditorial from '../style/fixtures/quiet-editorial.json' with { type: 'json' }
import { handler } from './executeCanvasProgram.js'

function makeCtx(batchResult, storeState, overrides = {}) {
  return {
    openRouterApiKey: 'test-key',
    visualReviewBudget: { used: 0, max: 2 },
    getStoreState: () => storeState || ({
      shapes: {
        'shape:purpose': {
          id: 'shape:purpose',
          type: 'image',
          x: 480,
          y: 333,
          w: 600,
          h: 240,
          props: { alt: 'MY PURPOSE', src: 'purpose.png' },
          meta: { visualSummary: 'MY PURPOSE headline' },
        },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    }),
    visualAnchors: [],
    clientBridge: {
      applyCanvasBatch: vi.fn(async () => batchResult),
    },
    ...overrides,
  }
}

const program = {
  version: 1,
  anchors: [{ label: 'MY PURPOSE' }],
  steps: [{
    op: 'createNotesUnderAnchors',
    countPerAnchor: 2,
    content: { 'MY PURPOSE': ['Identity', 'Purpose'] },
  }],
}

describe('execute_canvas_program tool', () => {
  it('previews a program without mutating the client canvas', async () => {
    const ctx = makeCtx({ applied: 2, createdIds: ['a', 'b'] })
    const result = await handler({ mode: 'preview', program }, ctx)

    expect(result.mode).toBe('preview')
    expect(result.planned).toBe(2)
    expect(result.applied).toBe(0)
    expect(ctx.clientBridge.applyCanvasBatch).not.toHaveBeenCalled()
  })

  it('commits a program through one batch bridge call', async () => {
    const ctx = makeCtx({
      confirmed: true,
      applied: 2,
      confirmedCount: 2,
      createdIds: ['shape:1', 'shape:2'],
      warnings: [],
      errors: [],
      durationMs: 12,
      undo: { available: true, transactionId: 'client-tx' },
    })
    const result = await handler({ mode: 'commit', goal: 'Create notes', program }, ctx)

    expect(ctx.clientBridge.applyCanvasBatch).toHaveBeenCalledTimes(1)
    const batch = ctx.clientBridge.applyCanvasBatch.mock.calls[0][0]
    expect(batch.operations).toHaveLength(2)
    expect(result.confirmed).toBe(true)
    expect(result.applied).toBe(2)
    expect(result.createdIds).toEqual(['shape:1', 'shape:2'])
    expect(result.undo.available).toBe(true)
    expect(result.undo.transactionId).toBe(batch.transactionId)
  })

  it('accepts a direct program AST when the model omits the outer program key', async () => {
    const ctx = makeCtx({
      confirmed: true,
      applied: 2,
      confirmedCount: 2,
      createdIds: ['shape:1', 'shape:2'],
      warnings: [],
      errors: [],
    })
    const result = await handler({ mode: 'commit', ...program }, ctx)

    expect(result.confirmed).toBe(true)
    expect(ctx.clientBridge.applyCanvasBatch).toHaveBeenCalledTimes(1)
  })

  it('accepts a stringified program payload', async () => {
    const ctx = makeCtx({
      confirmed: true,
      applied: 2,
      confirmedCount: 2,
      createdIds: ['shape:1', 'shape:2'],
      warnings: [],
      errors: [],
    })
    const result = await handler({ mode: 'commit', program: JSON.stringify(program) }, ctx)

    expect(result.confirmed).toBe(true)
    expect(ctx.clientBridge.applyCanvasBatch).toHaveBeenCalledTimes(1)
  })

  it('blocks commit when ID-only anchor content cannot be mapped (A6-227)', async () => {
    const ctx = makeCtx({ confirmed: true, applied: 8 })
    const result = await handler({
      mode: 'commit',
      program: {
        version: 1,
        anchors: [{ id: 'shape:FFs6N2F5MebgN7ZrYI_MB' }],
        steps: [{
          op: 'createNotesUnderAnchors',
          countPerAnchor: 8,
          content: {
            'MY PURPOSE': ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
            'A PATH': ['i', 'j', 'k', 'l', 'm', 'n', 'o', 'p'],
          },
        }],
      },
    }, ctx)

    expect(result.confirmed).toBe(false)
    expect(result.applied).toBe(0)
    expect(result.contentValidation.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/Missing content for anchor/)
    expect(result.summary).toMatch(/blocked before mutation/i)
    expect(ctx.clientBridge.applyCanvasBatch).not.toHaveBeenCalled()
  })

  it('commits eight notes from a flat content array with an ID-only anchor (A6-227)', async () => {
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
    const createdIds = ideas.map((_, i) => `shape:note-${i + 1}`)
    // Compound grids (≥4) run post-commit occupancy review — include created notes
    // in store state so geometry can verify and confirmed can stay true.
    const storeShapes = {
      'shape:purpose': {
        id: 'shape:purpose',
        type: 'image',
        x: 480,
        y: 333,
        w: 600,
        h: 240,
        props: { alt: 'MY PURPOSE', src: 'purpose.png' },
        meta: { visualSummary: 'MY PURPOSE headline' },
      },
    }
    createdIds.forEach((id, i) => {
      const col = i % 4
      const row = Math.floor(i / 4)
      storeShapes[id] = {
        id,
        type: 'note',
        x: 1120 + col * 174,
        y: 160 + row * 174,
        w: 150,
        h: 150,
        props: { content: ideas[i], color: 'yellow' },
      }
    })
    const ctx = makeCtx({
      confirmed: true,
      applied: 8,
      confirmedCount: 8,
      createdIds,
      warnings: [],
      errors: [],
    }, {
      shapes: storeShapes,
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    }, {
      clientBridge: {
        applyCanvasBatch: vi.fn(async () => ({
          confirmed: true,
          applied: 8,
          confirmedCount: 8,
          createdIds,
          warnings: [],
          errors: [],
        })),
        captureShapes: vi.fn(async () => ({
          success: true,
          dataUrl: 'data:image/png;base64,notes',
          width: 800,
          height: 400,
          scale: 0.7,
          shapeIds: createdIds,
        })),
        navigate: vi.fn(async () => ({ ok: true })),
      },
      runFastVisualVerification: vi.fn(async () => ({
        status: 'confirmed',
        observed: 'Eight sticky notes sit in open space beside the purpose image.',
        confidence: 0.91,
        modelMs: 30,
        tokens: 12,
        model: 'test-visual',
      })),
    })
    const result = await handler({
      mode: 'commit',
      program: {
        version: 1,
        anchors: [{ id: 'shape:purpose' }],
        steps: [{
          op: 'createNotesUnderAnchors',
          countPerAnchor: 8,
          content: ideas,
        }],
      },
    }, ctx)

    expect(result.confirmed).toBe(true)
    expect(result.contentValidation).toMatchObject({ ok: true, notesMapped: 8, notesRequested: 8 })
    expect(result.noteGroupReview?.geometry?.ok).toBe(true)
    const batch = ctx.clientBridge.applyCanvasBatch.mock.calls[0][0]
    expect(batch.operations.map(op => op.params.config.text)).toEqual(ideas)
  })

  it('wraps a direct applyTemplate step into a valid program', async () => {
    const ctx = makeCtx({
      confirmed: true,
      applied: 12,
      confirmedCount: 12,
      createdIds: ['shape:frame'],
      warnings: [],
      errors: [],
    })
    const result = await handler({
      mode: 'commit',
      op: 'applyTemplate',
      templateId: 'briefing-poster',
      title: 'Atlas Beta Plan',
      content: {
        title: 'Atlas Beta Plan',
        thesis: '<p>Start with a small beta before expanding.</p>',
        insight1: 'Start with pre-meeting briefs.',
        insight2: 'Review trust signals weekly.',
      },
    }, ctx)

    expect(result.errors).toEqual([])
    expect(ctx.clientBridge.applyCanvasBatch).toHaveBeenCalledTimes(1)
  })

  it('returns layout integrity findings from committed layout batches', async () => {
    const ctx = makeCtx({
      confirmed: true,
      applied: 12,
      confirmedCount: 12,
      createdIds: ['layout-new-frame'],
      warnings: [],
      errors: [],
      layoutIntegrity: {
        ok: false,
        checked: { layoutShapeCount: 2, frameCount: 2 },
        recommendations: ['remove-duplicate-frame'],
        findings: [{
          type: 'duplicate-overlapping-frame',
          severity: 'error',
          frameId: 'layout-a-frame',
          otherFrameId: 'layout-b-frame',
          recommendations: ['remove-duplicate-frame'],
        }],
      },
    })

    const result = await handler({
      mode: 'commit',
      program: {
        version: 1,
        steps: [{
          op: 'applyTemplate',
          templateId: 'briefing-poster',
          content: {
            title: 'Atlas Beta Plan',
            thesis: '<p>Start with a small beta before expanding.</p>',
            insight1: 'Start with pre-meeting briefs.',
            insight2: 'Review trust signals weekly.',
          },
        }],
      },
    }, ctx)

    expect(result.layoutIntegrity.ok).toBe(false)
    expect(result.layoutIntegrity.findings[0].type).toBe('duplicate-overlapping-frame')
    expect(result.summary).toContain('Layout integrity: duplicate-overlapping-frame')
  })

  it('the automatic review captures the settled layout and is overruled where the board shows it wrong (A6-589)', async () => {
    const captureShapes = vi.fn(async () => ({ success: true, dataUrl: 'data:image/png;base64,layout', width: 1200, height: 760, scale: 1.25, shapeIds: ['layout-test-frame'] }))
    // The window's board after the commit: two parts on the page and a link drawn between them.
    const board = {
      'layout-test-frame': { id: 'layout-test-frame', type: 'frame', x: 0, y: 0, w: 800, h: 600, props: {} },
      a: { id: 'a', type: 'frame', parentId: 'layout-test-frame', x: 0, y: 0, w: 100, h: 100, meta: { name: 'Log in' }, props: {} },
      b: { id: 'b', type: 'frame', parentId: 'layout-test-frame', x: 400, y: 0, w: 100, h: 100, meta: { name: 'Reset password' }, props: {} },
      link: { id: 'link', type: 'arrow', x: 100, y: 50, w: 300, h: 0, props: { startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' } } },
    }
    // The reviewer names both ends of a connector the board shows drawn and bound: overruled.
    const runVisualLayoutReview = vi.fn(async () => ({
      ok: false,
      findings: [{ severity: 'error', area: 'flow', issue: 'No arrow from Log in to the Reset password screen.', recommendation: 'Add it.' }],
    }))
    const batch = { confirmed: true, applied: 12, confirmedCount: 12, createdIds: ['layout-test-frame'], warnings: [], errors: [] }
    const ctx = makeCtx(batch, undefined, {
      clientBridge: { applyCanvasBatch: vi.fn(async () => batch), captureShapes, readBoard: vi.fn(async () => board) },
      runVisualLayoutReview,
    })
    const result = await handler({
      mode: 'commit',
      goal: 'Create a briefing poster for Atlas beta.',
      program: { version: 1, steps: [{ op: 'applyTemplate', templateId: 'briefing-poster', idPrefix: 'layout-test', content: { title: 'Atlas Beta Plan', thesis: '<p>Start small.</p>' } }] },
    }, ctx)
    expect(captureShapes).toHaveBeenCalledWith(['layout-test-frame'], expect.objectContaining({ settle: true }))
    expect(runVisualLayoutReview.mock.calls[0][0].context.geometry.connectors).toEqual([{ id: 'link', from: 'a', to: 'b', bound: true, ends: ['log in', 'reset password'] }])
    expect(result.layoutVisualReview.ok).toBe(true)
    expect(result.layoutVisualReview.findings).toEqual([])
    expect(result.layoutVisualReview.overruled).toHaveLength(1)
  })

  it('keeps a vague "missing arrow" finding when nothing settles it: one drawn arrow never clears another (A6-589)', async () => {
    const captureShapes = vi.fn(async () => ({ success: true, dataUrl: 'data:image/png;base64,layout', width: 1200, height: 760, scale: 1.25, shapeIds: ['layout-test-frame'] }))
    const board = {
      'layout-test-frame': { id: 'layout-test-frame', type: 'frame', x: 0, y: 0, w: 800, h: 600, props: {} },
      a: { id: 'a', type: 'frame', parentId: 'layout-test-frame', x: 0, y: 0, w: 100, h: 100, meta: { name: 'Log in' }, props: {} },
      b: { id: 'b', type: 'frame', parentId: 'layout-test-frame', x: 400, y: 0, w: 100, h: 100, meta: { name: 'Reset password' }, props: {} },
      link: { id: 'link', type: 'arrow', x: 100, y: 50, w: 300, h: 0, props: { startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' } } },
    }
    const runVisualLayoutReview = vi.fn(async () => ({
      ok: false,
      findings: [{ severity: 'error', area: 'flow', issue: 'The arrow to the Help screen is missing.', recommendation: 'Add it.' }],
    }))
    const batch = { confirmed: true, applied: 12, confirmedCount: 12, createdIds: ['layout-test-frame'], warnings: [], errors: [] }
    const ctx = makeCtx(batch, undefined, {
      clientBridge: { applyCanvasBatch: vi.fn(async () => batch), captureShapes, readBoard: vi.fn(async () => board) },
      runVisualLayoutReview,
    })
    const result = await handler({
      mode: 'commit',
      goal: 'Create a briefing poster for Atlas beta.',
      program: { version: 1, steps: [{ op: 'applyTemplate', templateId: 'briefing-poster', idPrefix: 'layout-test', content: { title: 'Atlas Beta Plan', thesis: '<p>Start small.</p>' } }] },
    }, ctx)
    expect(result.layoutVisualReview.findings).toHaveLength(1)
    expect(result.layoutVisualReview.overruled || []).toHaveLength(0)
  })

  it('attaches a visual review after a confirmed layout commit when capture is available', async () => {
    const captureShapes = vi.fn(async () => ({
      success: true,
      dataUrl: 'data:image/png;base64,layout',
      width: 1200,
      height: 760,
      scale: 1.25,
      source: 'svg-serializer',
      shapeIds: ['layout-test-frame', 'layout-test-title'],
    }))
    const runVisualLayoutReview = vi.fn(async () => ({
      ok: false,
      findings: [{
        severity: 'warning',
        area: 'insight cards',
        issue: 'The cards look visually sparse.',
        recommendation: 'Expand the insight copy slightly.',
      }],
      impression: 'Mostly clean with sparse cards.',
    }))
    const ctx = makeCtx({
      confirmed: true,
      applied: 12,
      confirmedCount: 12,
      createdIds: ['layout-test-frame'],
      warnings: [],
      errors: [],
    }, undefined, {
      clientBridge: {
        applyCanvasBatch: vi.fn(async () => ({
          confirmed: true,
          applied: 12,
          confirmedCount: 12,
          createdIds: ['layout-test-frame'],
          warnings: [],
          errors: [],
        })),
        captureShapes,
      },
      runVisualLayoutReview,
    })

    const result = await handler({
      mode: 'commit',
      goal: 'Create a briefing poster for Atlas beta.',
      program: {
        version: 1,
        steps: [{
          op: 'applyTemplate',
          templateId: 'briefing-poster',
          idPrefix: 'layout-test',
          content: {
            title: 'Atlas Beta Plan',
            thesis: '<p>Start with a small beta before expanding.</p>',
            insight1: 'Start with pre-meeting briefs.',
            insight2: 'Review trust signals weekly.',
          },
        }],
      },
    }, ctx)

    expect(captureShapes).toHaveBeenCalledWith(['layout-test-frame'], expect.objectContaining({ scale: 1.25 }))
    expect(runVisualLayoutReview).toHaveBeenCalledWith(expect.objectContaining({
      dataUrl: 'data:image/png;base64,layout',
      context: expect.objectContaining({
        frameId: 'layout-test-frame',
        templateId: 'briefing-poster',
      }),
    }))
    expect(result.layoutVisualReview.ok).toBe(false)
    expect(result.recovery).toMatchObject({
      action: 'revise_layout',
      frameId: 'layout-test-frame',
      attempt: 1,
      maxAttempts: 3,
      exhausted: false,
      humanInputRequired: false,
    })
    expect(result.summary).toContain('Visual review: warning:insight cards')
  })

  it('accepts a direct delete step for frame cleanup', async () => {
    const ctx = makeCtx({
      confirmed: true,
      applied: 1,
      confirmedCount: 1,
      deletedIds: ['layout-a-frame', 'layout-a-thesis'],
      warnings: [],
      errors: [],
    }, {
      shapes: {
        'layout-a-frame': {
          id: 'layout-a-frame',
          type: 'frame',
          x: 120,
          y: 120,
          w: 1200,
          h: 760,
          props: { label: 'Layout' },
          meta: { source: 'layout:briefing-poster' },
        },
        'layout-a-thesis': {
          id: 'layout-a-thesis',
          type: 'text',
          parentId: 'layout-a-frame',
          x: 160,
          y: 260,
          w: 340,
          h: 320,
          props: { content: 'Thesis' },
          meta: { source: 'layout:briefing-poster', role: 'body', slotId: 'thesis' },
        },
      },
    })

    const result = await handler({
      mode: 'commit',
      op: 'delete',
      frameId: 'layout-a-frame',
    }, ctx)

    expect(result.errors).toEqual([])
    expect(result.confirmed).toBe(true)
    const batch = ctx.clientBridge.applyCanvasBatch.mock.calls[0][0]
    expect(batch.operations[0]).toMatchObject({
      actionType: 'manipulate',
      params: {
        operation: 'delete',
        targets: ['layout-a-frame', 'layout-a-thesis'],
      },
    })
  })

  it('reports partial success without claiming confirmation', async () => {
    const ctx = makeCtx({
      confirmed: false,
      applied: 1,
      confirmedCount: 1,
      createdIds: ['shape:1'],
      errors: ['one create failed'],
    })
    const result = await handler({ mode: 'commit', program }, ctx)

    expect(result.confirmed).toBe(false)
    expect(result.requested).toBe(2)
    expect(result.applied).toBe(1)
    expect(result.failed).toBe(1)
    expect(result.errors).toContain('one create failed')
  })

  it('surfaces fallback anchor warnings in the summary', async () => {
    const ctx = makeCtx({
      confirmed: true,
      applied: 1,
      confirmedCount: 1,
      createdIds: ['shape:1'],
      warnings: [],
      errors: [],
      undo: { available: true },
    })
    const result = await handler({
      mode: 'commit',
      program: {
        version: 1,
        anchors: [{ label: 'UNKNOWN ANCHOR' }],
        steps: [{
          op: 'createNotesAroundAnchors',
          countPerAnchor: 1,
          content: { 'UNKNOWN ANCHOR': ['Approximate'] },
        }],
      },
    }, ctx)

    expect(result.confirmed).toBe(true)
    expect(result.warnings.join(' ')).toContain('Could not resolve anchor')
    expect(result.summary).toContain('Warnings:')
    expect(result.summary).toContain('Could not resolve anchor')
  })

  it('commits placeSelection as one grouped move operation', async () => {
    const storeState = {
      shapes: {
        'shape:purpose': {
          id: 'shape:purpose',
          type: 'image',
          x: 480,
          y: 333,
          w: 600,
          h: 240,
          props: { alt: 'MY PURPOSE', src: 'purpose.png' },
          meta: { visualSummary: 'MY PURPOSE headline' },
        },
        'note:1': {
          id: 'note:1',
          type: 'note',
          x: 100,
          y: 100,
          w: 150,
          h: 150,
          props: { content: 'One', color: 'blue' },
        },
        'note:2': {
          id: 'note:2',
          type: 'note',
          x: 274,
          y: 100,
          w: 150,
          h: 150,
          props: { content: 'Two', color: 'blue' },
        },
      },
      selectedIds: ['note:1', 'note:2'],
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    }
    const ctx = makeCtx({
      confirmed: true,
      applied: 1,
      confirmedCount: 1,
      manipulatedIds: ['note:1', 'note:2'],
      warnings: [],
      errors: [],
      undo: { available: true },
    }, storeState)

    const result = await handler({
      mode: 'commit',
      goal: 'Center selected notes under My Purpose',
      program: {
        version: 1,
        anchors: [{ label: 'MY PURPOSE' }],
        steps: [{ op: 'placeSelection', layout: { side: 'below', offsetY: 40 } }],
      },
    }, ctx)

    const batch = ctx.clientBridge.applyCanvasBatch.mock.calls[0][0]
    expect(batch.operations).toHaveLength(1)
    expect(batch.operations[0]).toMatchObject({
      actionType: 'manipulate',
      params: {
        operation: 'move',
        targets: ['note:1', 'note:2'],
        params: { dx: 518, dy: 513 },
      },
    })
    expect(result.confirmed).toBe(true)
    expect(result.requested).toBe(1)
    expect(result.applied).toBe(1)
    expect(result.manipulatedIds).toEqual(['note:1', 'note:2'])
    expect(result.summary).toBe('Applied 1 of 1 planned canvas operation.')
  })

  it('runs geometry + fast visual note-group review and frames created notes', async () => {
    const createdIds = Array.from({ length: 8 }, (_, i) => `note:new-${i + 1}`)
    const storeShapes = {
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
    }
    // Simulate client applying creates into clear right-side space.
    createdIds.forEach((id, i) => {
      const col = i % 4
      const row = Math.floor(i / 4)
      storeShapes[id] = {
        id,
        type: 'note',
        x: 1100 + col * 174,
        y: 160 + row * 174,
        w: 150,
        h: 150,
        props: { content: `Idea ${i + 1}`, color: 'yellow' },
      }
    })

    const captureShapes = vi.fn(async () => ({
      success: true,
      dataUrl: 'data:image/png;base64,notes',
      width: 800,
      height: 400,
      scale: 0.7,
      shapeIds: createdIds,
    }))
    const navigate = vi.fn(async () => ({ ok: true }))
    const runFastVisualVerification = vi.fn(async () => ({
      status: 'confirmed',
      observed: 'Eight sticky notes sit in open space to the right of the images.',
      confidence: 0.92,
      modelMs: 40,
      tokens: 20,
      model: 'test-visual',
    }))

    const ctx = makeCtx({
      confirmed: true,
      applied: 8,
      confirmedCount: 8,
      createdIds,
      warnings: [],
      errors: [],
    }, {
      shapes: storeShapes,
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    }, {
      viewport: { x: 0, y: 0, width: 1440, height: 900 },
      contentBounds: { x: 80, y: 80, width: 900, height: 700 },
      clientBridge: {
        applyCanvasBatch: vi.fn(async () => ({
          confirmed: true,
          applied: 8,
          confirmedCount: 8,
          createdIds,
          warnings: [],
          errors: [],
        })),
        captureShapes,
        navigate,
      },
      runFastVisualVerification,
    })

    const result = await handler({
      mode: 'commit',
      goal: 'Add eight lecture idea stickies near the cluster',
      program: {
        version: 1,
        anchors: [{ label: 'LECTURE CLUSTER' }],
        steps: [{
          op: 'createNotesAroundAnchors',
          countPerAnchor: 8,
          noteSize: { w: 150, h: 150 },
          layout: { type: 'grid', side: 'below', columns: 4, gap: 24, offsetY: 40 },
          content: {
            'LECTURE CLUSTER': [
              'Hook', 'Thesis', 'Story', 'Evidence',
              'Analogy', 'Question', 'Recap', 'Call to action',
            ],
          },
        }],
      },
    }, ctx)

    expect(result.applied).toBe(8)
    expect(result.noteGroupReview.geometry.ok).toBe(true)
    expect(result.noteGroupReview.visual.status).toBe('confirmed')
    expect(result.noteGroupReview.framed.framed).toBe(true)
    expect(result.confirmed).toBe(true)
    // A6-626: new work lands with a gentle move (no select, keep zoom when it fits).
    expect(navigate).toHaveBeenCalledWith('camera_focus_on_shape', expect.objectContaining({
      shape_ids: createdIds,
      gentle: true,
    }))
    expect(captureShapes).toHaveBeenCalled()
    expect(runFastVisualVerification).toHaveBeenCalledWith(expect.objectContaining({
      expectation: expect.stringMatching(/open canvas space|do not substantially overlap/i),
    }))
    expect(result.summary).toMatch(/Note-group review|Framed the new note group/i)
  })

  it('blocks unqualified confirmation when note-group visual review mismatches', async () => {
    const createdIds = ['note:overlap-1', 'note:overlap-2', 'note:overlap-3', 'note:overlap-4']
    const storeShapes = {
      'img:block': {
        id: 'img:block',
        type: 'image',
        x: 100,
        y: 100,
        w: 500,
        h: 400,
        props: { alt: 'BLOCKING IMAGE', src: 'block.png' },
        meta: { visualSummary: 'BLOCKING IMAGE' },
      },
    }
    createdIds.forEach((id, i) => {
      storeShapes[id] = {
        id,
        type: 'note',
        x: 120 + (i % 2) * 174,
        y: 140 + Math.floor(i / 2) * 174,
        w: 150,
        h: 150,
        props: { content: `Bad ${i + 1}` },
      }
    })

    const ctx = makeCtx({
      confirmed: true,
      applied: 4,
      confirmedCount: 4,
      createdIds,
      warnings: [],
      errors: [],
    }, {
      shapes: storeShapes,
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    }, {
      clientBridge: {
        applyCanvasBatch: vi.fn(async () => ({
          confirmed: true,
          applied: 4,
          confirmedCount: 4,
          createdIds,
          warnings: [],
          errors: [],
        })),
        captureShapes: vi.fn(async () => ({
          success: true,
          dataUrl: 'data:image/png;base64,overlap',
          width: 400,
          height: 400,
          scale: 0.7,
          shapeIds: createdIds,
        })),
        navigate: vi.fn(async () => ({ ok: true })),
      },
      runFastVisualVerification: vi.fn(async () => ({
        status: 'mismatch',
        observed: 'Sticky notes heavily overlap the photo collage.',
        confidence: 0.88,
        modelMs: 30,
        tokens: 12,
        model: 'test-visual',
      })),
    })

    const result = await handler({
      mode: 'commit',
      program: {
        version: 1,
        anchors: [{ label: 'BLOCKING IMAGE' }],
        steps: [{
          op: 'createNotesAroundAnchors',
          countPerAnchor: 4,
          content: {
            'BLOCKING IMAGE': ['One', 'Two', 'Three', 'Four'],
          },
        }],
      },
    }, ctx)

    expect(result.confirmed).toBe(false)
    expect(result.noteGroupReview.blocksUnqualifiedDone).toBe(true)
    expect(result.warnings.join(' ')).toMatch(/overlap|mismatch|approximate|clean layout/i)
  })

  it('commits a 19-item checklist tray despite a tight model budget', async () => {
    const todos = Array.from({ length: 19 }, (_, i) => `Todo ${i + 1}`)
    const ctx = makeCtx({
      confirmed: true,
      applied: 27,
      confirmedCount: 27,
      createdIds: todos.map((_, i) => `shape:todo-${i + 1}`),
      warnings: [],
      errors: [],
    })

    const result = await handler({
      mode: 'commit',
      budget: { maxCreates: 8, maxOps: 10 },
      program: {
        version: 1,
        steps: [{
          op: 'stageArtifacts',
          title: 'AUG PTO — task cards',
          fontSize: '18pt',
          items: todos.map((text) => `- ${text}`).join('\n'),
        }],
      },
    }, ctx)

    expect(result.summary).not.toMatch(/blocked before mutation/i)
    expect(result.errors).toEqual([])
    expect(ctx.clientBridge.applyCanvasBatch).toHaveBeenCalledTimes(1)
    const batch = ctx.clientBridge.applyCanvasBatch.mock.calls[0][0]
    const notes = batch.operations.filter((op) => op.params?.type === 'note')
    expect(notes).toHaveLength(19)
    expect(notes.map((op) => op.params.config.text)).toEqual(todos)
    expect(notes.every((op) => op.params.config.fontSize === 18)).toBe(true)
    expect(result.warnings.join(' ')).toMatch(/tighter execution budget/)
  })
})

describe('execute_canvas_program composeStyledPages', () => {
  async function withVault(fn) {
    const vaultRoot = await mkdtemp(join(tmpdir(), 'a6-styled-'))
    try {
      await saveStyleCard(vaultRoot, quietEditorial)
      await fn(vaultRoot)
    } finally {
      await rm(vaultRoot, { recursive: true, force: true })
    }
  }
  const page = (title) => ({
    blocks: [
      { type: 'title', text: title },
      { type: 'columns', columns: [
        { icon: 'search', heading: 'Patterns', subhead: 'What repeats.', items: ['Cone packs', 'Hot spots'] },
        { icon: 'clock', heading: 'Schedule', subhead: 'How heat moves.', items: ['Ramp rates', 'Holds'] },
        { icon: 'target', heading: 'Decisions', subhead: 'What you choose.', items: ['Clay', 'Glaze'] },
        { icon: 'circle-alert', heading: 'Mistakes', subhead: 'What you avoid.', items: ['Crawling', 'Pinholes'] },
      ] },
      { type: 'lede', text: 'Every firing leaves clues.' },
      { type: 'list', label: 'How to use it', items: ['Log every firing.', 'Change one thing.'] },
    ],
  })

  it('draws a whole styled series from a saved card in one batch, past the note budget', async () => {
    await withVault(async (vaultRoot) => {
      const ctx = makeCtx({ applied: 999, confirmed: true }, { shapes: {}, camera: { x: 0, y: 0, zoom: 1 }, pages: {} }, { vaultRoot })
      const pages = [page('One'), page('Two'), page('Three'), page('Four'), page('Five')]
      const result = await handler({ program: { version: 1, steps: [{ op: 'composeStyledPages', styleId: 'quiet-editorial', format: 'postcard', footer: 'Kiln Notes', pages }] } }, ctx)
      expect(result.errors).toEqual([])
      expect(ctx.clientBridge.applyCanvasBatch).toHaveBeenCalledTimes(1)
      const ops = ctx.clientBridge.applyCanvasBatch.mock.calls[0][0].operations
      expect(ops.length).toBeGreaterThan(200)
      const frames = ops.filter(op => op.params.type === 'frame' && !op.params.config.parentId)
      expect(frames).toHaveLength(5)
      expect(frames.every(op => op.params.config.background === quietEditorial.palette.paper)).toBe(true)
      expect(result.plannedAnchors.map(a => a.source)).toEqual(Array(5).fill('styled-pages:quiet-editorial'))
    })
  })

  it('caps styled shapes per page', async () => {
    await withVault(async (vaultRoot) => {
      const ctx = makeCtx({ applied: 999, confirmed: true }, { shapes: {}, camera: { x: 0, y: 0, zoom: 1 }, pages: {} }, { vaultRoot })
      const wide = { type: 'columns', columns: Array.from({ length: 5 }, (_, i) => ({ icon: 'star', heading: `H${i}`, subhead: 'S', items: ['a'] })) }
      const result = await handler({ program: { version: 1, steps: [{ op: 'composeStyledPages', styleId: 'quiet-editorial', pages: [{ blocks: [{ type: 'title', text: 'Dense' }, ...Array(13).fill(wide)] }] }] } }, ctx)
      expect(result.errors.join(' ')).toMatch(/per page/)
      expect(ctx.clientBridge.applyCanvasBatch).not.toHaveBeenCalled()
    })
  })

  it('uses the only saved style when styleId is left out, and names saved ids when one is wrong', async () => {
    await withVault(async (vaultRoot) => {
      const ctx = makeCtx({ applied: 99, confirmed: true }, { shapes: {}, camera: { x: 0, y: 0, zoom: 1 }, pages: {} }, { vaultRoot })
      const ok = await handler({ program: { version: 1, steps: [{ op: 'composePages', pages: [page('One')] }] } }, ctx)
      expect(ok.errors).toEqual([])
      const wrong = await handler({ program: { version: 1, steps: [{ op: 'composeStyledPages', styleId: 'nope', pages: [page('One')] }] } }, ctx)
      expect(wrong.confirmed).toBe(false)
      expect(wrong.errors.join(' ')).toMatch(/Saved styles: quiet-editorial/)
    })
  })

  it('self-checks the series: captures every page, judges it against the card, and asks for an in-place revision', async () => {
    await withVault(async (vaultRoot) => {
      const reviewer = vi.fn(async () => ({ ok: false, styleMatch: 2, findings: [{ severity: 'warning', area: 'page 2', issue: 'Page 2 feels crowded.', recommendation: 'Split it.' }] }))
      const captureShapes = vi.fn(async () => ({ dataUrl: 'data:image/png;base64,AAAA', width: 10, height: 10 }))
      const ctx = makeCtx({ applied: 999, confirmed: true }, { shapes: {}, camera: { x: 0, y: 0, zoom: 1 }, pages: {} }, { vaultRoot, runVisualLayoutReview: reviewer })
      ctx.clientBridge.captureShapes = captureShapes
      const dense = { blocks: [{ type: 'title', text: 'Dense' }, ...Array.from({ length: 6 }, (_, i) => ({ type: 'list', label: `Part ${i}`, items: Array(5).fill('A long line of copy that keeps going across the page width.') }))] }
      const result = await handler({ program: { version: 1, steps: [{ op: 'composeStyledPages', styleId: 'quiet-editorial', footer: 'Kiln Notes', pages: [page('One'), dense, page('Three')] }] } }, ctx)

      const frameIds = result.plannedAnchors.map(a => a.frameId)
      expect(captureShapes.mock.calls[0][0]).toEqual(frameIds)
      const context = reviewer.mock.calls[0][0].context
      expect(context.style).toMatch(/Quiet Editorial/)
      expect(context.pageCount).toBe(3)

      expect(result.styleCheck.ok).toBe(false)
      expect(result.styleCheck.findings.some(f => f.page === 2 && f.severity === 'error')).toBe(true)
      expect(result.summary).toMatch(/Style check: \d+\/20, needs a fix/)
      expect(result.recovery.action).toBe('revise_layout')
      expect(result.recovery.frameIds).toEqual(frameIds)
      expect(result.recovery.next).toMatch(/"replace"/)
      expect(result.recovery.issues.map(i => i.area)).toEqual(expect.arrayContaining(['page 2']))
    })
  })

  it('replaces the pages it revises in place, in the same batch', async () => {
    await withVault(async (vaultRoot) => {
      const old = { id: 'old-frame', type: 'frame', x: 400, y: 300, w: 880, h: 1100, props: { w: 880, h: 1100 } }
      const child = { id: 'old-title', type: 'text', parentId: 'old-frame', x: 450, y: 350, w: 300, h: 80, props: { content: 'Old' } }
      const ctx = makeCtx({ applied: 999, confirmed: true }, { shapes: { [old.id]: old, [child.id]: child }, camera: { x: 0, y: 0, zoom: 1 }, pages: {} }, { vaultRoot })
      const result = await handler({ program: { version: 1, steps: [{ op: 'composeStyledPages', styleId: 'quiet-editorial', footer: 'Kiln Notes', replace: ['old-frame'], pages: [page('Fixed')] }] } }, ctx)
      expect(result.errors).toEqual([])
      const ops = ctx.clientBridge.applyCanvasBatch.mock.calls[0][0].operations
      expect(ops[0]).toMatchObject({ actionType: 'manipulate', params: { operation: 'delete' } })
      expect(ops[0].params.targets).toEqual(expect.arrayContaining(['old-frame', 'old-title']))
      const frame = ops.find(op => op.params.type === 'frame')
      expect(frame.params.config).toMatchObject({ x: 400, y: 300 })
      expect(result.styleCheck.ok).toBe(true)
      expect(result.recovery).toBeUndefined()
    })
  })

  it('treats a weak style match as a fail and says when the picture check could not run', async () => {
    await withVault(async (vaultRoot) => {
      const reviewer = vi.fn(async () => ({ ok: true, styleMatch: 2, findings: [] }))
      const ctx = makeCtx({ applied: 999, confirmed: true }, { shapes: {}, camera: { x: 0, y: 0, zoom: 1 }, pages: {} }, { vaultRoot, runVisualLayoutReview: reviewer })
      ctx.clientBridge.captureShapes = vi.fn(async () => ({ dataUrl: 'data:image/png;base64,AAAA' }))
      const step = { op: 'composeStyledPages', styleId: 'quiet-editorial', footer: 'Kiln Notes', pages: [page('One')] }
      const weak = await handler({ program: { version: 1, steps: [step] } }, ctx)
      expect(weak.recovery.action).toBe('revise_layout')

      ctx.clientBridge.captureShapes = vi.fn(async () => ({ error: 'offscreen' }))
      const before = ctx.visualReviewBudget.used
      const blind = await handler({ program: { version: 1, steps: [step] } }, ctx)
      expect(ctx.visualReviewBudget.used).toBe(before)
      expect(blind.warnings.join(' ')).toMatch(/picture check did not run \(offscreen\)/)
    })
  })
})

// Em Policy P7: empowered Em checks her own spatial edits from the picture on
// the edit's answer, so no second model reviews them. Deterministic checks stay.
describe('execute_canvas_program on the empowered profile', () => {
  it('skips the second-model layout review and keeps the deterministic answer', async () => {
    const captureShapes = vi.fn(async () => ({ success: true, dataUrl: 'data:image/png;base64,layout', width: 1200, height: 760, scale: 1.25 }))
    const runVisualLayoutReview = vi.fn(async () => ({ ok: false, findings: [{ severity: 'error', area: 'cards', issue: 'Sparse.' }] }))
    const batch = { confirmed: true, applied: 12, confirmedCount: 12, createdIds: ['layout-test-frame'], warnings: [], errors: [] }
    const ctx = makeCtx(batch, undefined, {
      empowered: true,
      clientBridge: { applyCanvasBatch: vi.fn(async () => batch), captureShapes },
      runVisualLayoutReview,
    })
    const result = await handler({
      mode: 'commit',
      goal: 'Lay out the studio launch brief.',
      program: { version: 1, steps: [{ op: 'applyTemplate', templateId: 'briefing-poster', idPrefix: 'layout-test', content: { title: 'Studio Launch', thesis: '<p>Start small.</p>', insight1: 'One kiln first.', insight2: 'Log every firing.' } }] },
    }, ctx)

    expect(runVisualLayoutReview).not.toHaveBeenCalled()
    expect(captureShapes).not.toHaveBeenCalled()
    expect(ctx.visualReviewBudget.used).toBe(0)
    expect(result.confirmed).toBe(true)
    expect(result.layoutVisualReview).toBeNull()
    expect(result.recovery).toBeUndefined()
  })

  it('skips the second-model note-group review but still checks geometry', async () => {
    const createdIds = Array.from({ length: 8 }, (_, i) => `note:new-${i + 1}`)
    const storeShapes = {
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
    }
    // Simulate client applying creates into clear right-side space.
    createdIds.forEach((id, i) => {
      const col = i % 4
      const row = Math.floor(i / 4)
      storeShapes[id] = {
        id,
        type: 'note',
        x: 1100 + col * 174,
        y: 160 + row * 174,
        w: 150,
        h: 150,
        props: { content: `Idea ${i + 1}`, color: 'yellow' },
      }
    })

    const runFastVisualVerification = vi.fn(async () => ({ status: 'mismatch', observed: 'Overlap.' }))
    const ctx = makeCtx({ confirmed: true, applied: 8, confirmedCount: 8, createdIds, warnings: [], errors: [] }, {
      shapes: storeShapes,
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    }, {
      empowered: true,
      viewport: { x: 0, y: 0, width: 1440, height: 900 },
      contentBounds: { x: 80, y: 80, width: 900, height: 700 },
      clientBridge: {
        applyCanvasBatch: vi.fn(async () => ({ confirmed: true, applied: 8, confirmedCount: 8, createdIds, warnings: [], errors: [] })),
        captureShapes: vi.fn(async () => ({ success: true, dataUrl: 'data:image/png;base64,notes' })),
        navigate: vi.fn(async () => ({ ok: true })),
      },
      runFastVisualVerification,
    })
    const result = await handler({
      mode: 'commit',
      goal: 'Add eight lecture idea stickies near the cluster',
      program: {
        version: 1,
        anchors: [{ label: 'LECTURE CLUSTER' }],
        steps: [{
          op: 'createNotesAroundAnchors',
          countPerAnchor: 8,
          noteSize: { w: 150, h: 150 },
          layout: { type: 'grid', side: 'below', columns: 4, gap: 24, offsetY: 40 },
          content: { 'LECTURE CLUSTER': ['Hook', 'Thesis', 'Story', 'Evidence', 'Analogy', 'Question', 'Recap', 'Call to action'] },
        }],
      },
    }, ctx)

    expect(runFastVisualVerification).not.toHaveBeenCalled()
    expect(result.noteGroupReview.geometry.ok).toBe(true)
    expect(result.noteGroupReview.visual).toBeNull()
    expect(result.noteGroupReview.ok).toBe(true)
    expect(result.noteGroupReview.requiresQualifiedClaim).toBe(false)
    expect(result.confirmed).toBe(true)
    expect(result.summary).toMatch(/Note-group review: geometry clean\./)
    expect(result.warnings.join(' ')).not.toMatch(/inconclusive/)
  })
})
