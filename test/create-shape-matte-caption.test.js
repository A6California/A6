import { describe, expect, it } from 'vitest'
import { buildShapeFromConfig } from '../src/services/canvas-actions/createShape.js'

describe('image create props', () => {
  it('keeps a matte caption, so a reference why line stays under its picture', () => {
    const shape = buildShapeFromConfig('image', {
      src: 'a6-asset://x', alt: 'Safe fit', fit: 'cover', matteFrame: true, matteCaption: 'Safe fit — the page names paper.',
    })
    expect(shape.props).toMatchObject({ fit: 'cover', matteFrame: true, matteCaption: 'Safe fit — the page names paper.' })
  })
})
