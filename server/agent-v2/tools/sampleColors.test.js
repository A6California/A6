import { describe, expect, it, vi } from 'vitest'
import { handler as sampleColors } from './sampleColors.js'

const sampleState = () => ({
  shapes: {
    'note-1': { id: 'note-1', type: 'note', x: 0, y: 0, w: 180, h: 120, props: { color: '#C6C9ED' } },
    'note-yellow': { id: 'note-yellow', type: 'note', x: 200, y: 0, w: 180, h: 120, props: { color: 'yellow' } },
    'rect-1': { id: 'rect-1', type: 'primitive', x: 0, y: 200, w: 160, h: 80, props: { fill: '#e0e6d2', stroke: '#334155' } },
    'img-1': { id: 'img-1', type: 'image', x: 400, y: 0, w: 600, h: 400, props: { src: 'data:image/png;base64,abc' } },
  },
})

describe('sample_colors', () => {
  it('resolves exact #rrggbb hexes for board shapes without needing a browser round-trip', async () => {
    const out = await sampleColors({ shapeIds: ['note-1', 'note-yellow', 'rect-1'] }, { getStoreState: sampleState })
    expect(out.error).toBeUndefined()
    expect(out.shapes).toEqual([
      { id: 'note-1', type: 'note', fill: '#c6c9ed', contrastText: '#18181b', textColor: '#18181b' },
      { id: 'note-yellow', type: 'note', fill: '#f5ca49', contrastText: '#18181b', textColor: '#18181b' },
      { id: 'rect-1', type: 'primitive', fill: '#e0e6d2', contrastText: '#18181b', stroke: '#334155', textColor: '#18181b' },
    ])
    expect(out.images).toEqual([])
  })

  it('delegates image pixel sampling to clientBridge.sampleColors with regions', async () => {
    const bridgeSpy = vi.fn(async () => ({
      shapes: [],
      images: [{
        id: 'img-1',
        type: 'image',
        regions: [{ label: 'Pixel 10a card', hex: '#c6c9ed', rgb: [198, 201, 237], coverage: 0.92, contrastText: '#1a1a1a' }],
      }],
    }))
    const out = await sampleColors(
      { shapeId: 'img-1', regions: [{ label: 'Pixel 10a card', rx: 0.27, ry: 0.42, rw: 0.17, rh: 0.38 }] },
      { getStoreState: sampleState, clientBridge: { sampleColors: bridgeSpy } },
    )
    expect(bridgeSpy).toHaveBeenCalledTimes(1)
    expect(out.images[0].regions[0].hex).toBe('#c6c9ed')
  })

  it('returns a clear error when shapeIds are missing', async () => {
    const out = await sampleColors({ shapeIds: ['does-not-exist'] }, { getStoreState: sampleState })
    expect(out.error).toMatch(/not found/i)
  })
})
