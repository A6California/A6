import { describe, expect, it } from 'vitest'
import { arrowIntersectsViewport } from './viewportCull.js'

const a = { id: 'a', type: 'primitive', x: 3000, y: 2000, w: 160, h: 100 }
const b = { id: 'b', type: 'primitive', x: 3400, y: 2300, w: 160, h: 100 }
const shapes = { a, b }
// What Em's connect used to save: placeholder box at the origin, real ends in the bindings.
const placeholder = {
  id: 'arr', type: 'arrow', x: 0, y: 0, w: 200, h: 100,
  props: { startX: 0, startY: 0, endX: 200, endY: 200, startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' }, routing: 'elbow' },
}
const overShapes = { x: 3000, y: 2000, w: 800, h: 600 }
const overOrigin = { x: -100, y: -100, w: 800, h: 600 }

describe('arrowIntersectsViewport', () => {
  it('keeps a bound arrow with placeholder geometry when its shapes are on screen', () => {
    expect(arrowIntersectsViewport(placeholder, overShapes, 0, shapes)).toBe(true)
  })

  it('culls that arrow at the origin, where nothing of it is drawn', () => {
    expect(arrowIntersectsViewport(placeholder, overOrigin, 0, shapes)).toBe(false)
  })

  it('places an unbound arrow by x/y plus its start, not by x/y alone', () => {
    // Saved after an unbind at x:0 — page ends are (2620,195) → (2440,335).
    const loose = { id: 'l', type: 'arrow', x: 0, y: 0, w: 200, h: 100, props: { startX: 2620, startY: 195, endX: 2440, endY: 335 } }
    expect(arrowIntersectsViewport(loose, { x: 2400, y: 150, w: 400, h: 300 }, 0, {})).toBe(true)
    expect(arrowIntersectsViewport(loose, { x: 0, y: 0, w: 400, h: 300 }, 0, {})).toBe(false)
  })

  it('falls back to the stored ends when a bound shape is gone', () => {
    expect(arrowIntersectsViewport(placeholder, overOrigin, 0, {})).toBe(true)
  })
})
