import { describe, it, expect, vi, beforeEach } from 'vitest'

const searchWeb = vi.fn()
const synthesizeResearchReportHtml = vi.fn()
const composeResearchReport = vi.fn()
const isComposerEnabled = vi.fn(() => true)
const planResearchQueries = vi.fn()

vi.mock('../fetchers/index.js', () => ({ searchWeb: (...a) => searchWeb(...a) }))

vi.mock('../capabilities/researchComposer.js', () => ({
  composeResearchReport: (...a) => composeResearchReport(...a),
  isComposerEnabled: (...a) => isComposerEnabled(...a),
}))

vi.mock('../capabilities/researchQueryPlanner.js', () => ({
  planResearchQueries: (...a) => planResearchQueries(...a),
}))

vi.mock('../capabilities/research.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    synthesizeResearchReportHtml: (...a) => synthesizeResearchReportHtml(...a),
  }
})

const { advanceEmJobOneStep } = await import('./museJobStepLogic.js')

function researchJob(overrides = {}) {
  return {
    jobId: 'job_1',
    userId: 'u1',
    surfaceId: 's1',
    jobType: 'research',
    title: 'Test report',
    topic: 'agentic work',
    outputStyle: 'deep_dive',
    sourceCount: 10,
    status: 'queued',
    phase: 'queued',
    researchQueries: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'],
    researchIdx: 0,
    findings: [],
    logs: [],
    canvasQueue: [],
    ...overrides,
  }
}

const okResult = (query) => ({
  query,
  summary: `summary for ${query}`,
  keyPoints: [],
  results: [{ title: `Title ${query}`, url: `https://example.com/${query}`, content: `What ${query} says.` }],
  rawExcerpt: `Long grounding text about ${query}. `.repeat(20),
  provider: 'tavily',
})

beforeEach(() => {
  searchWeb.mockReset()
  synthesizeResearchReportHtml.mockReset()
  composeResearchReport.mockReset()
  isComposerEnabled.mockReset()
  planResearchQueries.mockReset()
  isComposerEnabled.mockReturnValue(true)
  // Default: composer off, so the pre-existing single-pass tests keep exercising that path.
  composeResearchReport.mockRejectedValue(new Error('composer disabled for this test'))
  searchWeb.mockImplementation(async (q) => okResult(q))
  planResearchQueries.mockResolvedValue(null)
})

describe('research job — gather phase', () => {
  it('moves queued → research without searching', async () => {
    const job = researchJob()
    await advanceEmJobOneStep(job, 'key')
    expect(job.phase).toBe('research')
    expect(job.status).toBe('running')
    expect(searchWeb).not.toHaveBeenCalled()
  })

  it('fans out a batch of queries in parallel rather than one per tick', async () => {
    const job = researchJob({ phase: 'research', status: 'running' })
    await advanceEmJobOneStep(job, 'key')

    expect(searchWeb).toHaveBeenCalledTimes(4)
    expect(job.researchIdx).toBe(4)
    expect(job.findings).toHaveLength(4)
  })

  it('completes six queries in two ticks, then advances to synthesis', async () => {
    const job = researchJob({ phase: 'research', status: 'running' })
    await advanceEmJobOneStep(job, 'key')
    await advanceEmJobOneStep(job, 'key')
    expect(job.researchIdx).toBe(6)
    expect(job.findings).toHaveLength(6)

    await advanceEmJobOneStep(job, 'key')
    expect(job.phase).toBe('synthesize')
  })

  it('skips key-point extraction for report styles', async () => {
    const job = researchJob({ phase: 'research', status: 'running' })
    await advanceEmJobOneStep(job, 'key')
    for (const call of searchWeb.mock.calls) {
      expect(call[1].extractPoints).toBe(false)
    }
  })

  it('still extracts key points in quick mode', async () => {
    const job = researchJob({ phase: 'research', status: 'running', outputStyle: 'quick' })
    await advanceEmJobOneStep(job, 'key')
    expect(searchWeb.mock.calls[0][1].extractPoints).toBe(true)
  })

  it('keeps structured sources, with the text each supplied, on each finding', async () => {
    const job = researchJob({ phase: 'research', status: 'running' })
    await advanceEmJobOneStep(job, 'key')
    expect(job.findings[0].sources).toEqual([
      { title: 'Title q1', url: 'https://example.com/q1', content: 'What q1 says.' },
    ])
  })

  it('records a failed search and carries on with the rest of the batch', async () => {
    searchWeb.mockImplementation(async (q) => {
      if (q === 'q2') throw new Error('upstream 503')
      return okResult(q)
    })
    const job = researchJob({ phase: 'research', status: 'running' })
    await advanceEmJobOneStep(job, 'key')

    expect(job.findings).toHaveLength(4)
    const failed = job.findings.find((f) => f.query === 'q2')
    // The deadline wrapper appends the query so a failure is diagnosable from the job log.
    expect(failed.error).toBe('upstream 503 (query: q2)')
    expect(failed.rawExcerpt).toBe('')
    expect(job.findings.filter((f) => f.rawExcerpt).length).toBe(3)
    expect(job.researchIdx).toBe(4)
  })
})

describe('research job — synthesis phase', () => {
  const gathered = (overrides = {}) =>
    researchJob({
      phase: 'synthesize',
      status: 'running',
      researchIdx: 6,
      findings: [
        {
          query: 'q1',
          oneLiner: 'x',
          sources: [{ title: 'Paper', url: 'https://a.example/p', content: 'Paper text.' }],
          rawExcerpt: 'Grounding text. '.repeat(40),
        },
      ],
      ...overrides,
    })

  it('produces a single document op and records citation stats', async () => {
    synthesizeResearchReportHtml.mockResolvedValue({
      html: '<h1>T</h1><p>Body<sup class="a6-cite">1</sup></p><ol class="a6-sources"><li id="src-1">Paper</li></ol>',
      sources: [{ n: 1, title: 'Paper', url: 'https://a.example/p', publisher: 'a.example' }],
      citations: { resolved: 1, dropped: 0, sourceCount: 1, valid: true, dangling: [] },
    })

    const job = gathered()
    await advanceEmJobOneStep(job, 'key')

    expect(job.status).toBe('done')
    expect(job.canvasQueue).toHaveLength(1)
    expect(job.canvasQueue[0].params.type).toBe('document')
    expect(job.meta.citations).toMatchObject({ resolved: 1, dropped: 0, valid: true })
  })

  it('adds sources earlier searches on the board found after the fresh ones', async () => {
    synthesizeResearchReportHtml.mockResolvedValue({
      html: '<h1>T</h1><p>x</p>',
      sources: [],
      citations: { resolved: 0, dropped: 0, sourceCount: 0, valid: true, dangling: [] },
    })
    const job = gathered({
      boardSources: [
        { title: 'Paper', url: 'https://a.example/p', content: 'dup' },
        { title: 'Earlier', url: 'https://e.example/x', content: 'Earlier text.' },
      ],
    })
    await advanceEmJobOneStep(job, 'key')
    expect(synthesizeResearchReportHtml.mock.calls[0][0].structuredSources).toEqual([
      { title: 'Paper', url: 'https://a.example/p', content: 'Paper text.' },
      { title: 'Earlier', url: 'https://e.example/x', content: 'Earlier text.' },
    ])
  })

  it('passes structured sources into synthesis', async () => {
    synthesizeResearchReportHtml.mockResolvedValue({
      html: '<h1>T</h1><p>x</p>',
      sources: [],
      citations: { resolved: 0, dropped: 0, sourceCount: 0, valid: true, dangling: [] },
    })
    const job = gathered()
    await advanceEmJobOneStep(job, 'key')

    expect(synthesizeResearchReportHtml).toHaveBeenCalledWith(
      expect.objectContaining({
        structuredSources: [{ title: 'Paper', url: 'https://a.example/p', content: 'Paper text.' }],
      })
    )
  })

  it('passes job.userGrounding into the writer (A6-371)', async () => {
    synthesizeResearchReportHtml.mockResolvedValue({
      html: '<h1>T</h1><p>x</p>',
      sources: [],
      citations: { resolved: 0, dropped: 0, sourceCount: 0, valid: true, dangling: [] },
    })
    const userGrounding = {
      text: 'Atlas is a personal knowledge topology.',
      included: ['focused_canvas'],
      dropped: [],
      chars: 40,
      charBudget: 4000,
      capturedAt: '2026-08-12T00:00:00.000Z',
    }
    const job = gathered({ userGrounding })
    await advanceEmJobOneStep(job, 'key')

    expect(synthesizeResearchReportHtml).toHaveBeenCalledWith(
      expect.objectContaining({ userGrounding })
    )
  })

  it('steps a legacy job without userGrounding without throwing (A6-371)', async () => {
    synthesizeResearchReportHtml.mockResolvedValue({
      html: '<h1>T</h1><p>x</p>',
      sources: [],
      citations: { resolved: 0, dropped: 0, sourceCount: 0, valid: true, dangling: [] },
    })
    const job = gathered()
    expect(job.userGrounding).toBeUndefined()
    await advanceEmJobOneStep(job, 'key')
    expect(job.status).toBe('done')
    expect(synthesizeResearchReportHtml).toHaveBeenCalledWith(
      expect.objectContaining({ userGrounding: null })
    )
  })

  it('logs when citation markers had to be dropped', async () => {
    synthesizeResearchReportHtml.mockResolvedValue({
      html: '<h1>T</h1><p>x</p>',
      sources: [],
      citations: { resolved: 0, dropped: 2, sourceCount: 0, valid: true, dangling: [] },
    })
    const job = gathered()
    await advanceEmJobOneStep(job, 'key')
    expect(job.logs.join(' ')).toContain('Dropped 2 citation marker')
  })
})

describe('research job — refuses to ship an empty report', () => {
  const thinJob = (findings) =>
    researchJob({
      phase: 'synthesize',
      status: 'running',
      researchIdx: 6,
      findings,
    })

  it('fails instead of placing a document when nothing was retrieved', async () => {
    const job = thinJob([
      { query: 'q1 overview key facts and trends', oneLiner: 'q1 overview key facts and trends', sources: [], rawExcerpt: '' },
    ])
    await advanceEmJobOneStep(job, 'key')

    expect(job.status).toBe('failed')
    expect(job.canvasQueue).toEqual([])
    expect(job.error).toMatch(/returned nothing usable/i)
    expect(synthesizeResearchReportHtml).not.toHaveBeenCalled()
  })

  it('never renders the search query as the report body', async () => {
    // Regression: the fallback used findings[0].oneLiner, which falls back to the query —
    // shipping a report whose body was "…under complexity. overview key facts and trends".
    const job = thinJob([
      { query: 'the brief overview key facts and trends', oneLiner: 'the brief overview key facts and trends', sources: [], rawExcerpt: '' },
    ])
    await advanceEmJobOneStep(job, 'key')

    const placed = JSON.stringify(job.canvasQueue)
    expect(placed).not.toContain('overview key facts and trends')
  })

  it('reports the underlying search error when there was one', async () => {
    const job = thinJob([
      { query: 'q1', oneLiner: 'q1', sources: [], rawExcerpt: '', error: 'Tavily 400: Query is too long' },
    ])
    await advanceEmJobOneStep(job, 'key')

    expect(job.status).toBe('failed')
    expect(job.error).toContain('Tavily 400')
  })

  it('records grounding diagnostics on the failed job', async () => {
    const job = thinJob([
      { query: 'q1', oneLiner: 'q1', sources: [], rawExcerpt: '', provider: 'openrouter', providerError: 'tavily returned no results' },
    ])
    await advanceEmJobOneStep(job, 'key')

    expect(job.meta.grounding).toMatchObject({
      chars: 0,
      queries: 1,
      withText: 0,
      providers: ['openrouter'],
      providerErrors: ['tavily returned no results'],
    })
  })

  it('proceeds normally once there is enough retrieved text', async () => {
    synthesizeResearchReportHtml.mockResolvedValue({
      html: '<h1>T</h1><p>Real body.</p>',
      sources: [],
      citations: { resolved: 0, dropped: 0, sourceCount: 0, valid: true, dangling: [] },
    })
    const job = thinJob([
      { query: 'q1', oneLiner: 'x', sources: [], rawExcerpt: 'Substantive retrieved text. '.repeat(40) },
    ])
    await advanceEmJobOneStep(job, 'key')

    expect(job.status).toBe('done')
    expect(job.canvasQueue).toHaveLength(1)
  })

  it('fails cleanly when synthesis itself blows up', async () => {
    synthesizeResearchReportHtml.mockRejectedValue(new Error('writer model 500'))
    const job = thinJob([
      { query: 'q1', oneLiner: 'x', sources: [], rawExcerpt: 'Substantive retrieved text. '.repeat(40) },
    ])
    await advanceEmJobOneStep(job, 'key')

    // Falls through to the section planner, which has no mocked network → also fails.
    expect(job.status).toBe('failed')
    expect(job.canvasQueue).toEqual([])
    expect(job.error).toMatch(/Could not write the report/i)
  })
})

describe('research job — one slow search cannot hold the batch', () => {
  it('times out a hung search and keeps the rest of the batch', async () => {
    vi.useFakeTimers()
    try {
      searchWeb.mockImplementation(async (q) => {
        if (q === 'q3') return new Promise(() => {}) // never resolves
        return okResult(q)
      })
      const job = researchJob({ phase: 'research', status: 'running' })
      const advancing = advanceEmJobOneStep(job, 'key')
      await vi.advanceTimersByTimeAsync(46_000)
      await advancing

      expect(job.findings).toHaveLength(4)
      const hung = job.findings.find((f) => f.query === 'q3')
      expect(hung.error).toMatch(/timed out after 45s/)
      expect(job.findings.filter((f) => f.rawExcerpt).length).toBe(3)
      expect(job.researchIdx).toBe(4)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('research job — sectioned composition', () => {
  const gatheredJob = () =>
    researchJob({
      phase: 'synthesize',
      status: 'running',
      researchIdx: 6,
      findings: [
        {
          query: 'q1',
          oneLiner: 'x',
          sources: [{ title: 'Paper', url: 'https://a.example/p' }],
          rawExcerpt: 'Grounding text. '.repeat(60),
        },
      ],
    })

  it('uses the composer for deep dives and records composition telemetry', async () => {
    composeResearchReport.mockResolvedValue({
      html: '<h1>T</h1><p>Body</p>',
      sources: [],
      citations: { resolved: 4, dropped: 0, sourceCount: 2, valid: true, dangling: [] },
      style: { negations: 1, negationSamples: [] },
      composition: { mode: 'sectioned', sectionsPlanned: 4, sectionsWritten: 4, sectionFailures: [], writeMs: 42_000 },
    })

    const job = gatheredJob()
    await advanceEmJobOneStep(job, 'key')

    expect(job.status).toBe('done')
    expect(composeResearchReport).toHaveBeenCalled()
    expect(synthesizeResearchReportHtml).not.toHaveBeenCalled()
    expect(job.meta.composition.mode).toBe('sectioned')
    expect(job.meta.style.negations).toBe(1)
    expect(job.logs.join(' ')).toContain('4 sections in parallel')
  })

  it('falls back to the single-pass writer when composition fails', async () => {
    composeResearchReport.mockRejectedValue(new Error('planner unavailable'))
    synthesizeResearchReportHtml.mockResolvedValue({
      html: '<h1>T</h1><p>Single pass body</p>',
      sources: [],
      citations: { resolved: 0, dropped: 0, sourceCount: 0, valid: true, dangling: [] },
      style: { negations: 0, negationSamples: [] },
    })

    const job = gatheredJob()
    await advanceEmJobOneStep(job, 'key')

    expect(job.status).toBe('done')
    expect(synthesizeResearchReportHtml).toHaveBeenCalled()
    expect(job.meta.composition.mode).toBe('single_pass')
    expect(job.canvasQueue).toHaveLength(1)
    expect(job.logs.join(' ')).toContain('writing in one pass instead')
  })

  it('logs which sections failed without failing the job', async () => {
    composeResearchReport.mockResolvedValue({
      html: '<h1>T</h1><p>Body</p>',
      sources: [],
      citations: { resolved: 1, dropped: 0, sourceCount: 1, valid: true, dangling: [] },
      style: { negations: 0, negationSamples: [] },
      composition: {
        mode: 'sectioned',
        sectionsPlanned: 4,
        sectionsWritten: 3,
        sectionFailures: [{ heading: 'Calibrated trust', error: 'timed out' }],
        writeMs: 50_000,
      },
    })

    const job = gatheredJob()
    await advanceEmJobOneStep(job, 'key')

    expect(job.status).toBe('done')
    expect(job.logs.join(' ')).toContain('Calibrated trust')
    expect(job.logs.join(' ')).toContain('timed out')
  })

  it('skips the composer for short output styles', async () => {
    synthesizeResearchReportHtml.mockResolvedValue({
      html: '<h1>T</h1><p>Brief</p>',
      sources: [],
      citations: { resolved: 0, dropped: 0, sourceCount: 0, valid: true, dangling: [] },
      style: { negations: 0, negationSamples: [] },
    })

    const job = gatheredJob()
    job.outputStyle = 'executive_summary'
    await advanceEmJobOneStep(job, 'key')

    expect(composeResearchReport).not.toHaveBeenCalled()
    expect(synthesizeResearchReportHtml).toHaveBeenCalled()
    expect(job.meta.composition.mode).toBe('single_pass')
  })

  it('honours the composer kill switch', async () => {
    isComposerEnabled.mockReturnValue(false)
    synthesizeResearchReportHtml.mockResolvedValue({
      html: '<h1>T</h1><p>Body</p>',
      sources: [],
      citations: { resolved: 0, dropped: 0, sourceCount: 0, valid: true, dangling: [] },
      style: { negations: 0, negationSamples: [] },
    })

    const job = gatheredJob()
    await advanceEmJobOneStep(job, 'key')

    expect(composeResearchReport).not.toHaveBeenCalled()
    expect(synthesizeResearchReportHtml).toHaveBeenCalled()
  })
})

describe('research job — query planning', () => {
  it('plans targeted queries once on the first research tick when researchPlanState is pending', async () => {
    const userGrounding = { text: 'Museum board notes on annual tiers.', included: ['focused_canvas'], dropped: [], chars: 35, charBudget: 4000 }
    const boardSources = [{ title: 'Prior study', url: 'https://arts.example/s', content: 'Notes.' }]
    const entries = [
      { query: 'museum membership tier pricing renewal rates', role: 'benchmark' },
      { query: 'why museum members stop renewing churn survey', role: 'disconfirm' },
    ]
    planResearchQueries.mockResolvedValue({
      queries: entries.map((e) => e.query),
      entries,
      assumptions: ['Annual tiers always retain better'],
      model: 'test/planner',
    })

    const job = researchJob({
      phase: 'research',
      status: 'running',
      researchPlanState: 'pending',
      focusAreas: ['renewal churn'],
      userGrounding,
      boardSources,
    })
    await advanceEmJobOneStep(job, 'sk-plan')

    expect(planResearchQueries).toHaveBeenCalledWith({
      topic: job.topic,
      title: job.title,
      outputStyle: job.outputStyle,
      focusAreas: ['renewal churn'],
      userGrounding,
      boardSources,
      apiKey: 'sk-plan',
    })
    expect(job.researchPlanState).toBe('planned')
    expect(job.researchQueries).toEqual(entries.map((e) => e.query))
    expect(job.meta.queryPlan).toEqual({
      source: 'planner',
      model: 'test/planner',
      queries: entries,
      assumptions: ['Annual tiers always retain better'],
    })
    expect(job.logs).toContain('Planned 2 targeted research queries')
    expect(searchWeb.mock.calls.map((c) => c[0])).toEqual(entries.map((e) => e.query))
  })

  it('falls back cleanly to initial queries when planner returns null', async () => {
    planResearchQueries.mockResolvedValue(null)
    const job = researchJob({ phase: 'research', status: 'running', researchPlanState: 'pending' })
    const initial = [...job.researchQueries]

    await advanceEmJobOneStep(job, 'sk-plan')

    expect(job.researchPlanState).toBe('fallback')
    expect(job.researchQueries).toEqual(initial)
    expect(searchWeb).toHaveBeenCalledTimes(4)
  })

  it('skips planner when queries were already provided or on legacy jobs', async () => {
    const provided = researchJob({ phase: 'research', status: 'running', researchPlanState: 'provided' })
    await advanceEmJobOneStep(provided, 'sk-plan')
    expect(planResearchQueries).not.toHaveBeenCalled()

    const legacy = researchJob({ phase: 'research', status: 'running' })
    await advanceEmJobOneStep(legacy, 'sk-plan')
    expect(planResearchQueries).not.toHaveBeenCalled()
  })
})
