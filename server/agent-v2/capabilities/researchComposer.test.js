import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  normalizePlan,
  parseJsonObject,
  mapWithConcurrency,
  isComposerEnabled,
  composeResearchReport,
} from './researchComposer.js'

describe('parseJsonObject', () => {
  it('parses a bare object', () => {
    expect(parseJsonObject('{"a":1}')).toEqual({ a: 1 })
  })

  it('strips code fences', () => {
    expect(parseJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 })
  })

  it('ignores prose around the object', () => {
    expect(parseJsonObject('Here you go:\n{"a":1}\nHope that helps')).toEqual({ a: 1 })
  })

  it('throws with the label when there is no object', () => {
    expect(() => parseJsonObject('no json here', 'plan')).toThrow(/No JSON object in plan/)
  })

  it('throws when the object is malformed', () => {
    expect(() => parseJsonObject('{"a":}', 'plan')).toThrow(/Invalid plan JSON/)
  })
})

describe('normalizePlan', () => {
  const valid = {
    title: 'A Title',
    thesis: 'The claim.',
    opening: '<p>Opening.</p>',
    sections: [
      { heading: 'One', brief: 'Argues one.', targetWords: 300, annotation: 'callout' },
      { heading: 'Two', brief: 'Argues two.', targetWords: 400 },
    ],
  }

  it('keeps a well-formed plan', () => {
    const plan = normalizePlan(valid, { title: 'Fallback' })
    expect(plan.sections).toHaveLength(2)
    expect(plan.sections[0].annotation).toBe('callout')
    expect(plan.sections[1].annotation).toBeNull()
  })

  it('drops sections missing a heading or brief', () => {
    const plan = normalizePlan(
      { ...valid, sections: [...valid.sections, { heading: '', brief: 'x' }, { heading: 'y' }] },
      { title: 'T' }
    )
    expect(plan.sections).toHaveLength(2)
  })

  it('caps at six sections', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ heading: `H${i}`, brief: `B${i}` }))
    expect(normalizePlan({ ...valid, sections: many }, { title: 'T' }).sections).toHaveLength(6)
  })

  it('clamps target words into a sane band', () => {
    const plan = normalizePlan(
      { ...valid, sections: [{ heading: 'A', brief: 'b', targetWords: 5000 }, { heading: 'B', brief: 'b', targetWords: 5 }] },
      { title: 'T' }
    )
    expect(plan.sections[0].targetWords).toBe(600)
    expect(plan.sections[1].targetWords).toBe(180)
  })

  it('rejects an unknown annotation kind rather than passing it through to the sanitizer', () => {
    const plan = normalizePlan(
      { ...valid, sections: [{ heading: 'A', brief: 'b', annotation: 'evil-class' }, { heading: 'B', brief: 'b' }] },
      { title: 'T' }
    )
    expect(plan.sections[0].annotation).toBeNull()
  })

  it('throws when fewer than two sections survive — the caller falls back to single-pass', () => {
    expect(() => normalizePlan({ ...valid, sections: [{ heading: 'Only', brief: 'one' }] }, { title: 'T' }))
      .toThrow(/fewer than 2/)
    expect(() => normalizePlan({}, { title: 'T' })).toThrow(/fewer than 2/)
  })

  it('falls back to the supplied title when the planner omits one', () => {
    expect(normalizePlan({ ...valid, title: '' }, { title: 'Fallback' }).title).toBe('Fallback')
  })
})

describe('mapWithConcurrency', () => {
  it('preserves input order regardless of completion order', async () => {
    const out = await mapWithConcurrency([30, 10, 20], 3, async (ms, i) => {
      await new Promise((r) => setTimeout(r, ms))
      return i
    })
    expect(out.map((o) => o.value)).toEqual([0, 1, 2])
  })

  it('never exceeds the concurrency cap', async () => {
    let active = 0
    let peak = 0
    await mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 5))
      active--
    })
    expect(peak).toBeLessThanOrEqual(2)
  })

  it('isolates failures instead of rejecting the batch', async () => {
    const out = await mapWithConcurrency([1, 2, 3], 2, async (n) => {
      if (n === 2) throw new Error('boom')
      return n
    })
    expect(out[0]).toMatchObject({ status: 'fulfilled', value: 1 })
    expect(out[1].status).toBe('rejected')
    expect(out[1].reason.message).toBe('boom')
    expect(out[2]).toMatchObject({ status: 'fulfilled', value: 3 })
  })

  it('handles an empty list', async () => {
    expect(await mapWithConcurrency([], 3, async () => 1)).toEqual([])
  })
})

describe('isComposerEnabled', () => {
  const original = process.env.MUSE_V2_RESEARCH_COMPOSER
  afterEach(() => {
    if (original === undefined) delete process.env.MUSE_V2_RESEARCH_COMPOSER
    else process.env.MUSE_V2_RESEARCH_COMPOSER = original
  })

  it('defaults on', () => {
    delete process.env.MUSE_V2_RESEARCH_COMPOSER
    expect(isComposerEnabled()).toBe(true)
  })

  it('turns off with the env kill switch', () => {
    process.env.MUSE_V2_RESEARCH_COMPOSER = 'off'
    expect(isComposerEnabled()).toBe(false)
    process.env.MUSE_V2_RESEARCH_COMPOSER = 'OFF'
    expect(isComposerEnabled()).toBe(false)
  })
})

// ── End-to-end over a stubbed fetch ───────────────────────────────────────────

// ~360 words per section, so two surviving sections still clear the 600-word body floor.
const SECTION_BODY = 'Sentences of real body text carrying the argument forward. '.repeat(40)

function responsePayload(obj) {
  return {
    ok: true,
    json: async () => ({
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(obj) }] }],
    }),
  }
}

const PLAN = {
  title: 'Composed Report',
  thesis: 'The claim the piece makes.',
  opening: '<p>Opening paragraph that states the argument.</p>',
  sections: [
    { heading: 'First Movement', brief: 'Argues the first thing.', targetWords: 350, annotation: 'callout' },
    { heading: 'Second Movement', brief: 'Argues the second thing.', targetWords: 350 },
    { heading: 'What To Do', brief: 'Translates to practice.', targetWords: 300 },
  ],
}

const composeInput = () => ({
  title: 'Composed Report',
  query: 'the research question',
  rawText: 'Retrieved text about the topic. '.repeat(80),
  apiKey: 'k',
  structuredSources: [
    { title: 'Source One', url: 'https://a.example/1' },
    { title: 'Source Two', url: 'https://b.example/2' },
  ],
  timestamp: Date.parse('2026-07-30T12:00:00Z'),
})

describe('composeResearchReport', () => {
  let calls

  beforeEach(() => {
    calls = []
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body)
      calls.push(body)
      if (body.input.includes('You are the editor planning')) return responsePayload(PLAN)
      const heading = body.input.match(/YOUR SECTION: "([^"]+)"/)?.[1] || 'Section'
      return responsePayload({
        html: `<h2>${heading}</h2><p>${SECTION_BODY}[[1]]</p>`,
      })
    }))
  })

  afterEach(() => vi.unstubAllGlobals())

  it('plans once and writes every section', async () => {
    const out = await composeResearchReport(composeInput())

    expect(out.composition.mode).toBe('sectioned')
    expect(out.composition.sectionsPlanned).toBe(3)
    expect(out.composition.sectionsWritten).toBe(3)
    expect(calls).toHaveLength(4) // 1 plan + 3 sections
  })

  it('assembles h1, dateline, sections and Sources in order', async () => {
    const { html } = await composeResearchReport(composeInput())

    expect(html.indexOf('<h1>')).toBeLessThan(html.indexOf('a6-doc-meta'))
    expect(html.indexOf('a6-doc-meta')).toBeLessThan(html.indexOf('First Movement'))
    expect(html.indexOf('First Movement')).toBeLessThan(html.indexOf('Second Movement'))
    expect(html.indexOf('Second Movement')).toBeLessThan(html.indexOf('What To Do'))
    expect(html.indexOf('What To Do')).toBeLessThan(html.indexOf('a6-sources'))
  })

  it('resolves citations across independently written sections', async () => {
    const out = await composeResearchReport(composeInput())
    expect(out.citations.valid).toBe(true)
    expect(out.citations.resolved).toBe(3) // one per section
    expect(out.citations.dropped).toBe(0)
  })

  it('tells each writer which section is theirs and what the others cover', async () => {
    await composeResearchReport(composeInput())
    const sectionCalls = calls.filter((c) => c.input.includes('YOUR SECTION'))
    for (const c of sectionCalls) {
      expect(c.input).toContain('← YOURS')
      expect(c.input).toContain('First Movement')
      expect(c.input).toContain('Second Movement')
      expect(c.input).toContain('The claim the piece makes.')
    }
  })

  it('only asks the assigned section for an annotation block', async () => {
    await composeResearchReport(composeInput())
    const sectionCalls = calls.filter((c) => c.input.includes('YOUR SECTION'))
    const withCallout = sectionCalls.filter((c) => c.input.includes('exactly one <p class="a6-callout">'))
    expect(withCallout).toHaveLength(1)
    expect(withCallout[0].input).toContain('First Movement')
  })

  it('carries on when one section fails, and records which', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body)
      if (body.input.includes('You are the editor planning')) return responsePayload(PLAN)
      if (body.input.includes('Second Movement"')) return { ok: false, json: async () => ({ error: { message: 'upstream 503' } }) }
      const heading = body.input.match(/YOUR SECTION: "([^"]+)"/)?.[1] || 'Section'
      return responsePayload({ html: `<h2>${heading}</h2><p>${SECTION_BODY}</p>` })
    }))

    const out = await composeResearchReport(composeInput())
    expect(out.composition.sectionsWritten).toBe(2)
    expect(out.composition.sectionFailures).toHaveLength(1)
    expect(out.composition.sectionFailures[0].heading).toBe('Second Movement')
    expect(out.html).toContain('First Movement')
    expect(out.html).not.toContain('Second Movement')
  })

  it('throws when too little survives, so the caller falls back to single-pass', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body)
      if (body.input.includes('You are the editor planning')) return responsePayload(PLAN)
      return responsePayload({ html: '<h2>Thin</h2><p>Barely anything.</p>' })
    }))

    await expect(composeResearchReport(composeInput())).rejects.toThrow(/too thin/)
  })

  it('throws when every section fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body)
      if (body.input.includes('You are the editor planning')) return responsePayload(PLAN)
      throw new Error('network down')
    }))

    await expect(composeResearchReport(composeInput())).rejects.toThrow(/All sections failed/)
  })

  it('throws when the plan itself is unusable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => responsePayload({ sections: [] })))
    await expect(composeResearchReport(composeInput())).rejects.toThrow(/fewer than 2/)
  })

  it('carries the voice rules into both the plan and every section prompt', async () => {
    await composeResearchReport(composeInput())
    for (const c of calls) {
      expect(c.input).toContain('not X, but Y')
    }
  })

  it('reports negation-tic telemetry on the assembled document', async () => {
    const out = await composeResearchReport(composeInput())
    expect(out.style).toHaveProperty('negations')
    expect(typeof out.style.negations).toBe('number')
  })
})
