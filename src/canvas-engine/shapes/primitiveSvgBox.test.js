import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PrimitiveShape, primitiveSvgBox } from './PrimitiveShape.jsx'

describe('PrimitiveShape thin SVG geometry clamping', () => {
  beforeAll(() => {
    vi.stubGlobal('React', React)
  })
  afterAll(() => {
    vi.unstubAllGlobals()
  })
  it('clamps inner width, height, and radii to >= 0 when shape is thinner than strokeWidth', () => {
    expect(primitiveSvgBox(200, 1, 1.5, 0)).toEqual({
      svgW: 200,
      svgH: 1,
      sw: 1.5,
      innerW: 198.5,
      innerH: 0,
      rx: 0,
      ry: 0,
    })

    expect(primitiveSvgBox(1, 200, 2, -4)).toEqual({
      svgW: 1,
      svgH: 200,
      sw: 2,
      innerW: 0,
      innerH: 198,
      rx: 0,
      ry: 0,
    })

    expect(primitiveSvgBox(-5, -2, 1.5, 6)).toEqual({
      svgW: 0,
      svgH: 0,
      sw: 1.5,
      innerW: 0,
      innerH: 0,
      rx: 6,
      ry: 6,
    })
  })

  it.each(['rectangle', 'pill', 'ellipse', 'squircle', 'hexagon', 'star'])(
    'never emits negative SVG width, height, rx, or ry for thin %s primitives',
    (geo) => {
      const html = renderToStaticMarkup(
        React.createElement(PrimitiveShape, {
          shape: {
            id: `thin-${geo}`,
            type: 'primitive',
            x: 0,
            y: 0,
            w: 200,
            h: 1,
            props: {
              geo,
              fill: '#1a1a1a',
              stroke: '#1a1a1a',
              strokeWidth: 1.5,
              borderRadius: 0,
            },
          },
        }),
      )

      expect(html).not.toMatch(/\b(?:width|height|rx|ry)="-\d/)
    },
  )
})
