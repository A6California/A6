import { describe, expect, it } from 'vitest'
import { documentTitleFromBlocks } from './documentTitle.js'

describe('documentTitleFromBlocks', () => {
  it('does not cut the first line mid-phrase', () => {
    const title = documentTitleFromBlocks(['Draft intro for the trip: we wanna go to bergen becuase its pretty and has fish. Its gonna be good.'])
    expect(title).toBe('Draft intro for the trip…')
    expect(title).not.toMatch(/\bfor…$/)
  })

  it('does not end on a hanging word', () => {
    expect(documentTitleFromBlocks(['Draft intro for a long weekend away from everything'])).toBe('Draft intro for a long weekend…')
    expect(documentTitleFromBlocks(['Plan the trip to the old harbour and the market'])).toMatch(/…$/)
  })

  it('keeps a short first line whole and a tiny document as it is', () => {
    expect(documentTitleFromBlocks(['Weekend trip to Bergen.', 'Quick planning notes before I book anything.'])).toBe('Weekend trip to Bergen')
    expect(documentTitleFromBlocks(['Hello there'])).toBe('Hello there')
    expect(documentTitleFromBlocks([])).toBe('')
  })
})
