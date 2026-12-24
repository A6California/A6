import { describe, expect, it } from 'vitest'
import {
  CARD_WIDTH,
  PIN_DRAG_THRESHOLD,
  buildPinMovePatch,
  capturePinAnchor,
  isSamePinAnchor,
  placeCommentCard,
  placePinPreview,
} from './commentPinCardPlacement.js'

const note = { id: 'n1', type: 'note', x: 100, y: 200, w: 200, h: 120, props: { content: 'Budget' } }
const box = { id: 'b1', type: 'primitive', x: 500, y: 120, w: 140, h: 100, props: { geo: 'rectangle' } }

describe('placeCommentCard', () => {
  it('places the card to the right of the pin when there is room', () => {
    const pos = placeCommentCard({ pinLeft: 200, pinTop: 180, viewportW: 1280, viewportH: 800 })
    expect(pos).toEqual({ left: 232, top: 152 })
  })

  it('flips to the left of the pin when near the right viewport edge', () => {
    const pos = placeCommentCard({ pinLeft: 1150, pinTop: 180, viewportW: 1280, viewportH: 800 })
    expect(pos.left).toBe(1150 - CARD_WIDTH - 10)
    expect(pos.top).toBe(152)
  })

  it('clamps vertically inside the viewport when near top or bottom', () => {
    const nearTop = placeCommentCard({ pinLeft: 200, pinTop: 10, viewportW: 1280, viewportH: 800 })
    expect(nearTop.top).toBe(12)
    const nearBottom = placeCommentCard({ pinLeft: 200, pinTop: 790, viewportW: 1280, viewportH: 800, cardH: 300 })
    expect(nearBottom.top).toBe(800 - 300 - 12)
  })
})

describe('pin drag anchor helpers', () => {
  it('uses a non-zero dead zone so small jitters stay clicks', () => {
    expect(PIN_DRAG_THRESHOLD).toBeGreaterThanOrEqual(4)
    expect(PIN_DRAG_THRESHOLD).toBeLessThanOrEqual(8)
  })

  it('attaches to a shape on drop and updates the label', () => {
    const patch = buildPinMovePatch({ x: 145.4, y: 260.6 }, note)
    expect(patch).toEqual({
      shapeId: 'n1',
      dx: 45,
      dy: 61,
      x: 145,
      y: 261,
      label: 'Budget',
    })
  })

  it('falls back to a shape kind word when the target shape has no text', () => {
    const patch = buildPinMovePatch({ x: 540, y: 160 }, box)
    expect(patch.shapeId).toBe('b1')
    expect(patch.label).toBeTruthy()
  })

  it('detaches from any shape when dropped on empty canvas', () => {
    const patch = buildPinMovePatch({ x: 710.2, y: 420.8 }, null)
    expect(patch).toEqual({
      shapeId: null,
      dx: 0,
      dy: 0,
      x: 710,
      y: 421,
      label: '',
    })
  })

  it('captures and compares pin anchor snapshots for undo', () => {
    const before = capturePinAnchor({ shapeId: 'n1', dx: 50, dy: 60, label: 'Budget' }, { x: 150, y: 260 })
    const same = buildPinMovePatch({ x: 150, y: 260 }, note)
    const moved = buildPinMovePatch({ x: 180, y: 260 }, note)
    const detached = buildPinMovePatch({ x: 150, y: 260 }, null)
    expect(isSamePinAnchor(before, same)).toBe(true)
    expect(isSamePinAnchor(before, moved)).toBe(false)
    expect(isSamePinAnchor(before, detached)).toBe(false)
  })
})

describe('placePinPreview', () => {
  const size = { previewW: 286, previewH: 66 }

  it('opens right of the pin when there is room', () => {
    expect(placePinPreview({ pinLeft: 200, pinTop: 300, viewportW: 1080, ...size })).toEqual({ side: 'right', below: false })
  })

  it('flips left when the preview would run past the canvas edge (under the Em panel)', () => {
    expect(placePinPreview({ pinLeft: 820, pinTop: 300, viewportW: 1080, ...size }).side).toBe('left')
  })

  it('stays right when a short preview still fits', () => {
    expect(placePinPreview({ pinLeft: 820, pinTop: 300, viewportW: 1080, previewW: 120, previewH: 40 }).side).toBe('right')
  })

  it('stays right in a canvas too narrow for either side', () => {
    expect(placePinPreview({ pinLeft: 150, pinTop: 300, viewportW: 400, ...size }).side).toBe('right')
  })

  it('opens below the pin when it would run off the top', () => {
    expect(placePinPreview({ pinLeft: 200, pinTop: 40, viewportW: 1080, ...size }).below).toBe(true)
  })
})
