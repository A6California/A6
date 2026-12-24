import { withTimeout } from './timeout.js'

const TAVILY_URL = 'https://api.tavily.com/search'

/**
 * Tavily rejects queries over 400 characters with a hard 400 ("Query is too long").
 * Callers should send a real query, but trim defensively so one over-long topic degrades
 * result quality instead of failing the search outright.
 */
export const TAVILY_MAX_QUERY_CHARS = 400

export function clampTavilyQuery(query) {
  const s = String(query || '').trim().replace(/\s+/g, ' ')
  if (s.length <= TAVILY_MAX_QUERY_CHARS) return s
  const cut = s.slice(0, TAVILY_MAX_QUERY_CHARS)
  const lastSpace = cut.lastIndexOf(' ')
  return lastSpace > TAVILY_MAX_QUERY_CHARS * 0.6 ? cut.slice(0, lastSpace) : cut
}

export async function searchTavily(query, { maxResults = 8, includeImages = false, filters = {} } = {}) {
  const apiKey = process.env.TAVILY_API_KEY
  if (!apiKey) return { error: 'TAVILY_API_KEY not configured' }

  const clamped = clampTavilyQuery(query)
  if (clamped.length < String(query || '').trim().length) {
    console.warn(
      `[tavily] query trimmed from ${String(query).trim().length} to ${clamped.length} chars — callers should pass a search query, not a brief`
    )
  }

  const timeout = withTimeout()
  let res
  try {
    res = await fetch(TAVILY_URL, {
      method: 'POST',
      signal: timeout.signal,
      headers: {
        'Content-Type': 'application/json',
        // Tavily's documented auth is the Bearer header. The legacy `api_key` body field is
        // kept alongside it for older gateways, but the header is what current accounts use —
        // sending only the body field is why searches were failing auth.
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        api_key: apiKey,
        query: clamped,
        max_results: maxResults,
        include_answer: true,
        include_images: includeImages,
        search_depth: 'advanced',
        // topic / time_range from searchBrief.js when the caller knows the intent.
        ...filters,
      }),
    })
  } finally {
    timeout.clear()
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Tavily ${res.status}: ${text.slice(0, 200)}`)
  }

  const data = await res.json()
  const results = Array.isArray(data.results)
    ? data.results.map((item) => ({
        title: item.title || item.url || 'Untitled',
        url: item.url,
        content: item.content || '',
        score: item.score,
        ...(item.published_date ? { published: item.published_date } : {}),
      })).filter((item) => item.url)
    : []

  return {
    query,
    summary: data.answer || results[0]?.content || '',
    keyPoints: results.slice(0, 6).map((item) => item.content).filter(Boolean),
    sourceUrls: results.map((item) => item.url),
    images: Array.isArray(data.images) ? data.images : [],
    results,
  }
}
