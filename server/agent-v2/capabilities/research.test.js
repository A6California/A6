import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  escapeHtml,
  decodeBasicHtmlEntities,
  extractUrlsFromText,
  sanitizeResearchHtml,
  repairCommonSynthHtmlArtifacts,
  formatResearchDocument,
  truncateAtWord,
  buildSourceList,
  renderCitationMarkers,
  renderSourcesSection,
  validateCitations,
  assembleResearchReportHtml,
  buildDatelineHtml,
  topicRestatesTitle,
  extractAnnotationSources,
  sourcesFromOpenRouterPayload,
  webSearchDetailed,
  countContrastiveNegations,
  webPlugin,
} from './research.js'

describe('escapeHtml', () => {
  it('escapes ampersand and angle brackets', () => {
    expect(escapeHtml('a & b <c>')).toBe('a &amp; b &lt;c&gt;')
  })

  it('escapes double quotes', () => {
    expect(escapeHtml('say "hi"')).toBe('say &quot;hi&quot;')
  })
})

describe('decodeBasicHtmlEntities', () => {
  it('round-trips escapeHtml for the entities it emits', () => {
    const raw = 'a & b <c> "d"'
    expect(decodeBasicHtmlEntities(escapeHtml(raw))).toBe(raw)
  })
})

describe('extractUrlsFromText', () => {
  it('dedupes and strips trailing punctuation', () => {
    const t = 'See https://example.com/page., and https://example.com/page again.'
    expect(extractUrlsFromText(t)).toEqual(['https://example.com/page'])
  })

  it('respects max', () => {
    const t = 'https://a.com/1 https://b.com/2 https://c.com/3'
    expect(extractUrlsFromText(t, 2)).toHaveLength(2)
  })

  it('ignores non-http(s)', () => {
    expect(extractUrlsFromText('ftp://x.com/y')).toEqual([])
  })
})

describe('repairCommonSynthHtmlArtifacts', () => {
  it('collapses double-escaped ampersand entity', () => {
    const h = '<p>R&amp;amp;D and A&amp;amp;B</p>'
    expect(repairCommonSynthHtmlArtifacts(h)).toBe('<p>R&amp;D and A&amp;B</p>')
  })

  it('fixes visible &amp; in h1 text', () => {
    const h = '<h1>Foo &amp; Bar</h1>'
    expect(repairCommonSynthHtmlArtifacts(h)).toBe('<h1>Foo & Bar</h1>')
  })
})

describe('formatResearchDocument', () => {
  it('omits h1; body starts with summary paragraph', () => {
    const html = formatResearchDocument('My title', 'One line.', ['a'], [])
    expect(html).not.toMatch(/<h1/)
    expect(html).toContain('<p>One line.</p>')
    expect(html).toContain('Key findings')
  })
})

describe('sanitizeResearchHtml', () => {
  it('strips script tags', () => {
    const h = '<p>ok</p><script>alert(1)</script>'
    expect(sanitizeResearchHtml(h, [])).not.toContain('script')
    expect(sanitizeResearchHtml(h, [])).toContain('ok')
  })

  it('drops anchors not in allowlist', () => {
    const allowed = ['https://good.example/a']
    const h = '<a href="https://evil.example">bad</a> <a href="https://good.example/a">good</a>'
    const out = sanitizeResearchHtml(h, allowed)
    expect(out).not.toContain('evil.example')
    expect(out).toContain('good.example')
  })

  it('strips inline event handlers', () => {
    const h = '<p onclick="alert(1)">x</p>'
    expect(sanitizeResearchHtml(h, [])).not.toMatch(/onclick/i)
  })
})

describe('truncateAtWord', () => {
  it('returns short strings untouched', () => {
    expect(truncateAtWord('short', 40)).toBe('short')
  })

  it('cuts on a word boundary, not mid-word', () => {
    // The old .slice(0, 60) produced "…designing review, j" on this exact topic.
    const topic = 'Human agency in the age of agentic work: designing review, judgment and well-being'
    const out = truncateAtWord(topic, 60)
    expect(out.endsWith('…')).toBe(true)
    expect(out).not.toMatch(/\bj…$/)
    expect(out.replace(/…$/, '').split(' ').pop()).toBe('review')
  })

  it('does not leave dangling punctuation before the ellipsis', () => {
    expect(truncateAtWord('alpha beta, gamma delta', 12)).toBe('alpha beta…')
  })
})

describe('buildSourceList', () => {
  it('numbers sources from 1 and dedupes by url', () => {
    const sources = buildSourceList({
      structured: [
        { title: 'Alpha', url: 'https://a.example/1' },
        { title: 'Alpha again', url: 'https://a.example/1' },
        { title: 'Beta', url: 'https://b.example/2' },
      ],
    })
    expect(sources.map((s) => s.n)).toEqual([1, 2])
    expect(sources[0].title).toBe('Alpha')
    expect(sources[1].publisher).toBe('b.example')
  })

  it('mines markdown link titles out of search prose', () => {
    const text = 'See [Automation Bias in Practice](https://journal.example/ab) for detail.'
    const [first] = buildSourceList({ text })
    expect(first.title).toBe('Automation Bias in Practice')
    expect(first.url).toBe('https://journal.example/ab')
  })

  it('upgrades a bare-url entry when a titled mention appears later', () => {
    const sources = buildSourceList({
      structured: [{ title: '', url: 'https://x.example/p' }],
      text: '[Real Title](https://x.example/p)',
    })
    expect(sources).toHaveLength(1)
    expect(sources[0].title).toBe('Real Title')
  })

  it('falls back to publisher then url when no title exists', () => {
    const [first] = buildSourceList({ structured: [{ url: 'https://only.example/x' }] })
    expect(first.title).toBe('only.example')
  })
})

describe('renderCitationMarkers', () => {
  const sources = [
    { n: 1, title: 'A', url: 'https://a.example', publisher: 'a.example' },
    { n: 2, title: 'B', url: 'https://b.example', publisher: 'b.example' },
  ]

  it('converts [[n]] into a clickable superscript marker', () => {
    const out = renderCitationMarkers('<p>Claim.[[1]]</p>', sources)
    expect(out.html).toContain('<sup class="a6-cite">')
    expect(out.html).toContain('href="https://a.example"')
    expect(out.html).toContain('>1</a>')
    expect(out.resolved).toBe(1)
    expect(out.dropped).toBe(0)
  })

  it('gives each marker a hover preview of the source behind it', () => {
    const out = renderCitationMarkers('<p>x[[1]]</p>', sources)
    expect(out.html).toContain('title="A — a.example"')
  })

  it('escapes source metadata in the hover preview', () => {
    const out = renderCitationMarkers('<p>x[[1]]</p>', [
      { n: 1, title: 'Quote " and <script>', url: 'https://a.example', publisher: 'a.example' },
    ])
    expect(out.html).not.toContain('<script>')
    expect(out.html).toContain('&quot;')
  })

  it('supports multi-source markers and dedupes within one token', () => {
    const out = renderCitationMarkers('<p>x[[1, 2, 1]]</p>', sources)
    expect(out.html).toContain('>1</a>')
    expect(out.html).toContain('>2</a>')
    expect(out.html).toContain('a6-cite-sep')
    expect(out.resolved).toBe(2)
  })

  it('drops markers pointing at sources that do not exist', () => {
    const out = renderCitationMarkers('<p>x[[7]]</p>', sources)
    expect(out.html).toBe('<p>x</p>')
    expect(out.dropped).toBe(1)
    expect(out.resolved).toBe(0)
  })

  it('keeps valid numbers and drops invalid ones in the same token', () => {
    const out = renderCitationMarkers('<p>x[[1,9]]</p>', sources)
    expect(out.html).toContain('>1</a>')
    expect(out.html).not.toContain('>9</a>')
    expect(out.dropped).toBe(1)
    expect(out.resolved).toBe(1)
  })
})

describe('renderSourcesSection', () => {
  it('emits an ordered list with src-N ids and links', () => {
    const html = renderSourcesSection([
      { n: 1, title: 'Paper One', url: 'https://a.example/p', publisher: 'a.example' },
    ])
    expect(html).toContain('<ol class="a6-sources">')
    expect(html).toContain('<li id="src-1">')
    expect(html).toContain('href="https://a.example/p"')
    expect(html).toContain('— a.example')
  })

  it('returns empty string when there are no sources', () => {
    expect(renderSourcesSection([])).toBe('')
  })
})

describe('validateCitations', () => {
  it('passes when every marker has a matching source item', () => {
    const html = '<p>x<sup class="a6-cite"><a href="https://a.example">1</a></sup></p><ol><li id="src-1">a</li></ol>'
    expect(validateCitations(html)).toMatchObject({ valid: true, dangling: [], sourceCount: 1 })
  })

  it('flags a marker with no matching source item', () => {
    const html = '<p>x<sup class="a6-cite"><a href="https://b.example">2</a></sup></p><ol><li id="src-1">a</li></ol>'
    const result = validateCitations(html)
    expect(result.valid).toBe(false)
    expect(result.dangling).toEqual([2])
  })

  it('reads numbers out of link markup, not just bare text', () => {
    const html = '<p>x<sup class="a6-cite"><a href="https://a.example" title="t">1</a><span class="a6-cite-sep">,</span><a href="https://b.example">2</a></sup></p><ol><li id="src-1">a</li><li id="src-2">b</li></ol>'
    expect(validateCitations(html).valid).toBe(true)
  })
})

describe('sanitizeResearchHtml — attribute filtering', () => {
  it('keeps allowlisted annotation classes', () => {
    const out = sanitizeResearchHtml('<p class="a6-callout">key</p>', [])
    expect(out).toBe('<p class="a6-callout">key</p>')
  })

  it('strips classes outside the allowlist', () => {
    const out = sanitizeResearchHtml('<p class="evil-hook a6-callout">x</p>', [])
    expect(out).toContain('class="a6-callout"')
    expect(out).not.toContain('evil-hook')
  })

  it('drops class entirely when nothing is allowlisted', () => {
    expect(sanitizeResearchHtml('<p class="whatever">x</p>', [])).toBe('<p>x</p>')
  })

  it('strips inline style attributes', () => {
    const out = sanitizeResearchHtml('<p style="position:fixed;top:0">x</p>', [])
    expect(out).not.toContain('style')
  })

  it('keeps id only in the src-N form', () => {
    expect(sanitizeResearchHtml('<li id="src-3">a</li>', [])).toContain('id="src-3"')
    expect(sanitizeResearchHtml('<li id="anything">a</li>', [])).not.toContain('id=')
  })

  it('preserves the citation superscript markup', () => {
    const out = sanitizeResearchHtml('<p>x<sup class="a6-cite">1,2</sup></p>', [])
    expect(out).toContain('<sup class="a6-cite">1,2</sup>')
  })

  it('keeps the hover title on an allowed citation link', () => {
    const out = sanitizeResearchHtml(
      '<sup class="a6-cite"><a href="https://a.example/p" title="Paper — a.example">1</a></sup>',
      ['https://a.example/p']
    )
    expect(out).toContain('title="Paper — a.example"')
    expect(out).toContain('href="https://a.example/p"')
  })

  it('keeps href when the allowlisted URL has a query string with &', () => {
    const url = 'https://a.example/p?id=1&utm=x'
    const out = sanitizeResearchHtml(
      `<a href="${escapeHtml(url)}">Source</a>`,
      [url]
    )
    expect(out).toContain(`href="${escapeHtml(url)}"`)
    expect(out).toContain('<a ')
    expect(out).not.toBe('Source')
  })
})

describe('assembleResearchReportHtml', () => {
  const sources = [
    { n: 1, title: 'Source One', url: 'https://a.example/1', publisher: 'a.example' },
    { n: 2, title: 'Source Two', url: 'https://b.example/2', publisher: 'b.example' },
  ]

  it('inserts the dateline directly after the h1 and appends Sources', () => {
    const out = assembleResearchReportHtml({
      html: '<h1>Title</h1><p>Body.[[1]]</p>',
      sources,
      topic: 'A topic',
      timestamp: Date.parse('2026-07-28T12:00:00Z'),
    })
    expect(out.html.indexOf('<h1>')).toBeLessThan(out.html.indexOf('a6-doc-meta'))
    expect(out.html.indexOf('a6-doc-meta')).toBeLessThan(out.html.indexOf('Body.'))
    expect(out.html).toContain('Research by A6')
    expect(out.html).toContain('<li id="src-1">')
  })

  it('produces structurally valid citations', () => {
    const out = assembleResearchReportHtml({
      html: '<h1>T</h1><p>Claim.[[2]]</p>',
      sources,
    })
    expect(out.citations.valid).toBe(true)
    expect(out.citations.resolved).toBe(1)
    expect(out.citations.dropped).toBe(0)
    expect(out.citations.sourceCount).toBe(2)
  })

  it('reports dropped markers rather than rendering a dangling reference', () => {
    const out = assembleResearchReportHtml({
      html: '<h1>T</h1><p>Claim.[[9]]</p>',
      sources,
      timestamp: Date.parse('2026-07-28T12:00:00Z'),
    })
    expect(out.citations.dropped).toBe(1)
    expect(out.citations.valid).toBe(true)
    // The marker is gone entirely — assert on the citation markup, not on the
    // digit, which also appears in dates and urls elsewhere in the document.
    expect(out.html).toContain('<p>Claim.</p>')
    expect(out.html).not.toMatch(/<sup[^>]*>[^<]*9/)
  })

  it('still emits a dateline when the writer omitted the h1', () => {
    const out = assembleResearchReportHtml({ html: '<p>Body.</p>', sources })
    expect(out.html.startsWith('<p class="a6-doc-meta">')).toBe(true)
  })

  it('does not link a url that is not in the source list', () => {
    const out = assembleResearchReportHtml({
      html: '<h1>T</h1><p><a href="https://evil.example">x</a></p>',
      sources,
    })
    expect(out.html).not.toContain('evil.example')
  })

  it('keeps clickable citation and Sources links when the URL contains &', () => {
    const querySources = [
      {
        n: 1,
        title: 'Query Paper',
        url: 'https://scholar.example/abs?id=1&utm=x',
        publisher: 'scholar.example',
      },
    ]
    const out = assembleResearchReportHtml({
      html: '<h1>T</h1><p>Claim.[[1]]</p>',
      sources: querySources,
    })
    const escapedHref = escapeHtml(querySources[0].url)
    expect(out.html).toContain(`href="${escapedHref}"`)
    // Cite marker and Sources entry both keep the anchor — not unwrapped to bare text.
    expect(out.html).toMatch(
      new RegExp(`<sup class="a6-cite"><a href="${escapedHref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>1</a></sup>`)
    )
    expect(out.html).toContain(`<li id="src-1"><a href="${escapedHref}"`)
    expect(out.citations.valid).toBe(true)
  })
})

describe('buildDatelineHtml', () => {
  const ts = Date.parse('2026-07-28T12:00:00Z')

  it('omits the topic when it only restates the headline above it', () => {
    const out = buildDatelineHtml({
      topic: 'Human agency in the age of agentic work: designing review, judgment and well-being',
      title: 'Human Agency in the Age of Agentic Work',
      timestamp: ts,
    })
    expect(out).not.toMatch(/designing review/i)
    expect(out).toContain('Deep Dive')
    expect(out).toContain('Research by A6')
  })

  it('keeps a topic that adds information the headline does not carry', () => {
    const out = buildDatelineHtml({
      topic: 'EU regulatory timeline',
      title: 'Fast Fashion Under Pressure',
      timestamp: ts,
    })
    expect(out).toContain('EU regulatory timeline')
  })

  it('labels the output style', () => {
    expect(buildDatelineHtml({ outputStyle: 'executive_summary', timestamp: ts })).toContain('Executive Summary')
    expect(buildDatelineHtml({ outputStyle: 'annotated_bibliography', timestamp: ts })).toContain('Annotated Bibliography')
  })
})

describe('topicRestatesTitle', () => {
  it('matches across case and punctuation differences', () => {
    expect(topicRestatesTitle('human agency in the age of agentic work — a review', 'Human Agency in the Age of Agentic Work')).toBe(true)
  })

  it('is false for genuinely different strings', () => {
    expect(topicRestatesTitle('EU regulation', 'Fast Fashion')).toBe(false)
  })

  it('is false when either side is empty', () => {
    expect(topicRestatesTitle('', 'Title')).toBe(false)
    expect(topicRestatesTitle('Topic', '')).toBe(false)
  })
})

describe('extractAnnotationSources', () => {
  // The web plugin returns its sources as url_citation annotations alongside the prose, not
  // inside it. Reading only `.text` threw every source away — which is why a well-written
  // report shipped with an empty Sources list and no citations at all.
  it('pulls url, title and content out of url_citation annotations', () => {
    const sources = extractAnnotationSources({
      type: 'output_text',
      text: 'Some prose with no links in it at all.',
      annotations: [
        { type: 'url_citation', url_citation: { url: 'https://a.example/p', title: 'Paper A', content: 'snippet' } },
        { type: 'url_citation', url_citation: { url: 'https://b.example/q', title: 'Paper B' } },
      ],
    })
    expect(sources).toEqual([
      { title: 'Paper A', url: 'https://a.example/p', content: 'snippet' },
      { title: 'Paper B', url: 'https://b.example/q', content: '' },
    ])
  })

  it('keeps the prose span each annotation grounds, merged per url', () => {
    const text = 'Fitbit Air ships May 26. Reviewers found it comfortable. HP shipped laptops.'
    const sources = extractAnnotationSources({
      text,
      annotations: [
        { type: 'url_citation', url: 'https://blog.google/a', title: 'Google', start_index: 0, end_index: 23 },
        { type: 'url_citation', url: 'https://mashable.com/r', title: 'Mashable', start_index: 25, end_index: 55 },
        { type: 'url_citation', url: 'https://blog.google/a', title: 'Google', start_index: 58, end_index: 76 },
      ],
    })
    expect(sources).toEqual([
      { title: 'Google', url: 'https://blog.google/a', content: 'Fitbit Air ships May 26.\nHP shipped laptops.' },
      { title: 'Mashable', url: 'https://mashable.com/r', content: 'Reviewers found it comfortable.' },
    ])
  })

  it('accepts a flattened annotation shape', () => {
    const sources = extractAnnotationSources({
      annotations: [{ type: 'url_citation', url: 'https://a.example', title: 'A' }],
    })
    expect(sources).toEqual([{ title: 'A', url: 'https://a.example', content: '' }])
  })

  it('dedupes repeated citations of the same url', () => {
    const sources = extractAnnotationSources({
      annotations: [
        { type: 'url_citation', url_citation: { url: 'https://a.example', title: 'A' } },
        { type: 'url_citation', url_citation: { url: 'https://a.example', title: 'A again' } },
      ],
    })
    expect(sources).toHaveLength(1)
  })

  it('ignores annotations of other types and malformed entries', () => {
    expect(
      extractAnnotationSources({
        annotations: [{ type: 'file_citation', file_id: 'x' }, { type: 'url_citation' }, null],
      })
    ).toEqual([])
  })

  it('returns empty when there are no annotations', () => {
    expect(extractAnnotationSources({ text: 'x' })).toEqual([])
    expect(extractAnnotationSources(null)).toEqual([])
  })
})

describe('sourcesFromOpenRouterPayload', () => {
  it('reads citations that are not inside the prose', () => {
    const sources = sourcesFromOpenRouterPayload({
      output: [
        {
          type: 'web_search_call',
          action: {
            sources: [{ type: 'url', url: 'https://design-milk.com/a-story', title: 'A story' }],
          },
        },
        {
          type: 'message',
          annotations: [{ type: 'url_citation', url_citation: { url: 'https://b.example/q', title: 'B' } }],
          content: [{ type: 'output_text', text: 'Prose with no links.', annotations: [] }],
        },
      ],
      citations: ['https://c.example/r'],
    })
    expect(sources.map((source) => source.url)).toEqual([
      'https://c.example/r',
      'https://design-milk.com/a-story',
      'https://b.example/q',
    ])
    expect(sources[1]).toMatchObject({ title: 'A story', content: '' })
  })

  it('still reads url_citation annotations on the output text', () => {
    const sources = sourcesFromOpenRouterPayload({
      output: [{
        type: 'message',
        content: [{
          type: 'output_text',
          text: 'No links here.',
          annotations: [{ type: 'url_citation', url_citation: { url: 'https://a.example/p', title: 'Paper A', content: 'snippet' } }],
        }],
      }],
    })
    expect(sources).toEqual([{ title: 'Paper A', url: 'https://a.example/p', content: 'snippet' }])
  })

  it('passes plugin citations through webSearchDetailed', async () => {
    const original = globalThis.fetch
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        output: [
          { type: 'web_search_call', action: { sources: [{ url: 'https://design-milk.com/a-story', title: 'A story' }] } },
          { type: 'message', content: [{ type: 'output_text', text: 'Design Milk published a story.', annotations: [] }] },
        ],
      }),
    })
    try {
      const out = await webSearchDetailed('design milk stories', 'test-key')
      expect(out.text).toBe('Design Milk published a story.')
      expect(out.sources).toEqual([{ title: 'A story', url: 'https://design-milk.com/a-story', content: '' }])
    } finally {
      globalThis.fetch = original
    }
  })
})

describe('countContrastiveNegations', () => {
  // Amanda flagged this tic on a live report. These are the real sentences from it.
  it('catches the "not X, but Y" frame', () => {
    const { count } = countContrastiveNegations(
      '<p>The gap is not a rounding error to be closed by more parameters, but a structural fault line.</p>'
    )
    expect(count).toBe(1)
  })

  it('catches "not one of" framing', () => {
    expect(countContrastiveNegations('<p>The story is not one of simple failure.</p>').count).toBe(1)
  })

  it('catches "not merely X — Y"', () => {
    expect(countContrastiveNegations('<p>This is not merely a productivity problem — it is organizational.</p>').count)
      .toBeGreaterThanOrEqual(1)
  })

  it('catches "is not X, it is Y"', () => {
    expect(countContrastiveNegations('<p>The risk is not model error, it is human deference.</p>').count)
      .toBeGreaterThanOrEqual(1)
  })

  it('counts every instance across a document', () => {
    const html = [
      '<p>It is not a rounding error, but a fault line.</p>',
      '<p>The story is not one of failure.</p>',
      '<p>Plain declarative sentence carrying an argument.</p>',
    ].join('')
    expect(countContrastiveNegations(html).count).toBe(2)
  })

  it('does not fire on ordinary negation', () => {
    const html = [
      '<p>The models do not generalize to novel scenarios.</p>',
      '<p>Researchers disagree about whether scale is sufficient.</p>',
      '<p>Automation bias intensifies under time pressure.</p>',
    ].join('')
    expect(countContrastiveNegations(html).count).toBe(0)
  })

  it('returns samples for review without leaking markup', () => {
    const { samples } = countContrastiveNegations(
      '<p>It is <strong>not</strong> a rounding error, but a fault line.</p>'
    )
    expect(samples.length).toBeGreaterThan(0)
    expect(samples[0]).not.toContain('<')
  })

  it('handles empty input', () => {
    expect(countContrastiveNegations('')).toEqual({ count: 0, samples: [] })
    expect(countContrastiveNegations(null)).toEqual({ count: 0, samples: [] })
  })
})

describe('web plugin engine', () => {
  const ORIGINAL = process.env.MUSE_V2_RESEARCH_SEARCH_ENGINE
  afterEach(() => {
    vi.unstubAllGlobals()
    if (ORIGINAL === undefined) delete process.env.MUSE_V2_RESEARCH_SEARCH_ENGINE
    else process.env.MUSE_V2_RESEARCH_SEARCH_ENGINE = ORIGINAL
  })

  it('defaults to Exa, which returns page text per source', () => {
    delete process.env.MUSE_V2_RESEARCH_SEARCH_ENGINE
    expect(webPlugin(10)).toEqual({ id: 'web', max_results: 10, engine: 'exa' })
  })

  it('can be overridden, and "auto" lets OpenRouter pick', () => {
    process.env.MUSE_V2_RESEARCH_SEARCH_ENGINE = 'native'
    expect(webPlugin(6).engine).toBe('native')
    process.env.MUSE_V2_RESEARCH_SEARCH_ENGINE = 'auto'
    expect(webPlugin(6)).toEqual({ id: 'web', max_results: 6 })
  })

  it('sends the engine and keeps Exa page text through to the writer source list', async () => {
    delete process.env.MUSE_V2_RESEARCH_SEARCH_ENGINE
    const prose = 'Google launched Fitbit Air on May 7. It ships May 26.'
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        output: [{
          type: 'message',
          content: [{
            type: 'output_text',
            text: prose,
            // Shape recorded from a live Exa-engine response (chat/completions-style nesting).
            annotations: [{
              type: 'url_citation',
              url_citation: {
                url: 'https://blog.google/products/fitbit/fitbit-air/',
                title: 'Introducing the all-new Fitbit Air',
                content: '# Introducing the all-new Fitbit Air\n\nMay 07, 2026\n\n...\n\nFitbit Air ships May 26 for $99.99.',
                start_index: 0,
                end_index: 36,
              },
            }],
          }],
        }],
      }),
    }))
    vi.stubGlobal('fetch', fetchMock)

    const { text, sources } = await webSearchDetailed('fitbit air', 'key', { report: true })
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.plugins).toEqual([{ id: 'web', max_results: 10, engine: 'exa' }])
    expect(text).toBe(prose)

    const [source] = buildSourceList({ structured: sources })
    expect(source.url).toBe('https://blog.google/products/fitbit/fitbit-air/')
    expect(source.text).toContain('Fitbit Air ships May 26 for $99.99.')
    expect(source.text).toContain('Google launched Fitbit Air on May 7.')
  })
})
