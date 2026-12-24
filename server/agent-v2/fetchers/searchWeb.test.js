import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const webSearchDetailed = vi.fn()
const searchTavily = vi.fn()

vi.mock('../capabilities/research.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, webSearchDetailed: (...a) => webSearchDetailed(...a) }
})
vi.mock('./tavily.js', () => ({ searchTavily: (...a) => searchTavily(...a) }))
const enrichSources = vi.fn()
vi.mock('./sourceMeta.js', () => ({ enrichSources: (...a) => enrichSources(...a) }))

const { searchWeb, _resetSearchWebWarnStateForTests } = await import('./index.js')

const ORIGINAL_TAVILY = process.env.TAVILY_API_KEY

beforeEach(() => {
  webSearchDetailed.mockReset()
  searchTavily.mockReset()
  enrichSources.mockReset()
  delete process.env.TAVILY_API_KEY
  _resetSearchWebWarnStateForTests()
})

afterEach(() => {
  if (ORIGINAL_TAVILY === undefined) delete process.env.TAVILY_API_KEY
  else process.env.TAVILY_API_KEY = ORIGINAL_TAVILY
})

describe('searchWeb — OpenRouter path', () => {
  it('warns once when TAVILY_API_KEY is unset', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    webSearchDetailed.mockResolvedValue({ text: 'hi', sources: [] })

    await searchWeb('q', { apiKey: 'k', extractPoints: false })
    await searchWeb('q2', { apiKey: 'k', extractPoints: false })

    const missing = warn.mock.calls.filter((c) => String(c[0]).includes('TAVILY_API_KEY unset'))
    expect(missing.length).toBe(1)
    expect(missing[0][0]).toContain('engine: exa')
    warn.mockRestore()
  })

  it('surfaces titled sources from plugin annotations even when the prose has no links', async () => {
    // Regression: reports came back well written but with zero citations and an empty
    // Sources list, because only `.text` was read and the annotations were discarded.
    webSearchDetailed.mockResolvedValue({
      text: 'Organizational overload undermines coordination. No links in this prose at all.',
      sources: [
        { title: 'Coordination Failure in Large Orgs', url: 'https://a.example/p', content: 's' },
        { title: 'CSCW Review', url: 'https://b.example/q', content: 's' },
      ],
    })

    const out = await searchWeb('org overload', { apiKey: 'k', extractPoints: false })

    expect(out.results).toEqual([
      { title: 'Coordination Failure in Large Orgs', url: 'https://a.example/p', content: 's' },
      { title: 'CSCW Review', url: 'https://b.example/q', content: 's' },
    ])
    expect(out.sourceUrls).toEqual(['https://a.example/p', 'https://b.example/q'])
    expect(out.provider).toBe('openrouter')
  })

  it('keeps the text each annotated source grounds, so citations can be checked against it', async () => {
    webSearchDetailed.mockResolvedValue({
      text: 'Fitbit Air ships May 26.',
      sources: [{ title: 'Introducing Fitbit Air', url: 'https://blog.google/fitbit-air', content: 'Fitbit Air ships May 26.' }],
    })
    const out = await searchWeb('fitbit air', { apiKey: 'k', extractPoints: false })
    expect(out.results[0].content).toBe('Fitbit Air ships May 26.')
  })

  it('still mines urls from prose for anything the annotations missed', async () => {
    webSearchDetailed.mockResolvedValue({
      text: 'See https://c.example/extra for more.',
      sources: [{ title: 'A', url: 'https://a.example/p', content: '' }],
    })
    const out = await searchWeb('q', { apiKey: 'k', extractPoints: false })
    expect(out.results.map((r) => r.url)).toEqual(['https://a.example/p', 'https://c.example/extra'])
  })

  it('does not duplicate a url present in both annotations and prose', async () => {
    webSearchDetailed.mockResolvedValue({
      text: 'Read https://a.example/p today.',
      sources: [{ title: 'A', url: 'https://a.example/p', content: '' }],
    })
    const out = await searchWeb('q', { apiKey: 'k', extractPoints: false })
    expect(out.results).toHaveLength(1)
    expect(out.results[0].title).toBe('A')
  })

  it('keeps citation URLs when the prose is empty', async () => {
    webSearchDetailed.mockResolvedValue({
      text: '',
      sources: [{ title: 'A story', url: 'https://design-milk.com/a-story', content: '' }],
    })
    const out = await searchWeb('design milk stories', { apiKey: 'k', extractPoints: true })
    expect(out.results).toEqual([{ title: 'A story', url: 'https://design-milk.com/a-story', content: '' }])
    expect(out.sourceUrls).toEqual(['https://design-milk.com/a-story'])
    expect(out.summary).toBe('')
  })

  it('skips the key-point call when extractPoints is false', async () => {
    webSearchDetailed.mockResolvedValue({ text: 'text', sources: [] })
    const out = await searchWeb('q', { apiKey: 'k', extractPoints: false })
    expect(out.summary).toBe('')
  })
})

describe('searchWeb — Tavily path', () => {
  beforeEach(() => {
    process.env.TAVILY_API_KEY = 'tvly-test'
  })

  it('uses Tavily results and builds grounding text from them', async () => {
    searchTavily.mockResolvedValue({
      query: 'q',
      summary: 'An answer.',
      results: [{ title: 'Paper A', url: 'https://a.example/p', content: 'body text' }],
      keyPoints: [],
      sourceUrls: ['https://a.example/p'],
    })

    const out = await searchWeb('q', { apiKey: 'k' })
    expect(out.provider).toBe('tavily')
    expect(out.rawExcerpt).toContain('An answer.')
    expect(out.rawExcerpt).toContain('[Paper A](https://a.example/p)')
    expect(webSearchDetailed).not.toHaveBeenCalled()
  })

  it('records why it fell back when Tavily fails', async () => {
    searchTavily.mockRejectedValue(new Error('Tavily 401: unauthorized'))
    webSearchDetailed.mockResolvedValue({ text: 'fallback text', sources: [] })

    const out = await searchWeb('q', { apiKey: 'k', extractPoints: false })
    expect(out.provider).toBe('openrouter')
    expect(out.providerError).toContain('401')
  })

  it('falls back when Tavily returns no results', async () => {
    searchTavily.mockResolvedValue({ query: 'q', results: [], summary: '' })
    webSearchDetailed.mockResolvedValue({ text: 'fallback text', sources: [] })

    const out = await searchWeb('q', { apiKey: 'k', extractPoints: false })
    expect(out.provider).toBe('openrouter')
    expect(out.providerError).toBe('tavily returned no results')
  })
})

describe('searchWeb — enrich (titles, dates, numbered key points)', () => {
  it('fills in sources on the OpenRouter / OpenAI path, and only when asked', async () => {
    webSearchDetailed.mockResolvedValue({
      text: 'AP: Trump arrived in China.',
      sources: [{ title: '', url: 'https://apnews.com/a?utm_source=openai', content: '' }],
    })
    enrichSources.mockResolvedValue([{ title: 'Trump arrives', url: 'https://apnews.com/a', content: '', published: '2026-11-18' }])

    const plain = await searchWeb('news', { apiKey: 'k', extractPoints: false })
    expect(enrichSources).not.toHaveBeenCalled()
    expect(plain.results[0].url).toBe('https://apnews.com/a?utm_source=openai')

    const out = await searchWeb('news', { apiKey: 'k', extractPoints: false, enrich: true })
    expect(out.results).toEqual([{ title: 'Trump arrives', url: 'https://apnews.com/a', content: '', published: '2026-11-18' }])
    expect(out.sourceUrls).toEqual(['https://apnews.com/a'])
  })

  it('fills in sources on the Tavily path and numbers each key point by its source', async () => {
    process.env.TAVILY_API_KEY = 'tv'
    searchTavily.mockResolvedValue({
      summary: 'ans',
      keyPoints: ['raw a', 'raw b'],
      sourceUrls: ['https://a.example/1', 'https://b.example/2'],
      results: [
        { title: 'A', url: 'https://a.example/1', content: 'First fact.' },
        { title: 'B', url: 'https://b.example/2', content: 'Second fact.' },
      ],
    })
    enrichSources.mockImplementation(async (rows) => rows.map((r, i) => (i === 0 ? { ...r, published: '2026-11-17' } : r)))

    const out = await searchWeb('q', { apiKey: 'k', enrich: true })
    expect(out.provider).toBe('tavily')
    expect(out.results[0].published).toBe('2026-11-17')
    expect(out.keyPoints).toEqual(['First fact. [1]', 'Second fact. [2]'])
  })
})

describe('searchWeb — intent', () => {
  it('sends the search model a brief with today\'s date instead of the bare query', async () => {
    webSearchDetailed.mockResolvedValue({ text: 'x', sources: [{ title: 'A', url: 'https://a.example/1', content: '' }] })
    await searchWeb('today\'s news', { apiKey: 'k', extractPoints: false, intent: { recency: 'day', kind: 'news', now: new Date('2026-11-19T02:26:00Z'), timeZone: 'America/Los_Angeles' } })
    expect(webSearchDetailed.mock.calls[0][0]).toContain('Today is Wednesday, November 18, 2026.')
    await searchWeb('plain', { apiKey: 'k', extractPoints: false })
    expect(webSearchDetailed.mock.calls[1][0]).toBe('plain')
  })

  it('gives Tavily the short query and the intent as its own filters', async () => {
    process.env.TAVILY_API_KEY = 'tv'
    searchTavily.mockResolvedValue({ summary: 'a', keyPoints: [], sourceUrls: ['https://a.example/1'], results: [{ title: 'A', url: 'https://a.example/1', content: 'c' }] })
    await searchWeb('news', { apiKey: 'k', intent: { recency: 'week', kind: 'news' } })
    expect(searchTavily.mock.calls[0][0]).toBe('news')
    expect(searchTavily.mock.calls[0][1].filters).toEqual({ topic: 'news', time_range: 'week' })
  })
})
