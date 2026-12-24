import { fetchFollowingSafely } from '../../server/agent-v2/fetchers/sourceMeta.js'
import { blockReasonForUrl } from '../../server/agent-v2/fetchers/capturePage.js'
import {
  extractMarkdownSections,
  findArxivHtmlLink,
  htmlToMarkdown,
} from './html-to-markdown.js'
import { findBoardSourceByUrl, saveBoardSource } from '../vault/source-cache.js'

/**
 * `read_page` — read a public web page or paper as clean Markdown without
 * taking screenshots or placing anything on the board.
 *
 * HTTP-first (fast, SSRF-safe, zero Chromium needed for static pages like arXiv,
 * docs, blogs, essays). Saves the full cleaned Markdown in the board's source
 * cache (`/canvases/sources/<slug>.md`) so long papers can be jumped by section,
 * paginated by offset, or grepped via `canvas_bash` across turns without ever
 * re-fetching.
 */

const FETCH_TIMEOUT_MS = 15_000
const MAX_HTML_BYTES = 2 * 1024 * 1024
export const READ_PAGE_SLICE_CHARS = 18_000

export const readPageSchema = Object.freeze({
  type: 'function',
  function: {
    name: 'read_page',
    description:
      'Read a public web page, article, or paper as clean Markdown (headings, tables, lists, links) without placing anything on the board. '
      + 'Use this whenever you need to read or check a source URL (papers, essays, docs, news). '
      + 'On arXiv abstract pages, automatically follows the full HTML paper when available. '
      + 'Full text is cached per board at `/canvases/sources/<slug>.md` so later turns or `canvas_bash` can read/grep any section without re-fetching. '
      + 'Pass `section` (a heading from `sections`) or `offset` to read deeper into long documents. Never guess a URL.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Public http(s) URL from the person, web_search, or a previously read page.',
        },
        section: {
          type: 'string',
          description: 'Optional heading title (or substring, e.g. "4 Results" or "Discussion") to jump directly to.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description: 'Optional character offset into the cleaned Markdown (use `nextOffset` to continue reading).',
        },
        refresh: {
          type: 'boolean',
          description: 'Force a fresh network fetch instead of using this board\'s cached copy.',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
})

function isPublicHttpUrl(raw) {
  try {
    const parsed = new URL(String(raw || '').trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

async function readResponseText(res, maxBytes = MAX_HTML_BYTES) {
  if (!res.body?.getReader) return (await res.text()).slice(0, maxBytes)
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  try {
    while (bytes < maxBytes) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  } finally {
    reader.cancel().catch(() => {})
  }
  return text
}

function checkFetchedResponse(res, finalUrl) {
  if (!res) return { error: 'This URL could not be reached safely (blocked address or too many redirects).' }
  if (!res.ok) return { error: `Page returned HTTP ${res.status}.`, status: res.status, finalUrl }
  const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase()
  if (contentType.includes('application/pdf')) {
    return {
      error: `This URL is a PDF (${finalUrl}), not an HTML page. If an HTML version exists (such as arXiv /html/), read that instead.`,
      contentType,
      finalUrl,
    }
  }
  if (contentType && !/(html|xml|text\/plain|text\/markdown|json)/i.test(contentType)) {
    return { error: `Unsupported content type (${contentType}) for text reading.`, contentType, finalUrl }
  }
  return { ok: true, contentType }
}

async function fetchOnePage(url, opts = {}) {
  const { fetchImpl = fetch, allowLoopback = false, lookup, timeoutMs = FETCH_TIMEOUT_MS } = opts
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let finalUrl = url
  try {
    const res = await fetchFollowingSafely(url, {
      fetchImpl,
      signal: controller.signal,
      lookup,
      allowLoopback,
      onUrl: (hopUrl) => { finalUrl = hopUrl },
    })
    const checked = checkFetchedResponse(res, finalUrl)
    if (!checked.ok) return checked
    const body = await readResponseText(res)
    return { ok: true, body, contentType: checked.contentType, finalUrl: res.url || finalUrl }
  } catch (error) {
    const message = error?.name === 'AbortError' ? 'Timed out fetching the page.' : `Could not fetch page: ${error?.message || error}`
    return { error: message }
  } finally {
    clearTimeout(timer)
  }
}

function resolveSliceStart(markdown, sections, { section, offset }) {
  if (typeof section === 'string' && section.trim()) {
    const needle = section.trim().toLowerCase()
    const match = sections.find((s) => s.title.toLowerCase().includes(needle))
    if (match) return { start: match.offset, matchedSection: match.title }
    return { start: 0, matchedSection: null, sectionNotFound: section.trim() }
  }
  const num = Number.isFinite(Number(offset)) ? Math.max(0, Math.trunc(Number(offset))) : 0
  return { start: Math.min(num, markdown.length), matchedSection: null }
}

function buildReadResponse({
  url,
  finalUrl,
  followedFrom,
  title,
  markdown,
  sections,
  documentLinks,
  bashPath,
  cached,
  args,
}) {
  const { start, matchedSection, sectionNotFound } = resolveSliceStart(markdown, sections, args)
  const slice = markdown.slice(start, start + READ_PAGE_SLICE_CHARS)
  const nextOffset = start + slice.length
  const hasMore = nextOffset < markdown.length
  const hints = []
  if (sectionNotFound) hints.push(`Section "${sectionNotFound}" was not found; showing from the start. Check \`sections\` for exact headings.`)
  if (hasMore) {
    const cacheHint = bashPath
      ? ` Full text is saved at ${bashPath} — pass \`section\` or \`offset: ${nextOffset}\` to read more, or grep/read ${bashPath} with canvas_bash.`
      : ` Pass \`section\` or \`offset: ${nextOffset}\` to read more.`
    hints.push(`Showing chars ${start}–${nextOffset} of ${markdown.length}.${cacheHint}`)
  }
  return {
    ok: true,
    url,
    finalUrl,
    ...(followedFrom ? { followedFrom } : {}),
    title,
    cached,
    bashPath,
    totalChars: markdown.length,
    offset: start,
    returnedChars: slice.length,
    hasMore,
    nextOffset: hasMore ? nextOffset : null,
    ...(matchedSection ? { matchedSection } : {}),
    sections: sections.slice(0, 40).map((s) => `${'#'.repeat(s.level)} ${s.title}`),
    ...(documentLinks?.length ? { documentLinks } : {}),
    ...(hints.length ? { note: hints.join(' ') } : {}),
    untrusted: true,
    content: slice,
  }
}

async function fetchAndParseUrl(url, opts) {
  const fetched = await fetchOnePage(url, opts)
  if (!fetched.ok) return fetched
  const isPlain = /(text\/plain|text\/markdown)/i.test(fetched.contentType)
  if (isPlain) {
    const markdown = fetched.body.trim()
    return {
      ok: true,
      finalUrl: fetched.finalUrl,
      followedFrom: null,
      title: fetched.finalUrl,
      markdown,
      sections: extractMarkdownSections(markdown),
      documentLinks: [],
    }
  }
  const parsed = htmlToMarkdown(fetched.body, fetched.finalUrl)
  const arxivHtml = findArxivHtmlLink(fetched.finalUrl, parsed.documentLinks)
  if (arxivHtml && arxivHtml !== fetched.finalUrl) {
    const full = await fetchOnePage(arxivHtml, opts)
    if (full.ok) {
      const fullParsed = htmlToMarkdown(full.body, full.finalUrl)
      if (fullParsed.markdown.length > parsed.markdown.length) {
        return { ok: true, finalUrl: full.finalUrl, followedFrom: fetched.finalUrl, ...fullParsed }
      }
    }
  }
  return { ok: true, finalUrl: fetched.finalUrl, followedFrom: null, ...parsed }
}

async function checkUrlSafety(url, { allowLoopback, lookup }) {
  if (!isPublicHttpUrl(url)) return 'A valid public http(s) URL is required.'
  if (allowLoopback) return ''
  const opts = lookup ? { lookup } : {}
  const blocked = await blockReasonForUrl(url, opts)
  return blocked ? `Cannot read that URL (${blocked}).` : ''
}

async function tryCachedRead(args, { vaultRoot, surfaceId, url }) {
  if (!vaultRoot || !surfaceId || args?.refresh) return null
  const hit = await findBoardSourceByUrl(vaultRoot, surfaceId, url).catch(() => null)
  if (!hit) return null
  return buildReadResponse({
    url: hit.url || url,
    finalUrl: hit.finalUrl || url,
    followedFrom: null,
    title: hit.title,
    markdown: hit.markdown,
    sections: extractMarkdownSections(hit.markdown),
    documentLinks: [],
    bashPath: hit.bashPath,
    cached: true,
    args,
  })
}

async function persistReadSource({ vaultRoot, surfaceId, url, loaded, now }) {
  if (!vaultRoot || !surfaceId) return null
  return saveBoardSource(vaultRoot, surfaceId, {
    url,
    finalUrl: loaded.finalUrl,
    title: loaded.title,
    markdown: loaded.markdown,
    now: now(),
  }).catch(() => null)
}

/** Execute `read_page` for a local Em turn. */
export async function runReadPage(args, opts = {}) {
  const { vaultRoot, surfaceId, fetchImpl = fetch, allowLoopback = false, lookup, now = () => Date.now() } = opts
  const url = String(args?.url || '').trim()
  const unsafe = await checkUrlSafety(url, { allowLoopback, lookup })
  if (unsafe) return { ok: false, error: unsafe }

  const cached = await tryCachedRead(args, { vaultRoot, surfaceId, url })
  if (cached) return cached

  const loaded = await fetchAndParseUrl(url, { fetchImpl, allowLoopback, lookup })
  if (!loaded.ok) return { ok: false, error: loaded.error }
  if (!loaded.markdown) {
    return {
      ok: false,
      url,
      finalUrl: loaded.finalUrl,
      error: 'The page returned no readable text (it may require JavaScript rendering or block automated reads).',
    }
  }

  const saved = await persistReadSource({ vaultRoot, surfaceId, url, loaded, now })
  return buildReadResponse({
    url,
    finalUrl: loaded.finalUrl,
    followedFrom: loaded.followedFrom,
    title: loaded.title,
    markdown: loaded.markdown,
    sections: loaded.sections,
    documentLinks: loaded.documentLinks,
    bashPath: saved?.bashPath || null,
    cached: false,
    args,
  })
}
