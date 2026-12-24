import { describe, expect, it } from 'vitest'
import { buildSceneGraph } from './sceneContract.js'

describe('scene graph shadow', () => {
  it('shows shadow false on stickies, cards, and documents, and omits the default', () => {
    const scene = buildSceneGraph({
      shapes: {
        on: { id: 'on', type: 'note', x: 0, y: 0, w: 160, h: 160, props: { variant: 'sticky', content: 'On', color: 'yellow' } },
        off: { id: 'off', type: 'note', x: 200, y: 0, w: 160, h: 160, props: { variant: 'sticky', content: 'Off', shadow: false } },
        card: { id: 'card', type: 'note', x: 400, y: 0, w: 280, h: 180, props: { variant: 'card', content: 'Card', shadow: false } },
        doc: { id: 'doc', type: 'document', x: 0, y: 220, w: 200, h: 160, props: { title: 'Doc', content: '', shadow: false } },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    })

    expect(scene.shapes.find((shape) => shape.id === 'on').shadow).toBeUndefined()
    expect(scene.shapes.find((shape) => shape.id === 'off').shadow).toBe(false)
    expect(scene.shapes.find((shape) => shape.id === 'card').shadow).toBe(false)
    expect(scene.shapes.find((shape) => shape.id === 'doc').shadow).toBe(false)
    expect(scene.typeCatalog.find((entry) => entry.type === 'note').keyProps).toContain('shadow')
    expect(scene.typeCatalog.find((entry) => entry.type === 'document').keyProps).toContain('shadow')
  })
})
