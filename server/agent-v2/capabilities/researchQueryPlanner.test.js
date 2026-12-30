import { describe, it, expect, vi } from 'vitest'
import {
  buildQueryPlannerPrompt,
  normalizePlannedQueries,
  parseQueryPlanResponse,
  planResearchQueries,
  targetQueryCount,
} from './researchQueryPlanner.js'
import { MAX_SEARCH_QUERY_CHARS } from '../jobs/museJobStore.js'
import { TAVILY_MAX_QUERY_CHARS } from '../fetchers/tavily.js'

function responsesOk(text) {
  return {
    ok: true,
    json: async () => ({
      output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
    }),
  }
}

describe('targetQueryCount', () => {
  it('targets 3 queries for executive_summary and 6 otherwise', () => {
    expect(targetQueryCount('executive_summary')).toBe(3)
    expect(targetQueryCount('deep_dive')).toBe(6)
    expect(targetQueryCount('annotated_bibliography')).toBe(6)
  })
})

describe('normalizePlannedQueries', () => {
  it('accepts strings and role-tagged objects, normalizing unknown roles to gap', () => {
    const out = normalizePlannedQueries([
      'museum membership tier pricing retention renewal rates',
      { query: 'why museum members stop renewing churn survey evidence', role: 'disconfirm' },
      { query: 'subscription retention decoy effect pricing tier comparison', role: 'BENCHMARK' },
      { query: 'pay what you wish museum admission revenue case study', role: 'bogus_role' },
    ])

    expect(out.queries).toEqual([
      'museum membership tier pricing retention renewal rates',
      'why museum members stop renewing churn survey evidence',
      'subscription retention decoy effect pricing tier comparison',
      'pay what you wish museum admission revenue case study',
    ])
    expect(out.entries.map((e) => e.role)).toEqual(['gap', 'disconfirm', 'benchmark', 'gap'])
  })

  it('drops blanks, URLs, invalid entries, and case-insensitive duplicates, and clamps length', () => {
    const longQuery = 'organizational coordination overhead async documentation decision rights '.repeat(8)
    const out = normalizePlannedQueries([
      '  ',
      null,
      42,
      'https://example.com/report',
      'see http://example.com for details',
      'museum membership retention renewal rates',
      'Museum Membership Retention Renewal Rates',
      longQuery,
    ])

    expect(out.queries).toHaveLength(2)
    expect(out.queries[0]).toBe('museum membership retention renewal rates')
    expect(out.queries[1].length).toBeLessThanOrEqual(MAX_SEARCH_QUERY_CHARS)
    expect(out.queries[1].length).toBeLessThan(TAVILY_MAX_QUERY_CHARS)
  })

  it('caps the result at max', () => {
    const raw = Array.from({ length: 10 }, (_, i) => `distinct research angle number ${i} domain`)
    expect(normalizePlannedQueries(raw).queries).toHaveLength(6)
    expect(normalizePlannedQueries(raw, { max: 3 }).queries).toHaveLength(3)
  })
})

describe('buildQueryPlannerPrompt', () => {
  it('includes topic, title, focusAreas, truncated grounding, board sources, and validated rules', () => {
    const prompt = buildQueryPlannerPrompt({
      topic: 'museum membership pricing retention',
      title: 'Museum Membership Pricing',
      outputStyle: 'deep_dive',
      focusAreas: ['renewal churn', 'tiered pricing'],
      userGrounding: { text: `Atlas is our internal board label.\n${'x'.repeat(4000)}` },
      boardSources: [
        { title: 'Prior Membership Study', url: 'https://www.arts.example/study' },
        { title: '', url: 'https://metrics.example/data' },
      ],
    })

    expect(prompt).toContain('Research subject: museum membership pricing retention')
    expect(prompt).toContain('Report title: Museum Membership Pricing')
    expect(prompt).toContain('Requested focus angles: renewal churn; tiered pricing')
    expect(prompt).toContain('Target query count: 6')
    expect(prompt).toContain('Atlas is our internal board label.')
    expect(prompt).toContain('- Prior Membership Study (arts.example)')
    expect(prompt).toContain('- https://metrics.example/data (metrics.example)')
    expect(prompt.length).toBeLessThan(6500)
    expect(prompt).toContain('6–11 specific content words')
    expect(prompt).toContain('disconfirm')
    expect(prompt).toContain('Paraphrase check')
    expect(prompt).toContain('Zero filler')
    expect(prompt).toContain('private project, product, or codename')
  })

  it('omits optional sections when absent', () => {
    const prompt = buildQueryPlannerPrompt({ topic: 'heat pump retrofit costs', title: 'heat pump retrofit costs' })
    expect(prompt).not.toContain('Report title:')
    expect(prompt).not.toContain('Requested focus angles:')
    expect(prompt).not.toContain('Board & memory context')
    expect(prompt).not.toContain('Earlier searches already on this board')
  })
})

describe('parseQueryPlanResponse', () => {
  it('parses valid typed plans and bare string arrays', () => {
    const typed = parseQueryPlanResponse({
      assumptions: ['Annual tiers always boost retention', '', 99],
      queries: [
        { query: 'museum membership tier pricing retention renewal rates', role: 'benchmark' },
        { query: 'why museum members stop renewing churn survey evidence', role: 'disconfirm' },
      ],
    })
    expect(typed).toEqual({
      queries: [
        'museum membership tier pricing retention renewal rates',
        'why museum members stop renewing churn survey evidence',
      ],
      entries: [
        { query: 'museum membership tier pricing retention renewal rates', role: 'benchmark' },
        { query: 'why museum members stop renewing churn survey evidence', role: 'disconfirm' },
      ],
      assumptions: ['Annual tiers always boost retention'],
    })

    const strings = parseQueryPlanResponse({
      queries: ['query alpha domain specific terms', 'query beta critic failure modes'],
    })
    expect(strings?.queries).toHaveLength(2)
    expect(strings?.assumptions).toEqual([])
  })

  it('returns null when fewer than 2 usable queries survive or payload is unrelated', () => {
    expect(parseQueryPlanResponse(null)).toBeNull()
    expect(parseQueryPlanResponse({ html: '<h1>Report</h1>' })).toBeNull()
    expect(parseQueryPlanResponse({ queries: ['only one usable query here'] })).toBeNull()
    expect(parseQueryPlanResponse({ queries: ['https://a.example', 'https://b.example'] })).toBeNull()
  })
})

describe('planResearchQueries', () => {
  it('parses mocked OpenRouter Responses JSON and returns plan metadata', async () => {
    const fetchImpl = vi.fn(async () =>
      responsesOk(
        JSON.stringify({
          assumptions: ['Higher tier price always lowers renewal'],
          queries: [
            { query: 'museum membership tier pricing renewal retention survey', role: 'benchmark' },
            { query: 'why museum members fail to renew churn reasons', role: 'disconfirm' },
            { query: 'cultural institution subscription habit formation repeat visits', role: 'mechanism' },
          ],
        }),
      ),
    )

    const plan = await planResearchQueries({
      topic: 'museum membership pricing',
      outputStyle: 'executive_summary',
      apiKey: 'sk-test',
      model: 'test/planner',
      fetchImpl,
    })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://openrouter.ai/api/v1/responses')
    expect(init.headers.Authorization).toBe('Bearer sk-test')
    expect(JSON.parse(init.body)).toMatchObject({ model: 'test/planner', max_output_tokens: 900 })
    expect(plan).toMatchObject({
      model: 'test/planner',
      assumptions: ['Higher tier price always lowers renewal'],
      queries: [
        'museum membership tier pricing renewal retention survey',
        'why museum members fail to renew churn reasons',
        'cultural institution subscription habit formation repeat visits',
      ],
    })
  })

  it('fails soft to null when key is missing, HTTP fails, network throws, or JSON is invalid/unrelated', async () => {
    const fetchImpl = vi.fn()
    expect(await planResearchQueries({ topic: 'museum membership', apiKey: '', fetchImpl })).toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()

    fetchImpl.mockResolvedValueOnce({ ok: false, status: 500 })
    expect(await planResearchQueries({ topic: 'museum membership', apiKey: 'sk-test', fetchImpl })).toBeNull()

    fetchImpl.mockRejectedValueOnce(new Error('network down'))
    expect(await planResearchQueries({ topic: 'museum membership', apiKey: 'sk-test', fetchImpl })).toBeNull()

    fetchImpl.mockResolvedValueOnce(responsesOk('not valid json'))
    expect(await planResearchQueries({ topic: 'museum membership', apiKey: 'sk-test', fetchImpl })).toBeNull()

    fetchImpl.mockResolvedValueOnce(responsesOk(JSON.stringify({ html: '<h1>Unrelated</h1>' })))
    expect(await planResearchQueries({ topic: 'museum membership', apiKey: 'sk-test', fetchImpl })).toBeNull()
  })
})
