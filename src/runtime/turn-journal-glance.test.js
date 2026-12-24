import { describe, expect, it } from 'vitest'
import { compactGlance } from './turn-journal.js'

describe('compactGlance: the journal line for a turn\'s glances', () => {
  const base = { auto: 0, tool: 0, check: 0, refused: 0, failed: 0, bytes: 0, renderMs: 0, keyIdsUsed: false, imageRoundsSaved: 0 }

  it('a turn whose only picture was an edit receipt still journals it', () => {
    expect(compactGlance({ ...base, receipts: 2, bytes: 900 })).toMatchObject({ receipts: 2, bytes: 900, tool: 0 })
  })

  it('without receipts the line is as before: no receipts field, and null when nothing was drawn', () => {
    expect(compactGlance({ ...base, tool: 1 })).not.toHaveProperty('receipts')
    expect(compactGlance(base)).toBeNull()
  })
})
