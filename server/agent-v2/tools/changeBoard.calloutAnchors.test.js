import { describe, expect, it } from 'vitest'
import { compileChanges } from './changeBoard.js'

const shapes = () => ({
  para: { id: 'para', type: 'text', x: 240, y: 100, w: 380, h: 320, props: { content: 'Abstract text...' } },
})

describe('change_board connect precision anchors (fromAnchor / toAnchor)', () => {
  it('passes edge and interior anchors onto arrow bindings for marginalia callouts', () => {
    const out = compileChanges({
      changes: [
        { op: 'create', type: 'text', text: 'thesis and background', x: 40, y: 180, w: 140, fontSize: 11, ref: 'c1' },
        { op: 'create', type: 'text', text: 'key gap', x: 680, y: 160, w: 140, fontSize: 11, ref: 'c2' },
        {
          op: 'connect',
          from: 'c1',
          to: 'para',
          routing: 'straight',
          arrowheadEnd: 'none',
          toAnchor: { side: 'w', t: 0.25, level: true },
        },
        {
          op: 'connect',
          from: 'c2',
          to: 'para',
          routing: 'curved',
          dash: 'dashed',
          arrowheadEnd: 'arrow',
          fromAnchor: { side: 'w', t: 0.5 },
          toAnchor: { rx: 0.68, ry: 0.22 },
        },
      ],
    }, { shapes: shapes() })

    expect(out.error).toBeUndefined()
    const arrows = out.operations.filter((op) => op.actionType === 'create' && op.params.type === 'arrow')
    expect(arrows).toHaveLength(2)
    expect(arrows[0].params.config.endBinding).toEqual({
      shapeId: 'para',
      anchor: { side: 'w', t: 0.25, level: true },
    })
    expect(arrows[1].params.config.startBinding.anchor).toEqual({ side: 'w', t: 0.5 })
    expect(arrows[1].params.config.endBinding).toEqual({
      shapeId: 'para',
      anchor: { rx: 0.68, ry: 0.22 },
    })
  })

  it('rejects malformed anchors with a clear message', () => {
    const out = compileChanges({
      changes: [
        { op: 'create', type: 'text', text: 'note', ref: 'c1' },
        { op: 'connect', from: 'c1', to: 'para', toAnchor: { side: 'diagonal', t: 0.5 } },
      ],
    }, { shapes: shapes() })
    expect(out.error).toMatch(/toAnchor\.side/)
  })

  it('preserves new fromAnchor/toAnchor when deleting and reconnecting the same pair (updateKeptArrow)', () => {
    const board = {
      ...shapes(),
      c1: { id: 'c1', type: 'text', x: 680, y: 180, w: 160, h: 48, props: { content: 'callout' } },
      arr1: {
        id: 'arr1',
        type: 'arrow',
        x: 620,
        y: 180,
        w: 60,
        h: 10,
        props: {
          startBinding: { shapeId: 'c1', anchor: { side: 'w', t: 0.5 } },
          endBinding: { shapeId: 'para', anchor: { side: 'e', t: 0.72 } },
        },
      },
    }
    const out = compileChanges({
      changes: [
        { op: 'delete', ids: ['arr1'] },
        {
          op: 'connect',
          from: 'c1',
          to: 'para',
          routing: 'curved',
          dash: 'dashed',
          fromAnchor: { side: 'w', t: 0.5 },
          toAnchor: { rx: 0.62, ry: 0.72 },
        },
      ],
    }, { shapes: board })

    expect(out.error).toBeUndefined()
    const update = out.operations.find((op) => op.actionType === 'update' && op.params.id === 'arr1')
    expect(update).toBeTruthy()
    expect(update.params.config.endBinding).toEqual({ shapeId: 'para', anchor: { rx: 0.62, ry: 0.72 } })
  })

  it('supports updating toAnchor and fromAnchor with editorial gap directly on an existing arrow', () => {
    const board = {
      ...shapes(),
      c1: { id: 'c1', type: 'text', x: 680, y: 180, w: 160, h: 48, props: { content: 'callout' } },
      arr1: {
        id: 'arr1',
        type: 'arrow',
        x: 620,
        y: 180,
        w: 60,
        h: 10,
        props: {
          startBinding: { shapeId: 'c1', anchor: { side: 'w', t: 0.5 } },
          endBinding: { shapeId: 'para', anchor: { side: 'e', t: 0.72 } },
        },
      },
    }
    const out = compileChanges({
      changes: [{
        op: 'update',
        id: 'arr1',
        fromAnchor: { side: 'w', t: 0.35, gap: 14 },
        toAnchor: { rx: 0.55, ry: 0.75 },
      }],
    }, { shapes: board })
    expect(out.error).toBeUndefined()
    const update = out.operations.find((op) => op.actionType === 'update' && op.params.id === 'arr1')
    expect(update.params.config.startBinding).toEqual({ shapeId: 'c1', anchor: { side: 'w', t: 0.35, gap: 14 } })
    expect(update.params.config.endBinding).toEqual({ shapeId: 'para', anchor: { rx: 0.55, ry: 0.75 } })
  })

  it('infers primitive shape when geo is given without type and keeps overlay: true items on top of an image', () => {
    const board = {
      photo: { id: 'photo', type: 'image', x: 100, y: 100, w: 800, h: 600, props: {} },
    }
    const out = compileChanges({
      changes: [
        { op: 'create', geo: 'pill', label: 'Espen', x: 520, y: 240, w: 120, h: 36, overlay: true },
        { op: 'create', type: 'pill', label: 'Todd', x: 380, y: 240, w: 120, h: 36, overlay: true },
      ],
    }, { shapes: board })
    expect(out.error).toBeUndefined()
    const creates = out.operations.filter((op) => op.actionType === 'create')
    expect(creates).toHaveLength(2)
    expect(creates[0].params.type).toBe('primitive')
    expect(creates[0].params.config.geo).toBe('pill')
    expect(creates[0].params.config.x).toBe(520)
    expect(creates[0].params.config.y).toBe(240)
    expect(out.notes || []).toEqual([])
  })
})
