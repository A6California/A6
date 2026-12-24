/**
 * Fill in what a search result is missing: the page's real title and when it was published.
 *
 * Search services hand back very different source rows. OpenAI's web search (the ChatGPT
 * plan route) gives a bare url, no title and no date. Exa through the OpenRouter plugin
 * gives a title but no date. Tavily gives a date only for news. Without a title Em cannot
 * say which link is which ("arxiv.org/abs/2611.22431"), and without a date it cannot tell
 * today's news from last year's. Every one of those pages states both in its <head>, so
 * read the head of each page once and take them from there.
 */

import { withTimeout } from './timeout.js'
import { blockReasonForUrl } from './capturePage.js'

const HEAD_BYTES = 256_000
const FETCH_TIMEOUT_MS = 4_000
const MAX_REDIRECTS = 5

/** Drop tracking parameters (`utm_source=openai` on every OpenAI result) so urls read cleanly. */
export function cleanSourceUrl(url) {
  const raw = String(url || '').trim()
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    return raw
  }
  let changed = false
  for (const key of [...parsed.searchParams.keys()]) {
    if (/^utm_/i.test(key)) {
      parsed.searchParams.delete(key)
      changed = true
    }
  }
  if (!changed) return raw
  return parsed.toString().replace(/\?$/, '')
}

/** Only public web pages. Never a host on this machine or the local network. */
export function isPublicHttpUrl(url) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (!/^https?:$/.test(parsed.protocol)) return false
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!host.includes('.') || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false
  if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.)/.test(host)) return false
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false
  if (host.includes(':')) return false // IPv6 literal
  return true
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

/** All <meta> tags as [key, content], key lower-cased from name / property / itemprop. */
function metaTags(html) {
  const tags = []
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0]
    const attr = (name) => {
      const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
      return m ? (m[2] ?? m[3] ?? m[4] ?? '') : ''
    }
    const key = (attr('property') || attr('name') || attr('itemprop')).toLowerCase()
    const content = attr('content')
    if (key && content) tags.push([key, decodeEntities(content)])
  }
  return tags
}

/** A date string as YYYY-MM-DD, or YYYY-MM when the page only gives a month. '' when unreadable. */
export function normalizeDate(value) {
  const s = String(value || '').trim()
  if (!s) return ''
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
  m = s.match(/^(\d{4})[-/](\d{1,2})$/)
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}`
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  if (!/\d{4}/.test(s)) return ''
  const t = Date.parse(s)
  if (Number.isNaN(t)) return ''
  return new Date(t).toISOString().slice(0, 10)
}

const DATE_KEYS = [
  'article:published_time',
  'citation_publication_date',
  'citation_date',
  'citation_online_date',
  'datepublished',
  'dc.date.issued',
  'dcterms.issued',
  'dc.date',
  'og:published_time',
  'parsely-pub-date',
  'sailthru.date',
  'pubdate',
  'publishdate',
  'publish-date',
  'date',
]

const TITLE_KEYS = ['citation_title', 'og:title', 'twitter:title', 'dc.title']

function jsonLdDatePublished(html) {
  for (const match of html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    const m = match[1].match(/"datePublished"\s*:\s*"([^"]+)"/)
    if (m) return m[1]
  }
  return ''
}

/**
 * A date the url itself carries, for pages that refuse to be read (bot walls).
 * arXiv ids carry their month: 2611.22431 was first posted November 2026. Many news sites
 * put the day in the path: /2026/11/18/.
 */
export function urlDate(url) {
  const s = String(url || '')
  let m = s.match(/arxiv\.org\/(?:abs|pdf|html)\/(\d{2})(\d{2})\.\d{4,5}/i)
  if (m) {
    const month = Number(m[2])
    return month >= 1 && month <= 12 ? `20${m[1]}-${m[2]}` : ''
  }
  m = s.match(/\/((?:19|20)\d{2})[/-](0[1-9]|1[0-2])[/-](0[1-9]|[12]\d|3[01])(?:\/|-|$)/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  return ''
}

/**
 * Read a title and a published date out of a page's HTML head.
 * @returns {{ title: string, published: string }}
 */
export function readPageMeta(html, url = '') {
  const text = String(html || '')
  const tags = metaTags(text)
  const byKey = (keys) => {
    for (const key of keys) {
      const hit = tags.find(([k]) => k === key)
      if (hit) return hit[1]
    }
    return ''
  }

  let title = byKey(TITLE_KEYS)
  if (!title) {
    const m = text.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
    if (m) title = decodeEntities(m[1])
  }

  let published = normalizeDate(byKey(DATE_KEYS)) || normalizeDate(jsonLdDatePublished(text))
  if (!published) {
    const m = text.match(/<time\b[^>]*\bdatetime\s*=\s*["']([^"']+)["']/i)
    if (m) published = normalizeDate(m[1])
  }
  if (!published) published = urlDate(url)

  return { title: title.slice(0, 300), published }
}

async function readHead(res, limit = HEAD_BYTES) {
  if (!res.body?.getReader) return (await res.text()).slice(0, limit)
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let html = ''
  try {
    while (html.length < limit) {
      const { done, value } = await reader.read()
      if (done) break
      html += decoder.decode(value, { stream: true })
      // No early stop at </head>: streamed pages (Next.js) write their <title> and
      // article meta after the first </head> they send.
    }
  } finally {
    reader.cancel().catch(() => {})
  }
  return html
}

/**
 * Fetch one page's head and read its title and date. Never throws: a page that is slow,
 * blocked or not HTML just keeps what the search service gave.
 */
export async function fetchSourceMeta(url, { fetchImpl = fetch, timeoutMs = FETCH_TIMEOUT_MS, lookup } = {}) {
  const fallback = { title: '', published: urlDate(url) }
  if (!isPublicHttpUrl(url)) return fallback
  const timeout = withTimeout(timeoutMs)
  try {
    const res = await fetchFollowingSafely(url, { fetchImpl, signal: timeout.signal, lookup })
    if (!res?.ok) return fallback
    const type = res.headers?.get?.('content-type') || ''
    if (type && !/html|xml/i.test(type)) return fallback
    const meta = readPageMeta(await readHead(res), url)
    return { title: meta.title, published: meta.published || fallback.published }
  } catch {
    return fallback
  } finally {
    timeout.clear()
  }
}

/**
 * Fetch with redirects followed by hand, so every hop gets the same check capture uses
 * (blockReasonForUrl: DNS lookup, refuse loopback, link-local and private addresses, and
 * refuse when the lookup fails). A name that points at this machine or the local network
 * is never requested, on the first url or after a redirect. Null when a hop is refused.
 */
async function isBlockedHop(url, { allowLoopback, loopbackOnly, cache, lookup }) {
  // allowLoopback alone skips the check (a local fixture). With loopbackOnly it lets
  // loopback through and still refuses private and link-local addresses, as capture does.
  if (allowLoopback && !loopbackOnly) return false
  const opts = lookup ? { cache, lookup, allowLoopback } : { cache, allowLoopback }
  return Boolean(await blockReasonForUrl(url, opts))
}

function redirectLocation(res) {
  if (!res || res.status < 300 || res.status >= 400) return ''
  return res.headers?.get?.('location') || ''
}

export async function fetchFollowingSafely(startUrl, opts = {}) {
  const { fetchImpl = fetch, signal, lookup, allowLoopback = false, loopbackOnly = false, onUrl } = opts
  const cache = new Map()
  let url = startUrl
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (await isBlockedHop(url, { allowLoopback, loopbackOnly, cache, lookup })) return null
    onUrl?.(url)
    const res = await fetchImpl(url, {
      redirect: 'manual',
      signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml,text/plain,text/markdown;q=0.9,*/*;q=0.5',
        'User-Agent': 'Mozilla/5.0 (compatible; A6/1.0; +link-preview)',
      },
    })
    const location = redirectLocation(res)
    if (!location) return res
    res.body?.cancel?.().catch(() => {})
    url = new URL(location, url).toString()
  }
  return null
}

/** A title that is really just the url (what OpenAI's search hands back) is no title. */
function isUsefulTitle(title, url) {
  const t = String(title || '').trim()
  if (!t) return false
  if (/^https?:\/\//i.test(t)) return false
  return t !== url
}

/**
 * Clean every source's url and fill in a missing title or date from the page itself.
 * Pages are read in parallel, so the whole step costs one page load at most.
 * @param {Array<{title?: string, url: string, content?: string, published?: string}>} results
 */
export async function enrichSources(results, options = {}) {
  // options: { fetchImpl, timeoutMs, lookup } are passed to fetchSourceMeta (tests inject them).
  const rows = (Array.isArray(results) ? results : []).map((r) => ({ ...r, url: cleanSourceUrl(r.url) }))
  const seen = new Set()
  const unique = rows.filter((r) => {
    if (!r.url || seen.has(r.url)) return false
    seen.add(r.url)
    return true
  })
  return Promise.all(
    unique.map(async (row) => {
      const hasTitle = isUsefulTitle(row.title, row.url)
      const published = normalizeDate(row.published)
      if (hasTitle && published) return { ...row, published }
      const meta = await fetchSourceMeta(row.url, options)
      const out = { ...row, title: hasTitle ? row.title : meta.title || '' }
      const date = published || meta.published
      if (date) out.published = date
      else delete out.published
      return out
    })
  )
}

const PAGE_BYTES = 800_000
const PAGE_TIMEOUT_MS = 8_000

/**
 * A page's HTML, up to 800 KB, for reading the links in it. Same hop checks
 * as fetchSourceMeta. Empty string when the page is slow, blocked or not HTML.
 */
export async function readPageHtml(url, { fetchImpl = fetch, timeoutMs = PAGE_TIMEOUT_MS, lookup, allowLoopback = false } = {}) {
  if (!isPublicHttpUrl(url)) return ''
  const timeout = withTimeout(timeoutMs)
  try {
    const res = await fetchFollowingSafely(url, { fetchImpl, signal: timeout.signal, lookup, allowLoopback, loopbackOnly: true })
    if (!res?.ok) return ''
    const type = res.headers?.get?.('content-type') || ''
    if (type && !/html/i.test(type)) return ''
    return (await readHead(res, PAGE_BYTES)).slice(0, PAGE_BYTES)
  } catch {
    return ''
  } finally {
    timeout.clear()
  }
}
