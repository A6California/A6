import { describe, expect, it } from 'vitest'
import { buildSearchBrief, inferIntent, markOutsideWindow, tavilyFilters, windowStart } from './searchBrief.js'

const NOW = new Date('2026-11-19T02:26:00Z') // 6:26 PM Nov 18 in Los Angeles

describe('buildSearchBrief', () => {
  it('gives a light ask today\'s date, the window and the kind of sources', () => {
    const brief = buildSearchBrief('today\'s news', { recency: 'day', kind: 'news', now: NOW, timeZone: 'America/Los_Angeles' })
    expect(brief).toContain('Today is Wednesday, November 18, 2026.')
    expect(brief).toContain('Search the web for: today\'s news')
    expect(brief).toContain('on or after 2026-11-17')
    expect(brief).toMatch(/news outlets/)
    expect(brief).toMatch(/publication date/)
  })

  it('asks research searches for the papers themselves', () => {
    expect(buildSearchBrief('AI design tools', { kind: 'research', now: NOW })).toMatch(/arXiv, ACM Digital Library/)
  })

  it('ignores a recency or kind it does not know, and a bad time zone', () => {
    const brief = buildSearchBrief('q', { recency: 'decade', kind: 'gossip', now: NOW, timeZone: 'Not/AZone' })
    expect(brief).toContain('Today is Thursday, November 19, 2026.')
    expect(brief).not.toMatch(/Only results/)
  })
})

describe('tavilyFilters', () => {
  it('turns the same intent into Tavily filters', () => {
    expect(tavilyFilters({ recency: 'week', kind: 'news' })).toEqual({ topic: 'news', time_range: 'week' })
    expect(tavilyFilters({ kind: 'research' })).toEqual({})
  })
})

describe('markOutsideWindow', () => {
  it('marks only sources whose own date is older than the window', () => {
    expect(windowStart('week', NOW)).toBe('2026-11-12')
    const out = markOutsideWindow([
      { url: 'a', published: '2026-11-18' },
      { url: 'b', published: '2025-03-01' },
      { url: 'c' },
      { url: 'd', published: '2026-11' },
    ], 'week', NOW)
    expect(out.map((s) => Boolean(s.outsideWindow))).toEqual([false, true, false, false])
    expect(markOutsideWindow([{ url: 'b', published: '2025-03-01' }], '', NOW)[0].outsideWindow).toBeUndefined()
  })
})

describe('inferIntent', () => {
  it('reads intent from a light ask when Em leaves it out', () => {
    expect(inferIntent("catch me up on today's news")).toEqual({ recency: 'day', kind: 'news' })
    expect(inferIntent('anything new in the research papers and design category?')).toEqual({ recency: 'month', kind: 'research' })
    expect(inferIntent('capital of Norway')).toEqual({ recency: '', kind: '' })
    expect(inferIntent('best pizza in New York').recency).toBe('')
  })

  it('lets an explicit argument win', () => {
    expect(inferIntent("today's news", { recency: 'week', kind: 'general' })).toEqual({ recency: 'week', kind: 'general' })
  })
})
