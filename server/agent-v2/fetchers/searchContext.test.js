import { describe, expect, it } from 'vitest'
import { searchContextLines, searchContextMode } from './searchContext.js'
import { buildSearchBrief } from './searchBrief.js'

const ctx = {
  userId: 'local',
  surfaceStore: {
    getFacts: async () => [
      { type: 'preference', content: 'Research on systems thinking' },
      { type: 'reminder', content: 'Call the dentist' },
      { type: 'preference', content: 'Old taste', status: 'archived' },
    ],
  },
  getStoreState: () => ({
    shapes: {
      t: { id: 't', type: 'text', x: 0, y: 0, w: 500, h: 60, props: { content: 'Offsite in Bergen' } },
      n: { id: 'n', type: 'note', x: 0, y: 100, w: 100, h: 100, props: { content: '40 people' } },
    },
  }),
}

describe('searchContextMode', () => {
  it('defaults to nudge and accepts only known modes', () => {
    expect(searchContextMode({})).toBe('nudge')
    expect(searchContextMode({ A6_SEARCH_CONTEXT: 'AUTO' })).toBe('auto')
    expect(searchContextMode({ A6_SEARCH_CONTEXT: 'loud' })).toBe('nudge')
  })
})

describe('searchContextLines', () => {
  it('none adds nothing', async () => {
    expect(await searchContextLines('none', { context: 'x' }, ctx)).toBe('')
  })

  it('nudge passes on only what Em picked, and says the topic wins', async () => {
    expect(await searchContextLines('nudge', {}, ctx)).toBe('')
    const line = await searchContextLines('nudge', { context: 'systems thinking' }, ctx)
    expect(line).toContain('cares about: systems thinking')
    expect(line).toMatch(/Never search outside that topic/)
  })

  it('auto adds saved interests and the board, skipping reminders and archived facts', async () => {
    const lines = await searchContextLines('auto', {}, ctx)
    expect(lines).toContain('Research on systems thinking')
    expect(lines).not.toMatch(/dentist|Old taste/)
    expect(lines).toContain('Offsite in Bergen; 40 people')
    expect(lines).toMatch(/never let it change the topic/)
  })

  it('goes into the brief after the topic', () => {
    const brief = buildSearchBrief('venues', { personContext: 'The person this is for cares about: Bergen offsite.' })
    expect(brief.indexOf('Search the web for: venues')).toBeLessThan(brief.indexOf('Bergen offsite'))
  })
})
