import { describe, expect, it } from 'vitest'
import {
  CREATE_SHAPE_NOTE_SIZES,
  NOTE_SIZE_DEFAULTS,
  PAPER,
  PLAIN_BOX_SIZE_DEFAULTS,
  noteSizeDefault,
} from './noteSizeDefaults.js'
import { NOTE_SIZE_DEFAULTS as FIT_SIZE_DEFAULTS } from './noteContentFit.js'
import { SIZE_DEFAULTS } from '../../../server/agent-v2/tools/change-board/sizeDefaults.js'

describe('noteSizeDefaults', () => {
  it('keeps the A-paper chain: each size is the next one folded in half (ratio √2)', () => {
    const chain = [PAPER.A6, PAPER.A5, PAPER.A4, PAPER.A3, PAPER.A2]
    for (const sheet of chain) expect(sheet.h / sheet.w).toBeCloseTo(Math.SQRT2, 1)
    for (let i = 0; i < chain.length - 1; i += 1) {
      // The next size's short side is this one's long side.
      expect(chain[i + 1].w).toBe(chain[i].h)
    }
    expect(PAPER.A6).toEqual({ w: 340, h: 480 })
    expect(PAPER.A4).toEqual({ w: 680, h: 960 })
  })

  it('sizes a sticky as a small square and a card as an A6 index card', () => {
    expect(NOTE_SIZE_DEFAULTS.sticky).toEqual({ w: 240, h: 240 })
    expect(NOTE_SIZE_DEFAULTS.card).toEqual(PAPER.A6)
    expect(NOTE_SIZE_DEFAULTS.card.h).toBeGreaterThan(NOTE_SIZE_DEFAULTS.card.w) // portrait
  })

  it('maps Em create_shape note→sticky and card→card', () => {
    expect(CREATE_SHAPE_NOTE_SIZES.note).toEqual(NOTE_SIZE_DEFAULTS.sticky)
    expect(CREATE_SHAPE_NOTE_SIZES.card).toEqual(NOTE_SIZE_DEFAULTS.card)
  })

  it('resolves variant via noteSizeDefault', () => {
    expect(noteSizeDefault('sticky')).toEqual({ w: 240, h: 240 })
    expect(noteSizeDefault('card')).toEqual({ w: 340, h: 480 })
    expect(noteSizeDefault(undefined)).toEqual({ w: 240, h: 240 })
  })

  it('sizes a document as an A4 page and a frame as A2 landscape that holds it', () => {
    expect(PLAIN_BOX_SIZE_DEFAULTS.document).toEqual(PAPER.A4)
    expect(PLAIN_BOX_SIZE_DEFAULTS.frame).toEqual({ w: 1920, h: 1360 })
    const doc = PLAIN_BOX_SIZE_DEFAULTS.document
    const frame = PLAIN_BOX_SIZE_DEFAULTS.frame
    // A document and an A4 landscape sheet fit side by side with room around them.
    expect(frame.w).toBeGreaterThan(doc.w + doc.h + 3 * 40)
    expect(frame.h).toBeGreaterThan(doc.h + 2 * 80)
    expect(PLAIN_BOX_SIZE_DEFAULTS.text).toEqual({ w: 480, h: 48 })
  })

  it("stays in sync with content-fit and Em's SIZE_DEFAULTS (A6-366)", () => {
    expect(FIT_SIZE_DEFAULTS).toEqual(NOTE_SIZE_DEFAULTS)
    expect(SIZE_DEFAULTS.note).toEqual(NOTE_SIZE_DEFAULTS.sticky)
    expect(SIZE_DEFAULTS.card).toEqual(NOTE_SIZE_DEFAULTS.card)
    // One conceptual object, one size — Em must not diverge from the UI.
    expect(SIZE_DEFAULTS.document).toEqual(PLAIN_BOX_SIZE_DEFAULTS.document)
    expect(SIZE_DEFAULTS.text).toEqual(PLAIN_BOX_SIZE_DEFAULTS.text)
    expect(SIZE_DEFAULTS.frame).toEqual(PLAIN_BOX_SIZE_DEFAULTS.frame)
  })
})
