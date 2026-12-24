import { describe, expect, it, vi } from 'vitest'
import { cleanSourceUrl, enrichSources, fetchSourceMeta, isPublicHttpUrl, readPageHtml, normalizeDate, readPageMeta, urlDate } from './sourceMeta.js'

function htmlResponse(html, type = 'text/html; charset=utf-8') {
  return { ok: true, status: 200, headers: { get: (k) => (k === 'content-type' ? type : null) }, text: async () => html }
}
function redirectTo(location) {
  return { ok: false, status: 302, headers: { get: (k) => (k === 'location' ? location : null) } }
}
// Every public test host resolves to a public address; nothing touches real DNS.
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }]

describe('cleanSourceUrl', () => {
  it('drops utm tracking from OpenAI results and keeps other params', () => {
    expect(cleanSourceUrl('https://apnews.com/article/abc?utm_source=openai')).toBe('https://apnews.com/article/abc')
    expect(cleanSourceUrl('https://x.com/p?id=3&utm_source=openai')).toBe('https://x.com/p?id=3')
    expect(cleanSourceUrl('https://x.com/p?id=3')).toBe('https://x.com/p?id=3')
  })
})

describe('isPublicHttpUrl', () => {
  it('refuses this machine and the local network', () => {
    for (const url of ['http://localhost:3000/a', 'http://127.0.0.1/a', 'http://192.168.1.4/a', 'http://10.0.0.2/', 'file:///etc/passwd', 'http://printer.local/']) {
      expect(isPublicHttpUrl(url)).toBe(false)
    }
    expect(isPublicHttpUrl('https://apnews.com/article/x')).toBe(true)
  })
})

describe('normalizeDate', () => {
  it('reads the common shapes pages use', () => {
    expect(normalizeDate('2026-11-18T14:03:00Z')).toBe('2026-11-18')
    expect(normalizeDate('2026/11/8')).toBe('2026-11-08')
    expect(normalizeDate('20261118')).toBe('2026-11-18')
    expect(normalizeDate('2026-11')).toBe('2026-11')
    expect(normalizeDate('Wed, 18 Nov 2026 10:00:00 GMT')).toBe('2026-11-18')
    expect(normalizeDate('yesterday')).toBe('')
  })
})

describe('readPageMeta', () => {
  it('reads a news article title and published time', () => {
    const html = `<html><head><title>Trump arrives | AP News</title>
      <meta property="og:title" content="Trump arrives in China for APEC &amp; trade talks">
      <meta property="article:published_time" content="2026-11-18T09:12:00Z"></head>`
    expect(readPageMeta(html)).toEqual({ title: 'Trump arrives in China for APEC & trade talks', published: '2026-11-18' })
  })

  it('reads an academic citation title and date', () => {
    const html = `<meta name="citation_title" content="SpotMe: Setting assistant participation"><meta name="citation_date" content="2026/11/17">`
    expect(readPageMeta(html)).toEqual({ title: 'SpotMe: Setting assistant participation', published: '2026-11-17' })
  })

  it('falls back to JSON-LD, then <time>, then the <title>', () => {
    expect(readPageMeta('<title>A</title><script type="application/ld+json">{"datePublished":"2026-10-02T00:00:00Z"}</script>').published).toBe('2026-10-02')
    expect(readPageMeta('<title>B</title><time datetime="2026-09-30">Sept 30</time>')).toEqual({ title: 'B', published: '2026-09-30' })
  })

  it('takes the month from an arXiv id when the page gives no date', () => {
    expect(readPageMeta('<title>x</title>', 'https://arxiv.org/abs/2611.22431').published).toBe('2026-11')
  })
})

describe('fetchSourceMeta', () => {
  it('never fetches a private host and never throws', async () => {
    const fetchImpl = vi.fn()
    expect(await fetchSourceMeta('http://localhost/x', { fetchImpl, lookup: publicLookup })).toEqual({ title: '', published: '' })
    expect(fetchImpl).not.toHaveBeenCalled()
    const failing = vi.fn(async () => { throw new Error('boom') })
    expect(await fetchSourceMeta('https://a.example/x', { fetchImpl: failing, lookup: publicLookup })).toEqual({ title: '', published: '' })
  })

  it('ignores a page that is not HTML', async () => {
    const fetchImpl = vi.fn(async () => htmlResponse('%PDF', 'application/pdf'))
    expect(await fetchSourceMeta('https://a.example/x.pdf', { fetchImpl, lookup: publicLookup })).toEqual({ title: '', published: '' })
  })
})

describe('enrichSources', () => {
  it('fills a url-only title and a missing date from the page, and cleans the url', async () => {
    const fetchImpl = vi.fn(async () => htmlResponse('<meta property="og:title" content="Real title"><meta property="article:published_time" content="2026-11-18">'))
    const out = await enrichSources([{ title: 'https://apnews.com/article/1?utm_source=openai', url: 'https://apnews.com/article/1?utm_source=openai', content: '' }], { fetchImpl, lookup: publicLookup })
    expect(out).toEqual([{ title: 'Real title', url: 'https://apnews.com/article/1', content: '', published: '2026-11-18' }])
    expect(fetchImpl.mock.calls[0][0]).toBe('https://apnews.com/article/1')
  })

  it('does not fetch a source that already has a title and a date (Tavily news)', async () => {
    const fetchImpl = vi.fn()
    const out = await enrichSources([{ title: 'T', url: 'https://a.example/x', published: 'Wed, 18 Nov 2026 10:00:00 GMT' }], { fetchImpl, lookup: publicLookup })
    expect(out[0].published).toBe('2026-11-18')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('keeps the search title when the page cannot be read, and merges duplicates after cleaning', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false }))
    const out = await enrichSources([
      { title: 'Exa title', url: 'https://a.example/x?utm_source=openai' },
      { title: '', url: 'https://a.example/x' },
    ], { fetchImpl, lookup: publicLookup })
    expect(out).toEqual([{ title: 'Exa title', url: 'https://a.example/x' }])
  })
})

describe('urlDate', () => {
  it('reads a date a news url carries, for pages behind a bot wall', async () => {
    expect(urlDate('https://www.theverge.com/2026/11/18/12345/thing')).toBe('2026-11-18')
    expect(urlDate('https://example.com/news/2026-11-08-story')).toBe('2026-11-08')
    expect(urlDate('https://apnews.com/article/1e3b6161b31196c9716ca02ac8c7720c')).toBe('')
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 403 }))
    expect(await fetchSourceMeta('https://www.theverge.com/2026/11/18/12345/thing', { fetchImpl, lookup: publicLookup })).toEqual({ title: '', published: '2026-11-18' })
  })

  it('reads a page whose title and meta arrive after an early </head> (streamed pages)', async () => {
    const html = '<html><head><meta charset="utf-8"></head><body>' + 'x'.repeat(20000) + '<title>Late title</title><meta property="article:published_time" content="2026-11-18T09:58:31"></body>'
    const fetchImpl = vi.fn(async () => htmlResponse(html))
    expect(await fetchSourceMeta('https://a.example/x', { fetchImpl, lookup: publicLookup })).toEqual({ title: 'Late title', published: '2026-11-18' })
  })
})

describe('fetchSourceMeta — same host check as capture, on every hop', () => {
  it('does not follow a redirect to this machine or the local network', async () => {
    for (const target of ['http://127.0.0.1/admin', 'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data']) {
      const fetchImpl = vi.fn(async (url) => (url === 'https://a.example/x' ? redirectTo(target) : htmlResponse('<title>secret</title>')))
      const out = await fetchSourceMeta('https://a.example/x', { fetchImpl, lookup: publicLookup })
      expect(out.title).toBe('')
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      expect(fetchImpl.mock.calls[0][1].redirect).toBe('manual')
    }
  })

  it('does not request a public-looking name that resolves to a private address, or one that fails to resolve', async () => {
    const fetchImpl = vi.fn()
    await fetchSourceMeta('https://sneaky.example/x', { fetchImpl, lookup: async () => [{ address: '10.0.0.5', family: 4 }] })
    await fetchSourceMeta('https://gone.example/x', { fetchImpl, lookup: async () => { throw new Error('ENOTFOUND') } })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('follows a redirect to another public page', async () => {
    const fetchImpl = vi.fn(async (url) => (url === 'https://a.example/x' ? redirectTo('/final') : htmlResponse('<title>Final</title>')))
    const out = await fetchSourceMeta('https://a.example/x', { fetchImpl, lookup: publicLookup })
    expect(out.title).toBe('Final')
    expect(fetchImpl.mock.calls[1][0]).toBe('https://a.example/final')
  })
})

describe('readPageHtml', () => {
  const page = () => vi.fn(async () => new Response('<a href="https://x.example/">X</a>', { status: 200, headers: { 'content-type': 'text/html' } }))

  it('reads a public page', async () => {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }]
    expect(await readPageHtml('https://list.example/best', { fetchImpl: page(), lookup })).toContain('x.example')
  })

  it('lets loopback through with allowLoopback but still refuses a private address', async () => {
    const loopback = async () => [{ address: '127.0.0.1', family: 4 }]
    const privateNet = async () => [{ address: '192.168.1.1', family: 4 }]
    expect(await readPageHtml('https://list.example/best', { fetchImpl: page(), lookup: loopback, allowLoopback: true })).toContain('x.example')
    const fetchImpl = page()
    expect(await readPageHtml('https://list.example/best', { fetchImpl, lookup: privateNet, allowLoopback: true })).toBe('')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
