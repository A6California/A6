import { webSearchDetailed, extractKeyPoints, extractUrlsFromText, webPlugin, truncateAtWord } from '../capabilities/research.js'
import { searchTavily } from './tavily.js'
import { extractWithFirecrawl } from './firecrawl.js'
import { enrichSources } from './sourceMeta.js'
import { buildSearchBrief, tavilyFilters } from './searchBrief.js'

/**
 * Compose grounding text from Tavily's structured results.
 *
 * Tavily gives titled results but no prose blob; the report writer needs something to ground
 * on, so stitch the answer and per-result content into an excerpt shaped like search prose.
 */
function tavilyRawExcerpt(tavily) {
  const parts = []
  if (tavily.summary) parts.push(tavily.summary)
  for (const r of tavily.results || []) {
    if (!r?.url) continue
    parts.push(`[${r.title || r.url}](${r.url})\n${r.content || ''}`.trim())
  }
  return parts.join('\n\n').slice(0, 18_000)
}

/**
 * @param {string} query
 * @param {{ apiKey?: string, maxResults?: number, includeImages?: boolean, extractPoints?: boolean }} [options]
 *   `extractPoints: false` skips the key-point LLM call. Report synthesis reads `rawExcerpt`
 *   directly, so for that path the extra round-trip is pure latency.
 */
/** One warn per cold start so missing-key deploys are obvious in Vercel logs without spam. */
let warnedMissingTavilyKey = false

/** @internal Vitest only — reset the missing-key warn latch. */
export function _resetSearchWebWarnStateForTests() {
  warnedMissingTavilyKey = false
}

/** Tavily's answer, with sources filled in and key points numbered when `enrich`. */
async function tavilyAnswer(tavily, enrich) {
  if (!enrich) return { ...tavily, rawExcerpt: tavilyRawExcerpt(tavily), provider: 'tavily' }
  const results = await enrichSources(tavily.results)
  // Tavily's key points are its results' own text, one per source, so the number is known.
  const keyPoints = results
    .slice(0, 6)
    .map((r, i) => (r.content ? `${truncateAtWord(String(r.content).replace(/\s+/g, ' '), 160)} [${i + 1}]` : ''))
    .filter(Boolean)
  const enriched = { ...tavily, results, keyPoints, sourceUrls: results.map((r) => r.url) }
  return { ...enriched, rawExcerpt: tavilyRawExcerpt(enriched), provider: 'tavily' }
}

/**
 * Prefer the plugin's own url_citation annotations — they carry titles and the text each
 * url grounds. Drop a row with no url. Fall back to URLs mined from the prose only for
 * whatever the annotations missed; those have no text of their own, so their citations
 * cannot be checked.
 */
function collectResults(cited, raw, maxResults) {
  const results = cited
    .map((s) => ({ title: s.title || '', url: s.url, content: s.content || '' }))
    .filter((item) => item.url)
  const seen = new Set(results.map((r) => r.url))
  for (const url of extractUrlsFromText(raw || '', maxResults)) {
    if (!seen.has(url)) {
      seen.add(url)
      results.push({ title: '', url, content: '' })
    }
  }
  return results
}

/**
 * `enrich: true` reads each source page's head for its real title and published date and
 * strips tracking parameters (sourceMeta.js). It also tags each key point with its source
 * number, "… [2]", counting from 1 in `results` order. Any search service, same output.
 */
/**
 * `intent: { recency, kind, now, timeZone }` (searchBrief.js) sends the search model a brief
 * with today's date, the recency window and the kind of sources wanted, and turns the same
 * intent into Tavily's filters. Without it the bare query goes out, as before.
 */
export async function searchWeb(query, { apiKey, maxResults = 8, includeImages = false, extractPoints = true, enrich = false, intent = null } = {}) {
  let providerError = null

  if (process.env.TAVILY_API_KEY) {
    const tavily = await searchTavily(query, { maxResults, includeImages, filters: intent ? tavilyFilters(intent) : {} }).catch((error) => ({ error }))
    if (!tavily?.error && tavily?.results?.length) {
      return tavilyAnswer(tavily, enrich)
    }
    // Falling through to the web plugin is a real degradation — slower, and sources lose
    // their titles. It used to happen silently, which hid a 100% Tavily failure rate behind
    // "the reports are a bit thin".
    providerError = tavily?.error?.message || tavily?.error || 'tavily returned no results'
    console.warn(`[searchWeb] Tavily unavailable, falling back to web plugin: ${providerError}`)
  } else if (!warnedMissingTavilyKey) {
    warnedMissingTavilyKey = true
    // Not a degradation: the OpenRouter web plugin on Exa returns titled direct urls with page
    // text. The warn exists so a missing key on a deploy that expects Tavily is still visible.
    console.warn(
      `[searchWeb] TAVILY_API_KEY unset — using the OpenRouter web plugin (engine: ${webPlugin(0).engine || 'auto'}). ` +
        'Set TAVILY_API_KEY only if you want Tavily instead.'
    )
  }

  if (!apiKey) return { query, results: [], summary: '', keyPoints: [], sourceUrls: [], provider: 'none', providerError }

  return searchViaPlugin(query, { apiKey, maxResults, extractPoints, enrich, intent, providerError })
}

/** The OpenRouter web plugin route (Exa, or OpenAI's search on the ChatGPT plan). */
async function searchViaPlugin(query, { apiKey, maxResults, extractPoints, enrich, intent, providerError }) {
  const { text: raw, sources: annotated } = await webSearchDetailed(intent ? buildSearchBrief(query, intent) : query, apiKey, { report: true, maxResults })
  const cited = Array.isArray(annotated) ? annotated : []
  if (!raw && !cited.length) return { query, results: [], summary: '', keyPoints: [], sourceUrls: [], provider: 'openrouter', providerError }

  const results = collectResults(cited, raw, maxResults)
  const sources = enrich ? await enrichSources(results) : results

  const { oneLiner, keyPoints } = raw && extractPoints
    ? await extractKeyPoints(raw, query, apiKey, enrich ? { sources } : undefined)
    : { oneLiner: '', keyPoints: [] }

  return {
    query,
    summary: oneLiner,
    keyPoints,
    sourceUrls: sources.map((r) => r.url),
    results: sources,
    rawExcerpt: (raw || '').slice(0, 18_000),
    provider: 'openrouter',
    engine: webPlugin(0).engine || 'auto',
    providerError,
  }
}

export async function extractFromUrl(url, schema = null) {
  if (process.env.FIRECRAWL_API_KEY) {
    const extracted = await extractWithFirecrawl(url, schema).catch((error) => ({ error }))
    if (!extracted?.error) return extracted
  }
  return { url, title: '', lead: '', heroImage: '', sourceUrl: url }
}
