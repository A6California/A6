/**
 * web_search — Search the web and return a summary; optional extended excerpt for follow-up writing.
 */

import { searchWeb } from '../fetchers/index.js'
import { truncateAtWord } from '../capabilities/research.js'
import { openRouterKeyFromCtx } from '../../account/openRouterKeyHelpers.js'
import { asksForStories } from '../captureIntent.js'
import { KINDS, RECENCY, inferIntent, markOutsideWindow } from '../fetchers/searchBrief.js'
import { CONTEXT_PARAM, searchContextLines, searchContextMode } from '../fetchers/searchContext.js'

export const schema = {
  type: 'function',
  function: {
    name: 'web_search',
    description: `Search the web for facts, news, which sites or pages exist, and their URLs.
The result lists those URLs in sources and sourceUrls. They are the only URLs from this search. Never guess, complete, or invent a URL. If none come back, say so or ask.
Use this for a factual question. When the person wants to see a page — a visual, a mood board, references, a screenshot, or "show me" — these URLs are only the input to capture_page. Do not place source-name cards as a stand-in for the pages.
A visual request with no URLs: search here first, keep 3 to 8 candidate URLs, tell the person that short list in one line, then call capture_page. If you do not have capture_page, say once that Capture pages is off and point to Settings → Em → Capture pages.
Do not use this when they ask for the stories on a page you already captured ("the top two stories", "stories from that page"). Call capture_page with the stories hrefs from that result.
Default result: one-liner, up to 6 key points, and the numbered sources with their titles and URLs. A key point ending in [n] came from source n: cite that source's url for it. Each source may carry \`published\`: the date the page gives for itself (YYYY-MM-DD, or YYYY-MM). Say that date when recency matters ("AP, Nov 18"). A source with no \`published\` has no known date: never call it today's or recent news on the search's word alone. A source with \`outsideWindow\` is older than the recency you asked for: leave it out, or say how old it is. Each source may carry \`says\`: the text that source supplied. Credit a claim only to the source whose \`says\` holds it — a reviewer's opinion belongs to the outlet that published it, not the vendor's announcement — and when sources disagree on a date or number, give both. Use this for quick facts, news, or finding URLs answered in chat or a short note. When the person asks to look up or research a topic and put a write-up, summary, or report with sources on the board, call load_skill("research-report") first (which unlocks search_and_create_document to search, cite, and place one formatted document in one step) instead of drafting a document manually from web_search.`,
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'What to search for. Make a short ask specific: add the subject, place or field the person means, and their interests when they asked for "my" picks. The tool adds today\'s date itself.',
        },
        recency: {
          type: 'string',
          enum: RECENCY,
          description: 'How fresh results must be. day: today\'s news. week or month: "recent", "latest", "this week". Leave out for timeless facts.',
        },
        kind: {
          type: 'string',
          enum: KINDS,
          description: 'news: articles and current events. research: papers and studies. general: anything else.',
        },
        ...(searchContextMode() === 'nudge' ? { context: CONTEXT_PARAM } : {}),
        detail: {
          type: 'string',
          enum: ['summary', 'extended'],
          description:
            'summary (default): compact. extended: adds researchExcerpt (truncated raw) for long-form follow-up. Source URLs are always included.',
        },
      },
      required: ['query'],
    },
  },
}

/** The person's clock and time zone, so "today" in the search brief is their today. */
function withClock(intent, ctx) {
  return {
    ...intent,
    now: typeof ctx?.clock === 'function' ? ctx.clock() : new Date(),
    ...(ctx?.timeZone ? { timeZone: ctx.timeZone } : {}),
  }
}

/** Every source with a url, title, own date and what it said; plus citation urls that came alone. */
function listSources(search, saysLimit) {
  const listed = (search.results || []).map(result => ({
    title: result.title || result.url,
    url: result.url,
    ...(result.published ? { published: result.published } : {}),
    ...(result.content
      ? { says: truncateAtWord(String(result.content).replace(/\s+/g, ' '), saysLimit) }
      : {}),
  })).filter(source => source.url)
  for (const url of Array.isArray(search.sourceUrls) ? search.sourceUrls : []) {
    if (url && !listed.some(source => source.url === url)) listed.push({ title: url, url })
  }
  return listed
}

export async function handler(args, ctx) {
  if (asksForStories(ctx?.latestUserMessage)) {
    return {
      error: 'They asked for stories from a page already captured. Call capture_page with the stories hrefs from that result (the Story links line). Do not search, and do not guess a URL.',
      code: 'STORIES_NOT_SEARCH',
    }
  }
  const apiKey = openRouterKeyFromCtx(ctx)
  if (!apiKey) return { error: 'OpenRouter API key not configured. Add one in Settings → Account.' }

  const extended = args.detail === 'extended'
  const intent = inferIntent(`${args.query || ''} ${ctx?.latestUserMessage || ''}`, { recency: args.recency, kind: args.kind })
  const clocked = withClock(intent, ctx)
  const search = await searchWeb(args.query, {
    apiKey,
    maxResults: extended ? 10 : 6,
    extractPoints: true,
    enrich: true,
    intent: { ...clocked, personContext: await searchContextLines(searchContextMode(), args, ctx) },
  })
  const raw = search.rawExcerpt || ''
  const listed = listSources(search, extended ? 900 : 400)
  if (!raw && !search.summary && !listed.length) {
    return { error: 'Search returned no results', query: args.query, provider: search.provider }
  }

  if (typeof ctx?.recordSearch === 'function') {
    await ctx.recordSearch({ query: args.query, provider: search.provider, engine: search.engine, results: search.results || [] })
  }

  // Numbered in results order, the same numbers searchWeb's key points end with.
  // The window is measured from the person's clock, the same one the search brief used.
  const sources = markOutsideWindow(listed.map((source, i) => ({ n: i + 1, ...source })), intent.recency, clocked.now)
  const sourceUrls = sources.map(source => source.url)
  const out = {
    oneLiner: search.summary || args.query,
    keyPoints: search.keyPoints || [],
    sources,
    sourceUrls,
    provider: search.provider,
    urlNote: sourceUrls.length
      ? 'These are the only URLs from this search. Do not guess or rewrite one.'
      : 'This search returned no URLs. Do not guess one. Say so or ask.',
  }
  if (search.providerError) out.providerError = search.providerError
  if (extended) {
    out.researchExcerpt = raw.slice(0, 18_000)
    out.excerptChars = out.researchExcerpt.length
  }
  return out
}
