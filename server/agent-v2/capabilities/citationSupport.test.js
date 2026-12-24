import { describe, it, expect } from 'vitest'
import { checkCitationSupport, scoreClaimAgainstSource } from './citationSupport.js'
import { assembleResearchReportHtml, buildSourceList, formatSourcesForPrompt } from './research.js'

/**
 * Fixture search results shaped like the report Espen saw: vendor announcements next to the
 * commentary that reviewed them. The writer draft below makes the three mistakes Em found when
 * it re-read its own report.
 */
const SEARCH_RESULTS = [
  {
    title: 'Introducing Fitbit Air',
    url: 'https://blog.google/products/fitbit/fitbit-air/',
    content: 'Fitbit Air is our lightest tracker yet. It will be available in stores starting May 26 for $99.',
  },
  {
    title: 'Fitbit Air review',
    url: 'https://mashable.com/review/fitbit-air',
    content: "Mashable's reviewer called Fitbit Air the most comfortable tracker Google has ever made, but said the battery barely lasts four days.",
  },
  {
    title: 'HP announces OmniBook AI laptops',
    url: 'https://www.hp.com/us-en/newsroom/press-releases/omnibook-ai.html',
    content: 'HP today announced the OmniBook AI lineup with on-device copilots, shipping this summer.',
  },
  {
    title: 'Is the HP OmniBook AI worth it?',
    url: 'https://explainx.ai/blog/hp-omnibook-ai',
    content: 'explainx.ai argues the OmniBook AI copilots feel like a rebrand of existing features and are mostly marketing.',
  },
  {
    title: 'Liquid Glass and legibility',
    url: 'https://www.nngroup.com/articles/liquid-glass/',
    content: 'Liquid Glass transparency reduces text contrast, hurting legibility and accessibility for low-vision users. The transparency slider helps only partly.',
  },
]

const sources = buildSourceList({ structured: SEARCH_RESULTS })

describe('buildSourceList keeps the text each source supplied', () => {
  it('carries content through as source text', () => {
    expect(sources.map((s) => s.n)).toEqual([1, 2, 3, 4, 5])
    expect(sources[0].text).toContain('May 26')
    expect(sources[3].text).toContain('rebrand')
  })

  it('shows the writer what each source says, not only its title', () => {
    const block = formatSourcesForPrompt(sources)
    expect(block).toContain('[2] Fitbit Air review (mashable.com)')
    expect(block).toMatch(/\[2\][^\n]*\n\s+Says: "Mashable's reviewer called Fitbit Air/)
  })
})

describe('checkCitationSupport', () => {
  it('moves a reviewer quote off the vendor blog onto the review that said it', () => {
    const { html, attribution } = checkCitationSupport(
      '<p>Reviewers called Fitbit Air the most comfortable tracker Google has ever made.[[1]]</p>',
      sources,
    )
    expect(html).toContain('[[2]]')
    expect(html).not.toContain('[[1]]')
    expect(attribution.reassigned).toBe(1)
    expect(attribution.changes[0]).toMatchObject({ from: 1, to: 2 })
  })

  it('moves commentary off the press release onto the outlet that wrote it', () => {
    const { html } = checkCitationSupport(
      '<p>The OmniBook AI copilots are mostly a rebrand of existing features.[[3]]</p>',
      sources,
    )
    expect(html).toContain('[[4]]')
    expect(html).not.toContain('[[3]]')
  })

  it('drops a citation whose source gives a different date, and records the conflict', () => {
    const { html, attribution } = checkCitationSupport(
      '<p>Fitbit Air launches May 8.[[1]]</p>',
      sources,
    )
    expect(html).toBe('<p>Fitbit Air launches May 8.</p>')
    expect(attribution.dropped).toBe(1)
    expect(attribution.conflicts).toEqual([
      expect.objectContaining({ n: 1, claimed: 'May 8', source: 'May 26' }),
    ])
  })

  it('keeps a citation the source text supports', () => {
    const { html, attribution } = checkCitationSupport(
      '<p>Fitbit Air reaches stores on May 26 for $99.[[1]]</p>',
      sources,
    )
    expect(html).toContain('[[1]]')
    expect(attribution).toMatchObject({ checked: 1, kept: 1, reassigned: 0, dropped: 0 })
  })

  it('drops a citation when no source text carries the claim', () => {
    const { html, attribution } = checkCitationSupport(
      '<p>Apple calls Liquid Glass an honest material that celebrates clarity.[[5]]</p>',
      sources,
    )
    expect(html).not.toMatch(/\[\[/)
    expect(attribution.dropped).toBe(1)
  })

  it('checks each citation in a multi-source token on its own', () => {
    const { html } = checkCitationSupport(
      '<p>Liquid Glass transparency hurts legibility for low-vision users.[[1,5]]</p>',
      sources,
    )
    expect(html).toContain('[[5]]')
  })

  it('leaves citations alone when the source has no text to check', () => {
    const bare = buildSourceList({ structured: [{ title: 'A', url: 'https://a.example/x' }] })
    const { html, attribution } = checkCitationSupport('<p>Anything at all.[[1]]</p>', bare)
    expect(html).toContain('[[1]]')
    expect(attribution).toMatchObject({ unchecked: 1, checked: 0 })
  })

  it('ties each token to its own clause, not the whole paragraph', () => {
    const { html } = checkCitationSupport(
      '<p>Fitbit Air costs $99.[[1]] Mashable says the battery barely lasts four days.[[1]]</p>',
      sources,
    )
    expect(html).toBe('<p>Fitbit Air costs $99.[[1]] Mashable says the battery barely lasts four days.[[2]]</p>')
  })
})

describe('scoreClaimAgainstSource', () => {
  it('rejects a claim whose numbers the source does not carry', () => {
    expect(scoreClaimAgainstSource('Fitbit Air costs $149 in stores', SEARCH_RESULTS[0].content).supported).toBe(false)
  })

  it('reads day-first dates too', () => {
    const out = scoreClaimAgainstSource('Fitbit Air arrives 8 May', SEARCH_RESULTS[0].content)
    expect(out.conflict).toEqual({ claimed: 'May 8', source: 'May 26' })
  })
})

describe('assembleResearchReportHtml runs the support check before rendering', () => {
  it('renders the corrected footnote and reports the attribution in meta', () => {
    const out = assembleResearchReportHtml({
      html: '<h1>Wearables</h1><p>Reviewers called Fitbit Air the most comfortable tracker Google has ever made.[[1]] It launches May 8.[[1]]</p>',
      sources,
    })
    expect(out.html).toMatch(/made\.<sup class="a6-cite"><a href="https:\/\/mashable\.com\/review\/fitbit-air"/)
    expect(out.html).toContain('It launches May 8.</p>')
    expect(out.citations.attribution).toMatchObject({ reassigned: 1, dropped: 1 })
    expect(out.citations.valid).toBe(true)
  })
})
