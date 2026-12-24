import { describe, expect, it } from 'vitest'
import { searchWeb } from '../server/agent-v2/fetchers/index.js'
import { buildSourceList, synthesizeResearchReportHtml } from '../server/agent-v2/capabilities/research.js'

/**
 * Live eval: real search, real writer, then the deterministic citation-support check. Runs only
 * with A6_LIVE_MUSE=1 and an OpenRouter key in env, so it never gates CI.
 * `A6_LIVE_MUSE=1 npm run eval`.
 */

const KEY = process.env.A6_OPENROUTER_API_KEY || process.env.OPENROUTER_API_KEY
const LIVE = Boolean(process.env.A6_LIVE_MUSE) && Boolean(KEY)

describe.skipIf(!LIVE)('research report citations stay with the source that said it (live model)', () => {
  it('search returns per-source text and the writer cites mostly what that text supports', async () => {
    const query = 'Apple Liquid Glass design reception: legibility and accessibility criticism'
    const search = await searchWeb(query, { apiKey: KEY, maxResults: 8, extractPoints: false })
    const sources = buildSourceList({ structured: search.results, text: search.rawExcerpt })
    const withText = sources.filter((s) => s.text)
    console.info(`[eval] provider=${search.provider} sources=${sources.length} withText=${withText.length}`)
    expect(sources.length).toBeGreaterThan(0)

    const report = await synthesizeResearchReportHtml({
      title: 'Liquid Glass reception',
      query,
      rawText: search.rawExcerpt,
      structuredSources: search.results,
      outputStyle: 'executive_summary',
      apiKey: KEY,
    })
    const a = report.citations.attribution
    console.info('[eval] attribution', JSON.stringify({ ...a, changes: a.changes.slice(0, 8) }, null, 2))

    expect(report.citations.valid).toBe(true)
    expect(a.checked + a.unchecked).toBeGreaterThan(0)
    if (a.checked >= 4) {
      // The writer saw each source's text, so most of its citations should hold up as written.
      expect(a.kept / a.checked).toBeGreaterThanOrEqual(0.5)
    }
  }, 240_000)
})
