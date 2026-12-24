import { describe, expect, it, vi } from 'vitest'
import { handler as findTextAnchors } from './findTextAnchors.js'

const sampleState = () => ({
  shapes: {
    'text-1': {
      id: 'text-1',
      type: 'text',
      x: 100,
      y: 200,
      w: 360,
      h: 240,
      props: {
        content: 'Hybrid teams face missed discussions. GenAI can act as a co-developer.',
      },
    },
    'img-1': {
      id: 'img-1',
      type: 'image',
      x: 0,
      y: 0,
      w: 200,
      h: 200,
      props: {},
    },
  },
})

describe('find_text_anchors', () => {
  it('uses live clientBridge measurements when available and registers ctx.visualAnchors', async () => {
    const measuredPayload = {
      shapeId: 'text-1',
      shapeBounds: { x: 100, y: 200, w: 360, h: 240 },
      source: 'measured',
      anchors: [{
        id: 'text-1:text:missed-discussions-1',
        sourceShapeId: 'text-1',
        kind: 'text',
        phrase: 'missed discussions',
        label: 'missed discussions',
        occurrence: 1,
        source: 'measured',
        rect: { x: 220, y: 240, w: 120, h: 22 },
        lineRects: [{ x: 220, y: 240, w: 120, h: 22 }],
        leftAnchor: { side: 'w', t: 0.213, level: true },
        rightAnchor: { side: 'e', t: 0.213, level: true },
        interiorAnchor: { rx: 0.5, ry: 0.213 },
        interiorEndAnchor: { rx: 0.667, ry: 0.213 },
      }],
      missing: [],
    }
    const measureTextAnchors = vi.fn(async () => measuredPayload)
    const ctx = { getStoreState: sampleState, clientBridge: { measureTextAnchors } }

    const out = await findTextAnchors({ shapeId: 'text-1', phrases: ['missed discussions'] }, ctx)
    expect(measureTextAnchors).toHaveBeenCalledWith('text-1', [{ phrase: 'missed discussions', occurrence: 1 }])
    expect(out.source).toBe('measured')
    expect(out.count).toBe(1)
    expect(out.anchors[0].rightAnchor).toEqual({ side: 'e', t: 0.213, level: true })
    expect(ctx.visualAnchors).toHaveLength(1)
  })

  it('falls back to deterministic estimation when clientBridge does not answer', async () => {
    const ctx = { getStoreState: sampleState, clientBridge: {} }
    const out = await findTextAnchors({ shapeId: 'text-1', phrases: ['missed discussions', 'co-developer'] }, ctx)
    expect(out.source).toBe('estimated')
    expect(out.count).toBe(2)
    expect(out.anchors[0].rect.y).toBeLessThan(out.anchors[1].rect.y)
  })

  it('rejects non-text shapes cleanly', async () => {
    const ctx = { getStoreState: sampleState, clientBridge: {} }
    const out = await findTextAnchors({ shapeId: 'img-1', phrases: ['foo'] }, ctx)
    expect(out.error).toMatch(/not a text, note, or document/i)
  })

  it('includes connectedArrows attached to the target shape so Em can update them in place', async () => {
    const state = sampleState()
    state.shapes['arr-1'] = {
      id: 'arr-1',
      type: 'arrow',
      props: {
        startBinding: { shapeId: 'note-a', anchor: { side: 'w', t: 0.5 } },
        endBinding: { shapeId: 'text-1', anchor: { side: 'e', t: 0.4 } },
      },
    }
    const ctx = { getStoreState: () => state, clientBridge: {} }
    const out = await findTextAnchors({ shapeId: 'text-1', phrases: ['co-developer'] }, ctx)
    expect(out.connectedArrows).toEqual([{
      id: 'arr-1',
      from: 'note-a',
      to: 'text-1',
      fromAnchor: { side: 'w', t: 0.5 },
      toAnchor: { side: 'e', t: 0.4 },
    }])
  })
})
