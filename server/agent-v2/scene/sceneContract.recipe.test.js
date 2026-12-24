import { describe, expect, it } from 'vitest'
import { buildSceneGraph } from './sceneContract.js'

describe('sceneContract recipe automation', () => {
  it('tags shapes with recipe meta.source in the scene graph', () => {
    const scene = buildSceneGraph({
      shapes: {
        f1: {
          id: 'f1',
          type: 'frame',
          x: 0,
          y: 0,
          w: 400,
          h: 300,
          props: { label: 'Briefing' },
          meta: { source: 'recipe:morning-briefing' },
        },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    })
    expect(scene.shapes[0].automation?.kind).toBe('recipe')
    expect(scene.shapes[0].automation?.recipeId).toBe('morning-briefing')
  })
})
