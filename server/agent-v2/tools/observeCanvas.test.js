import { describe, expect, it } from 'vitest'
import { hashShapeKey } from './observeCanvas.js'

describe('observe_canvas fingerprint hashing', () => {
  it('produces consistent hashes for identical shapes', () => {
    const shape = { type: 'note', x: 100, y: 200, w: 250, h: 120, props: { content: 'Hello world' } }
    const h1 = hashShapeKey(shape)
    const h2 = hashShapeKey(shape)
    expect(h1).toBe(h2)
    expect(h1).toHaveLength(8)
  })

  it('produces different hashes for moved shapes', () => {
    const base = { type: 'note', x: 100, y: 200, w: 250, h: 120, props: { content: 'Hello' } }
    const moved = { ...base, x: 300 }
    expect(hashShapeKey(base)).not.toBe(hashShapeKey(moved))
  })

  it('produces different hashes for changed content', () => {
    const base = { type: 'note', x: 100, y: 200, w: 250, h: 120, props: { content: 'Original' } }
    const edited = { ...base, props: { content: 'Updated text' } }
    expect(hashShapeKey(base)).not.toBe(hashShapeKey(edited))
  })

  it('produces different hashes for changed label', () => {
    const base = { type: 'primitive', x: 50, y: 50, w: 100, h: 100, props: { geo: 'ellipse', label: 'AB' } }
    const relabeled = { ...base, props: { geo: 'ellipse', label: 'CD' } }
    expect(hashShapeKey(base)).not.toBe(hashShapeKey(relabeled))
  })

  it('produces different hashes for changed visible style', () => {
    const base = { type: 'mindnode', x: 50, y: 50, w: 200, h: 48, props: { content: 'Node', fill: '#ffffff' } }
    const tinted = { ...base, props: { ...base.props, fill: '#dcfce8' } }
    expect(hashShapeKey(base)).not.toBe(hashShapeKey(tinted))
  })

  it('detects color-property changes even when geometry and content match', () => {
    const base = { type: 'note', x: 0, y: 0, w: 150, h: 150, props: { content: 'Note', color: 'yellow' } }
    const recolored = { ...base, props: { ...base.props, color: 'green' } }
    expect(hashShapeKey(base)).not.toBe(hashShapeKey(recolored))
  })

  it('treats missing content/label as empty string consistently', () => {
    const noLabel = { type: 'primitive', x: 0, y: 0, w: 80, h: 80, props: { geo: 'rect' } }
    const emptyLabel = { type: 'primitive', x: 0, y: 0, w: 80, h: 80, props: { geo: 'rect', label: '' } }
    expect(hashShapeKey(noLabel)).toBe(hashShapeKey(emptyLabel))
  })

  it('rounds coordinates so sub-pixel differences do not cause divergence', () => {
    const a = { type: 'note', x: 100.3, y: 200.7, w: 250.1, h: 119.9, props: { content: 'text' } }
    const b = { type: 'note', x: 100, y: 201, w: 250, h: 120, props: { content: 'text' } }
    expect(hashShapeKey(a)).toBe(hashShapeKey(b))
  })

  it('uses title for documents as the label field', () => {
    const doc = { type: 'document', x: 0, y: 0, w: 300, h: 400, props: { title: 'My Document', content: '<p>Long body text...</p>' } }
    const h = hashShapeKey(doc)
    expect(h).toHaveLength(8)
    // Content is picked (it comes before title in the || chain: label || content || title)
    const docDiffContent = { ...doc, props: { title: 'My Document', content: '<p>Different body</p>' } }
    expect(hashShapeKey(doc)).not.toBe(hashShapeKey(docDiffContent))
  })
})

describe('observe_canvas viewportVisibility (A6-219)', () => {
  it('tags on-screen vs off-screen when ctx.viewport is present', async () => {
    const { handler } = await import('./observeCanvas.js')
    const result = await handler({}, {
      viewport: { x: 0, y: 0, width: 1400, height: 900 },
      getStoreState: () => ({
        shapes: {
          a: { id: 'a', type: 'note', x: 120, y: 200, w: 160, h: 120, props: { content: 'RL-VP1' } },
          b: { id: 'b', type: 'note', x: -2200, y: 100, w: 160, h: 120, props: { content: 'RL-OFF-1' } },
        },
        camera: { x: 0, y: 0, zoom: 1 },
        page: { name: 'Home' },
      }),
    })

    expect(result.viewportVisibility.onScreenIds).toContain('a')
    expect(result.viewportVisibility.offScreenIds).toContain('b')
    expect(result.viewportVisibility.shapes.find((s) => s.id === 'a').visibility).toBe('on-screen')
    expect(result.viewportVisibility.shapes.find((s) => s.id === 'b').visibility).toBe('off-screen')
  })
})
