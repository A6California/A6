import { withTimeout } from './timeout.js'

const FIRECRAWL_BASE_URL = 'https://api.firecrawl.dev/v1'

export async function extractWithFirecrawl(url, schema = null) {
  const apiKey = process.env.FIRECRAWL_API_KEY
  if (!apiKey) return { error: 'FIRECRAWL_API_KEY not configured' }

  const prompt = schema
    ? 'Extract the requested fields from this page. Prefer the canonical article title, dek/lead, hero image URL, and canonical source URL.'
    : undefined

  const timeout = withTimeout()
  let res
  try {
    res = await fetch(`${FIRECRAWL_BASE_URL}/extract`, {
      method: 'POST',
      signal: timeout.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        urls: [url],
        prompt,
        schema: schema || {
          type: 'object',
          properties: {
            title: { type: 'string' },
            lead: { type: 'string' },
            heroImage: { type: 'string' },
            sourceUrl: { type: 'string' },
          },
        },
      }),
    })
  } finally {
    timeout.clear()
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Firecrawl ${res.status}: ${text.slice(0, 200)}`)
  }

  const data = await res.json()
  const first = Array.isArray(data.data) ? data.data[0] : data.data
  return {
    url,
    title: first?.title || '',
    lead: first?.lead || '',
    heroImage: first?.heroImage || first?.image || '',
    sourceUrl: first?.sourceUrl || url,
    raw: first || data,
  }
}
