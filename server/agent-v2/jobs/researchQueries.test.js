import { describe, it, expect } from 'vitest'
import {
  buildResearchQueries,
  deriveSearchSubject,
  resolveInitialResearchQueries,
  MAX_SEARCH_QUERY_CHARS,
} from './museJobStore.js'
import { clampTavilyQuery, TAVILY_MAX_QUERY_CHARS } from '../fetchers/tavily.js'

// The exact brief that shipped an empty report: the agent passed its whole spec as `topic`,
// buildResearchQueries appended " overview key facts and trends", and every resulting ~730
// char query was rejected by Tavily (hard 400 limit) before falling through to a web plugin
// that could not use it either.
const REAL_BRIEF =
  'The Communication Paradox: designing organizations for an information-rich, communications-poor, problem-overwhelmed world. Develop a rigorous argument that information overload is primarily an organizational design and coordination failure—not merely individual productivity failure. Examine how communication architectures, decision rights, meeting and documentation rituals, team topology, and incentives convert information abundance into fragmentation and reduced collective agency. Analyze AI agents as a possible coordination layer: when they reduce cognitive/coordination load versus amplify noise, surveillance, or diffusion of responsibility. Include contemporary organizational examples and relevant research from organizational theory, coordination science, CSCW, knowledge management, and AI governance. End with practical design principles for organizations that preserve human judgment, shared context, and agency under complexity.'

const REAL_TITLE = 'The Communication Paradox: Organizations Under Information Overload'

describe('deriveSearchSubject', () => {
  it('prefers the noun-phrase title over a long brief', () => {
    expect(deriveSearchSubject(REAL_BRIEF, REAL_TITLE)).toBe(REAL_TITLE)
  })

  it('keeps a short topic as-is', () => {
    expect(deriveSearchSubject('automation bias in design review', '')).toBe('automation bias in design review')
  })

  it('falls back to the opening clause when a long brief has no title', () => {
    const subject = deriveSearchSubject(REAL_BRIEF, '')
    expect(subject).toBe('The Communication Paradox')
    expect(subject.length).toBeLessThan(160)
  })

  it('strips a "Research:" prefix from the title', () => {
    expect(deriveSearchSubject(REAL_BRIEF, 'Research: Edge Computing 2026')).toBe('Edge Computing 2026')
  })

  it('handles an empty topic', () => {
    expect(deriveSearchSubject('', 'A Title')).toBe('A Title')
    expect(deriveSearchSubject('', '')).toBe('')
  })
})

describe('buildResearchQueries', () => {
  it('never emits a query Tavily would reject', () => {
    const queries = buildResearchQueries(REAL_BRIEF, {
      title: REAL_TITLE,
      focusAreas: ['coordination science evidence', 'AI agents as coordination layer'],
    })
    expect(queries.length).toBeGreaterThan(0)
    for (const q of queries) {
      expect(q.length).toBeLessThanOrEqual(MAX_SEARCH_QUERY_CHARS)
      expect(q.length).toBeLessThan(TAVILY_MAX_QUERY_CHARS)
    }
  })

  it('regression: the shipped brief used to produce 700+ char queries', () => {
    const naive = `${REAL_BRIEF} overview key facts and trends`
    expect(naive.length).toBeGreaterThan(TAVILY_MAX_QUERY_CHARS)

    const [first] = buildResearchQueries(REAL_BRIEF, { title: REAL_TITLE })
    expect(first).toBe(`${REAL_TITLE} overview key facts and trends`)
  })

  it('builds searchable queries from the subject plus an intent suffix', () => {
    const queries = buildResearchQueries('edge computing 2026', {})
    expect(queries).toEqual([
      'edge computing 2026 overview key facts and trends',
      'edge computing 2026 evidence data statistics recent',
      'edge computing 2026 implications outlook synthesis',
    ])
  })

  it('uses two queries for an executive summary', () => {
    expect(buildResearchQueries('edge computing', { outputStyle: 'executive_summary' })).toHaveLength(2)
  })

  it('appends focus areas as their own queries, capped at three', () => {
    const queries = buildResearchQueries('edge computing', {
      focusAreas: ['market size', 'regulatory risk', 'key players', 'ignored fourth'],
    })
    expect(queries).toHaveLength(6)
    expect(queries).toContain('edge computing market size')
    expect(queries.some((q) => q.includes('ignored fourth'))).toBe(false)
  })

  it('drops an empty focus area rather than repeating the bare subject', () => {
    const queries = buildResearchQueries('edge computing', { focusAreas: ['', '  '] })
    expect(queries).toHaveLength(3)
  })
})

describe('clampTavilyQuery', () => {
  it('leaves a normal query untouched', () => {
    expect(clampTavilyQuery('automation bias evidence')).toBe('automation bias evidence')
  })

  it('trims an over-long query to the API limit on a word boundary', () => {
    const out = clampTavilyQuery(REAL_BRIEF)
    expect(out.length).toBeLessThanOrEqual(TAVILY_MAX_QUERY_CHARS)
    expect(out.endsWith(' ')).toBe(false)
  })

  it('collapses whitespace', () => {
    expect(clampTavilyQuery('  a   b  ')).toBe('a b')
  })
})

describe('resolveInitialResearchQueries', () => {
  it('uses cleaned explicit queries directly and marks researchPlanState provided', () => {
    const out = resolveInitialResearchQueries({
      topic: 'museum membership pricing',
      queries: [
        '  museum membership tier pricing retention renewal rates  ',
        'Museum Membership Tier Pricing Retention Renewal Rates',
        'https://example.com/skip',
        '   ',
        'why museum members stop renewing churn survey evidence',
      ],
    })

    expect(out.researchPlanState).toBe('provided')
    expect(out.researchQueries).toEqual([
      'museum membership tier pricing retention renewal rates',
      'why museum members stop renewing churn survey evidence',
    ])
    expect(out.researchQueries.join(' ')).not.toContain('overview key facts and trends')
  })

  it('falls back to buildResearchQueries with researchPlanState pending when queries are absent or empty', () => {
    const absent = resolveInitialResearchQueries({ topic: 'edge computing 2026' })
    expect(absent.researchPlanState).toBe('pending')
    expect(absent.researchQueries).toEqual(buildResearchQueries('edge computing 2026', {}))

    const unusable = resolveInitialResearchQueries({ topic: 'edge computing 2026', queries: ['  ', 'https://x.example'] })
    expect(unusable.researchPlanState).toBe('pending')
    expect(unusable.researchQueries).toEqual(buildResearchQueries('edge computing 2026', {}))
  })
})
