import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../fetchers/index.js', () => ({
  searchWeb: vi.fn(),
}))

const { searchWeb } = await import('../fetchers/index.js')
const { handler, schema } = await import('./webSearch.js')

beforeEach(() => {
  searchWeb.mockReset()
})

describe('web_search', () => {
  it('returns what each source said next to its title and url', async () => {
    searchWeb.mockResolvedValue({
      summary: 'Fitbit Air ships in May.',
      keyPoints: ['Ships May 26'],
      rawExcerpt: 'Fitbit Air ships May 26.',
      provider: 'openrouter',
      results: [
        { title: 'Introducing Fitbit Air', url: 'https://blog.google/fitbit-air', content: 'Fitbit Air ships May 26 for $99.' },
        { title: '', url: 'https://mashable.com/review', content: '' },
      ],
    })
    const out = await handler({ query: 'fitbit air' }, { openRouterApiKey: 'k' })
    expect(out.sources).toEqual([
      { n: 1, title: 'Introducing Fitbit Air', url: 'https://blog.google/fitbit-air', says: 'Fitbit Air ships May 26 for $99.' },
      { n: 2, title: 'https://mashable.com/review', url: 'https://mashable.com/review' },
    ])
  })

  it('saves what it found to the board record when the runtime keeps one', async () => {
    searchWeb.mockResolvedValue({
      summary: 's', keyPoints: [], rawExcerpt: 'x', provider: 'openrouter', engine: 'exa',
      results: [{ title: 'A', url: 'https://a.example/p', content: 'A says this.' }],
    })
    const recordSearch = vi.fn(async () => ({ added: 1, trimmed: 0 }))
    await handler({ query: 'q' }, { openRouterApiKey: 'k', recordSearch })
    expect(recordSearch).toHaveBeenCalledWith({
      query: 'q', provider: 'openrouter', engine: 'exa',
      results: [{ title: 'A', url: 'https://a.example/p', content: 'A says this.' }],
    })
  })

  it('tells the model to credit each claim to the source that said it', () => {
    expect(schema.function.description).toMatch(/`says`/)
    expect(schema.function.description).toMatch(/opinion belongs to the outlet/)
  })
})

describe('web_search result', () => {
  it('gives Em the provider URLs on a normal search', async () => {
    searchWeb.mockResolvedValue({
      summary: 'A studio in Los Angeles.',
      keyPoints: ['Founded in 2006'],
      results: [
        { title: 'About', url: 'https://design-milk.com/about' },
        { title: '', url: '' },
      ],
      sourceUrls: ['https://design-milk.com/about'],
      provider: 'openrouter',
    })
    const out = await handler({ query: 'design milk about' }, { openRouterApiKey: 'test-key' })
    expect(out.sources).toEqual([{ n: 1, title: 'About', url: 'https://design-milk.com/about' }])
    expect(out.sourceUrls).toEqual(['https://design-milk.com/about'])
    expect(out.urlNote).toMatch(/only URLs/)
    expect(out.urlNote).toMatch(/Do not guess/)
  })

  it('refuses a search when they asked for stories from a captured page', async () => {
    const out = await handler(
      { query: 'site:design-milk.com Barbie' },
      { latestUserMessage: 'capture the top two stories', openRouterApiKey: 'test-key' },
    )
    expect(out.code).toBe('STORIES_NOT_SEARCH')
    expect(searchWeb).not.toHaveBeenCalled()
  })

  it('says when the provider returned no URLs', async () => {
    searchWeb.mockResolvedValue({
      summary: 'A studio in Los Angeles.',
      keyPoints: [],
      results: [],
      sourceUrls: [],
      provider: 'openrouter',
    })
    const out = await handler({ query: 'design milk stories' }, { openRouterApiKey: 'test-key' })
    expect(out.sourceUrls).toEqual([])
    expect(out.urlNote).toMatch(/no URLs/)
    expect(out.urlNote).toMatch(/Do not guess/)
  })

  it('keeps citation URLs that arrived only as sourceUrls', async () => {
    searchWeb.mockResolvedValue({
      summary: '',
      keyPoints: [],
      results: [],
      sourceUrls: ['https://design-milk.com/a-story'],
      provider: 'openrouter',
    })
    const out = await handler({ query: 'q', detail: 'extended' }, { openRouterApiKey: 'test-key' })
    expect(out.sourceUrls).toEqual(['https://design-milk.com/a-story'])
    expect(out.researchExcerpt).toBe('')
  })

  it('tells Em to search for facts and to hand visuals to capture', () => {
    const text = schema.function.description
    expect(text).toMatch(/facts, news/)
    expect(text).toMatch(/sourceUrls/)
    expect(text).toMatch(/Never guess/)
    expect(text).toMatch(/capture_page/)
    expect(text).toMatch(/3 to 8/)
    expect(text).toMatch(/source-name cards/)
    expect(text).toMatch(/Capture pages is off/)
  })
})

describe('web_search — citations and dates', () => {
  it('asks searchWeb to fill in titles and dates, and numbers each source with its published date', async () => {
    searchWeb.mockResolvedValue({
      summary: 's', keyPoints: ['Trump arrived in China for APEC. [1]'], provider: 'openrouter',
      results: [
        { title: 'Trump arrives in China', url: 'https://apnews.com/article/1', content: '', published: '2026-11-18' },
        { title: 'Morning briefing', url: 'https://aa.com.tr/x', content: '' },
      ],
    })
    const out = await handler({ query: 'news' }, { openRouterApiKey: 'k' })
    expect(searchWeb.mock.calls[0][1].enrich).toBe(true)
    expect(out.sources).toEqual([
      { n: 1, title: 'Trump arrives in China', url: 'https://apnews.com/article/1', published: '2026-11-18' },
      { n: 2, title: 'Morning briefing', url: 'https://aa.com.tr/x' },
    ])
    expect(out.keyPoints[0]).toMatch(/\[1\]$/)
  })

  it('tells Em what [n] and published mean, and not to call an undated source today\'s news', () => {
    const d = schema.function.description
    expect(d).toMatch(/ending in \[n\] came from source n/)
    expect(d).toMatch(/published/)
    expect(d).toMatch(/no known date/)
  })
})

describe('web_search — what goes out with the query', () => {
  it('passes recency and kind on as the search intent, and marks a source older than the window', async () => {
    searchWeb.mockResolvedValue({
      summary: 's', keyPoints: [], provider: 'openrouter',
      results: [
        { title: 'New', url: 'https://a.example/new', content: '', published: '2026-11-18' },
        { title: 'Old', url: 'https://a.example/old', content: '', published: '2024-05-02' },
      ],
    })
    const clock = () => new Date('2026-11-19T02:26:00Z')
    const out = await handler({ query: 'news', recency: 'day', kind: 'news' }, { openRouterApiKey: 'k', clock, timeZone: 'America/Los_Angeles' })
    expect(searchWeb.mock.calls[0][1].intent).toMatchObject({ recency: 'day', kind: 'news', timeZone: 'America/Los_Angeles' })
    expect(out.sources.map((s) => Boolean(s.outsideWindow))).toEqual([false, true])
  })

  it('offers recency and kind, and asks Em to make a short query specific', () => {
    const props = schema.function.parameters.properties
    expect(props.recency.enum).toEqual(['day', 'week', 'month', 'year'])
    expect(props.kind.enum).toEqual(['news', 'research', 'general'])
    expect(props.query.description).toMatch(/adds today's date itself/)
    expect(schema.function.parameters.required).toEqual(['query'])
  })
})

describe('web_search — who the search is for (nudge, the default)', () => {
  it('offers a context argument and sends what Em picked as a rank-within-topic line', async () => {
    expect(schema.function.parameters.properties.context.description).toMatch(/never change it/)
    searchWeb.mockResolvedValue({ summary: 's', keyPoints: [], provider: 'openrouter', results: [{ title: 'A', url: 'https://a.example/1', content: '' }] })
    await handler({ query: 'design research papers', context: 'systems thinking' }, { openRouterApiKey: 'k' })
    expect(searchWeb.mock.calls[0][1].intent.personContext).toContain('cares about: systems thinking')
    searchWeb.mockClear()
    await handler({ query: 'Fed rates' }, { openRouterApiKey: 'k' })
    expect(searchWeb.mock.calls[0][1].intent.personContext).toBe('')
  })
})
