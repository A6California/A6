import { describe, expect, it } from 'vitest'
import { OPTION_A_FIXTURE_LONG_TAIL, OPTION_A_FIXTURE_NEEDLE } from './optionAMilestone.js'
import {
  BOARD_HONESTY_LINE,
  PORTRAIT_BODY_CHAR_CAP,
  assemblePortraitText,
  formatOpenThreadFromEpisodes,
  normalizePortraitRecord,
  portraitKey,
  portraitSourceOf,
  storedPortraitText,
  truncateAtParagraph,
} from './portrait.js'

describe('portrait helpers', () => {
  it('builds a stable KV key', () => {
    expect(portraitKey('user_1')).toBe('user-portrait:user_1')
  })

  it('normalizes string and object records', () => {
    expect(normalizePortraitRecord('  Hello  ')).toEqual({
      text: 'Hello',
      updatedAt: null,
      source: 'legacy',
    })
    expect(normalizePortraitRecord({ text: 'Saved', updatedAt: 9, source: 'dream' })).toEqual({
      version: 0,
      text: 'Saved',
      updatedAt: 9,
      generatedAt: null,
      source: 'dream',
      revision: 0,
      sourceIds: [],
      sourceCount: 0,
      reason: null,
      diff: null,
    })
    expect(normalizePortraitRecord({ text: '   ' })).toBeNull()
    expect(normalizePortraitRecord(null)).toBeNull()
  })

  it('assembles person context and refuses a surface open thread', () => {
    const text = assemblePortraitText({
      identity: `- Name is Mira\n- ${OPTION_A_FIXTURE_NEEDLE}`,
      openThread: 'Last session you created a sticky titled “CFO opener” that is still on the board.',
    })
    expect(text).toContain(OPTION_A_FIXTURE_NEEDLE)
    expect(text).toContain(BOARD_HONESTY_LINE)
    expect(text).not.toContain('Open thread:')
    expect(text).not.toContain('Last session you created')
    expect(text).not.toContain(OPTION_A_FIXTURE_LONG_TAIL)
    expect(portraitSourceOf({ identity: 'x' })).toBe('assembled')
  })

  it('keeps assembled facts authoritative alongside a stored portrait', () => {
    const text = assemblePortraitText({
      storedPortrait: { text: 'You are working with Espen. Voice: restrained.', source: 'dream' },
      identity: '- A fact that should not appear',
      openThread: 'An old episode that should not appear',
    })
    expect(text).toContain('You are working with Espen')
    expect(text).toContain('A fact that should not appear')
    expect(text.indexOf('A fact that should not appear')).toBeLessThan(text.indexOf('You are working with Espen'))
    expect(text).toContain(BOARD_HONESTY_LINE)
    expect(portraitSourceOf({ storedPortrait: { text: 'x' }, identity: 'y' })).toBe('stored_with_facts')
  })

  it('returns null when there is nothing to say', () => {
    expect(assemblePortraitText({})).toBeNull()
    expect(portraitSourceOf({})).toBe('empty')
    expect(storedPortraitText(null)).toBe('')
  })

  it('takes only the latest episode as the open thread', () => {
    const thread = formatOpenThreadFromEpisodes([
      { summary: OPTION_A_FIXTURE_LONG_TAIL, startedAt: 1 },
      { summary: 'Harbor vs Northwind is the live thread', startedAt: 9 },
    ])
    expect(thread).toBe('Harbor vs Northwind is the live thread')
  })

  it('truncates a long stored portrait at a paragraph', () => {
    const huge = `${'word '.repeat(200)}\n\nkeep this start.\n\n${'tail '.repeat(900)}`
    const text = assemblePortraitText({ storedPortrait: huge })
    expect(text.length).toBeLessThanOrEqual(PORTRAIT_BODY_CHAR_CAP)
    expect(text).toContain('keep this start')
    expect(truncateAtParagraph('short', 10)).toBe('short')
  })
})
