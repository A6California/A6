/**
 * Research primitives — web search, quick summaries, and full report HTML for the canvas.
 *
 * - **Report mode (default for search_and_create_document):** richer web ingest → synthesis LLM
 *   → sectioned HTML with Sources grounded in URLs found in search text.
 * - **Quick mode:** bounded bullets for trivia / fast answers (legacy behavior).
 *
 * **Model roles (OpenRouter):**
 * - **Gather:** `webSearchRaw` + `extractKeyPoints` — cheap / fast defaults (`google/gemini-3-flash-preview`);
 *   override with `MUSE_V2_RESEARCH_SEARCH_MODEL` / `MUSE_V2_RESEARCH_EXTRACT_MODEL`.
 * - **Write (long-form HTML):** `synthesizeResearchReportHtml` — voice-heavy; set `MUSE_V2_RESEARCH_WRITE_MODEL` or `MUSE_V2_RESEARCH_SYNTH_MODEL`
 *   (default fallback: registry `researchWrite` role). Durable-job **section JSON** uses `jobSynth` in `museJobStepLogic.js`.
 */

import { resolveA6Model, remapDeprecatedOpenRouterModel } from '../../agent/shared/a6ModelRegistry.js'
import { formatUserGroundingForPrompt } from '../jobs/researchUserGrounding.js'
import { checkCitationSupport } from './citationSupport.js'

const URL_RE = /https?:\/\/[^\s\])"'<>]+/g

/**
 * First non-empty `process.env[key]` wins, else `defaultModelId`.
 * @param {string[]} envKeyList
 * @param {string} defaultModelId
 */
export function resolveOpenRouterEmModel(envKeyList, defaultModelId) {
  let chosen = defaultModelId
  for (const key of envKeyList) {
    const v = process.env[key]
    if (typeof v === 'string' && v.trim()) {
      chosen = v.trim()
      break
    }
  }
  return remapDeprecatedOpenRouterModel(chosen)
}

/** Escape text for safe HTML attribute / text embedding */
export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

// ── Structured sources ────────────────────────────────────────────────────────

const MD_LINK_RE = /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)/g

/** Hostname without `www.` — used as the publisher label when nothing better exists. */
export function publisherFromUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '')
  } catch {
    return ''
  }
}

/**
 * Build a numbered, de-duplicated reference list from search output.
 *
 * Two inputs, in priority order:
 *  1. `structured` — results from `fetchers/searchWeb` (Tavily), which already carry titles.
 *  2. `text` — raw search prose, mined for `[Title](url)` markdown links first (titles!) and
 *     bare URLs second.
 *
 * The returned array is the single source of truth for the Sources list AND for which
 * citation numbers the writer model is allowed to use.
 *
 * Structured results keep the text their source supplied (`content`), so the writer can see
 * which source said what and `checkCitationSupport` can verify each citation against it.
 *
 * @param {{ structured?: Array<{title?: string, url?: string, content?: string}>, text?: string, max?: number }} input
 * @returns {Array<{n: number, title: string, url: string, publisher: string, text: string}>}
 */
export function buildSourceList({ structured = [], text = '', max = 24 } = {}) {
  const byUrl = new Map()

  const add = (url, title, content = '') => {
    if (!url || byUrl.size >= max) return
    let href
    try {
      const u = new URL(String(url).trim())
      if (!/^https?:$/i.test(u.protocol)) return
      href = u.href
    } catch {
      return
    }
    const clean = String(title || '').trim().replace(/\s+/g, ' ')
    const body = String(content || '').trim().slice(0, SOURCE_TEXT_CHARS)
    const existing = byUrl.get(href)
    if (existing) {
      // A later mention with a real title upgrades an earlier bare-URL entry.
      if (!existing.title && clean) existing.title = clean.slice(0, 200)
      if (body && !existing.text.includes(body) && existing.text.length < SOURCE_TEXT_CHARS) {
        existing.text = `${existing.text ? `${existing.text}\n` : ''}${body}`.slice(0, SOURCE_TEXT_CHARS)
      }
      return
    }
    byUrl.set(href, { title: clean.slice(0, 200), url: href, publisher: publisherFromUrl(href), text: body })
  }

  for (const r of structured || []) add(r?.url, r?.title, r?.content || r?.text)

  if (text) {
    for (const m of String(text).matchAll(MD_LINK_RE)) add(m[2], m[1])
    for (const url of extractUrlsFromText(text, max)) add(url, '')
  }

  return [...byUrl.values()].map((s, i) => ({
    n: i + 1,
    title: s.title || s.publisher || s.url,
    url: s.url,
    publisher: s.publisher,
    text: s.text,
  }))
}

/** Per-source text the writer sees, and the most `checkCitationSupport` can check against. */
const SOURCE_TEXT_CHARS = 1_500

/**
 * The numbered source list as the writer models see it: each entry carries the text that
 * source supplied, so a claim can only be footnoted to the source that actually said it.
 */
export function formatSourcesForPrompt(sources = [], { withUrl = true, textChars = 900 } = {}) {
  return sources
    .map((s) => {
      const head = `[${s.n}] ${s.title}${s.publisher ? ` (${s.publisher})` : ''}${withUrl ? ` — ${s.url}` : ''}`
      const text = String(s.text || '').replace(/\s+/g, ' ').trim()
      return text
        ? `${head}\n    Says: "${truncateAtWord(text, textChars)}"`
        : `${head}\n    Says: (no text retrieved — cite only for what the research excerpt clearly credits to this source)`
    })
    .join('\n')
}

/** Citation rules every writer prompt shares. */
export const SOURCE_ATTRIBUTION_RULES = `- Cite [[n]] only for what source n's own "Says" text states. A claim that appears only in another source's text is cited to that other source.
- Commentary, opinion, and reviews belong to the outlet that published them. Name that outlet in the sentence ("Mashable's reviewer called it…") and cite its number — never footnote a reviewer's judgement to the vendor's own announcement or press release.
- When two sources give different dates, prices, or numbers for the same fact, give both with their citations, or use the primary source's figure and say the other differs. Never pick one silently.
- Citations are checked against each source's text after you write. A citation whose source text does not carry the claim is removed.`

/**
 * Render the Sources section deterministically.
 *
 * The writer model never authors this list — it only places `[[n]]` markers. That guarantees
 * every `#src-n` anchor target exists and that no link is invented.
 */
export function renderSourcesSection(sources = []) {
  if (!sources.length) return ''
  const items = sources
    .map((s) => {
      const label = escapeHtml(s.title || s.url)
      // Raw https URL in href — sanitizeResearchHtml escapes once after the allowlist
      // compare. Pre-escaping here turns `&` into `&amp;`, which fails `new URL()` equality
      // against the raw allowlist and silently unwraps the anchor.
      const link = `<a href="${String(s.url || '')}" rel="noopener noreferrer">${label}</a>`
      const pub = s.publisher && s.title && s.publisher !== s.title ? ` — ${escapeHtml(s.publisher)}` : ''
      return `<li id="src-${s.n}">${link}${pub}</li>`
    })
    .join('\n')
  return `<h2>Sources</h2>\n<ol class="a6-sources">\n${items}\n</ol>`
}

/**
 * Convert the writer model's `[[n]]` / `[[n, m]]` tokens into superscript reference markers.
 *
 * The marker is a plain number, not a link — the way a printed paper does it. Anchor-based
 * jump links would need scroll-to-anchor handling the canvas document does not have, and an
 * `<a>` inside the editor schema is a fragile thing to round-trip. The number points the
 * reader at the Sources list, which carries the real outbound link.
 *
 * Out-of-range numbers are dropped rather than rendered — a marker pointing at a source that
 * does not exist is worse than no marker. The drop count surfaces in job meta so the failure
 * is visible in traces instead of silently degrading the report.
 *
 * @returns {{ html: string, resolved: number, dropped: number }}
 */
export function renderCitationMarkers(html, sources = []) {
  if (typeof html !== 'string' || !html) return { html: html || '', resolved: 0, dropped: 0 }
  const byNumber = new Map(sources.map((s) => [s.n, s]))
  const valid = new Set(byNumber.keys())
  let resolved = 0
  let dropped = 0

  const out = html.replace(/\[\[\s*([\d\s,]+?)\s*\]\]/g, (_full, group) => {
    const nums = String(group)
      .split(',')
      .map((x) => parseInt(x.trim(), 10))
      .filter((n) => Number.isInteger(n))
    const keep = []
    for (const n of nums) {
      if (valid.has(n)) {
        if (!keep.includes(n)) keep.push(n)
      } else {
        dropped++
      }
    }
    if (!keep.length) return ''
    resolved += keep.length
    const links = keep
      .map((n) => {
        const src = byNumber.get(n)
        // The number is a real link to the source, and `title` gives a hover preview of what
        // is behind it — a reader should be able to check a claim without leaving the page or
        // scrolling to the reference list.
        const tip = [src.title, src.publisher].filter(Boolean).join(' — ')
        // Raw URL in href (sanitize escapes once). Title may contain `&` / quotes — escape
        // for attribute safety; sanitize decodes before the allowlist/re-escape pass.
        return `<a href="${String(src.url || '')}" title="${escapeHtml(tip)}">${n}</a>`
      })
      .join('<span class="a6-cite-sep">,</span>')
    return `<sup class="a6-cite">${links}</sup>`
  })

  return { html: out, resolved, dropped }
}

/**
 * Contrastive-negation constructions ("not X, but Y" and friends).
 *
 * A style signal, not a correctness one — one or two in a long report is fine writing, a
 * dozen is the model doing rhythm instead of argument. Counting it makes the tic reviewable
 * in job meta and gives the research eval something to score instead of relying on taste.
 */
const NEGATION_PATTERNS = [
  // "not a rounding error, but a structural fault line"
  /\bnot\s+(?:just\s+|merely\s+|simply\s+|only\s+)?[^.;!?]{3,80}?,\s*but\s+/gi,
  // "not merely X — Y" / "not simply X: Y"
  /\bnot\s+(?:just|merely|simply|only)\s+[^.;!?]{3,80}?\s*[—–:]/gi,
  // "isn't a failure, it's a design choice" / "is not about A, it is about B"
  /\b(?:is|are|was|were|isn't|aren't)\s+not\s+[^.;!?]{3,80}?,\s*(?:it|they|this|that)(?:'s|\s+is|\s+are)\s+/gi,
  // "the story is not one of X"
  /\bis\s+not\s+(?:one\s+of|a\s+(?:case|matter|question)\s+of)\b/gi,
]

/**
 * @param {string} html
 * @returns {{ count: number, samples: string[] }}
 */
export function countContrastiveNegations(html) {
  const text = String(html || '').replace(/<[^>]+>/g, ' ')
  const samples = []
  let count = 0
  for (const re of NEGATION_PATTERNS) {
    for (const m of text.matchAll(re)) {
      count++
      if (samples.length < 5) samples.push(m[0].trim().replace(/\s+/g, ' ').slice(0, 90))
    }
  }
  return { count, samples }
}

/**
 * Structural citation check — every number in a `a6-cite` marker must have a matching
 * `<li id="src-n">` in the Sources list.
 *
 * This validates wiring, not meaning. Whether source n's text supports the sentence it is
 * attached to is `checkCitationSupport`'s job, which runs before the markers are rendered.
 */
export function validateCitations(html) {
  const s = String(html || '')
  const targets = new Set()
  for (const m of s.matchAll(/<li\b[^>]*\bid=["']src-(\d+)["']/gi)) {
    targets.add(Number(m[1]))
  }
  const dangling = []
  for (const m of s.matchAll(/<sup\b[^>]*class=["'][^"']*\ba6-cite\b[^"']*["'][^>]*>([\s\S]*?)<\/sup>/gi)) {
    // Markers render as links, so read the numbers out of the marker's text content.
    const numbers = m[1].replace(/<[^>]+>/g, ' ').match(/\d+/g) || []
    for (const raw of numbers) {
      const n = parseInt(raw, 10)
      if (Number.isInteger(n) && !targets.has(n)) dangling.push(n)
    }
  }
  return { valid: dangling.length === 0, dangling, sourceCount: targets.size }
}

/**
 * Pull candidate source URLs from search prose (plugin citations, bare links).
 */
export function extractUrlsFromText(text, max = 24) {
  if (!text) return []
  const seen = new Set()
  const out = []
  const m = text.matchAll(URL_RE)
  for (const match of m) {
    let u = match[0].replace(/[.,;:!?)]+$/, '')
    try {
      const url = new URL(u)
      if (!/^https?:$/i.test(url.protocol)) continue
      const href = url.href
      if (!seen.has(href)) {
        seen.add(href)
        out.push(href)
        if (out.length >= max) break
      }
    } catch {
      /* skip */
    }
  }
  return out
}

/**
 * Fix frequent LLM mistakes before sanitization (double-escaped entities, etc.).
 */
export function repairCommonSynthHtmlArtifacts(html) {
  if (typeof html !== 'string') return html
  let s = html.replace(/&amp;amp;/gi, '&amp;')
  // Literal "&amp;" written as visible text inside headings (user sees "Foo &amp; Bar")
  s = s.replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, (_, inner) => {
    const fixed = inner.replace(/&amp;(?!#\d+;|[a-zA-Z]+;)/g, '&')
    return `<h1>${fixed}</h1>`
  })
  return s
}

/**
 * Matches the report's opening <h1>, so the dateline can be inserted directly after it.
 *
 * Reports used to have this h1 stripped, because the document shape printed its own title row
 * above the paper and the two collided. The single-document artifact keeps the h1 as the one
 * headline the reader sees; props.title is now only the 12px chrome label.
 */
const LEADING_H1_RE = /^\s*<h1\b[^>]*>[\s\S]*?<\/h1>\s*/i

/**
 * Semantic classes a research document may carry. Everything else is stripped.
 *
 * These are the only hooks `.a6-research-doc` styling responds to, so the vocabulary is
 * deliberately closed — it keeps model-authored HTML from smuggling in arbitrary styling.
 */
export const ALLOWED_RESEARCH_CLASSES = new Set([
  'a6-doc-meta',    // dateline under the title
  'a6-callout',     // key-finding block
  'a6-pullquote',   // pulled quotation
  'a6-margin-note', // Em's own annotation
  'a6-cite',        // superscript reference marker
  'a6-cite-sep',    // comma between numbers in a multi-source marker
  'a6-sources',     // reference list
])

const SRC_ID_RE = /^src-\d+$/

/**
 * Keep only allowlisted `class` tokens, `id="src-N"`, and `href`; drop everything else.
 *
 * Previously `class`, `id`, and `style` passed through untouched — the synthesis prompt asked
 * the model not to use them, and nothing enforced it. Attribute filtering is what makes the
 * annotation class vocabulary safe to enable.
 */
function filterAttributes(html) {
  return html.replace(/<([a-z][a-z0-9]*)\b([^>]*)>/gi, (full, tag, attrs) => {
    if (!attrs.trim()) return `<${tag.toLowerCase()}>`
    const kept = []

    const classMatch = attrs.match(/\bclass\s*=\s*["']([^"']*)["']/i)
    if (classMatch) {
      const tokens = classMatch[1]
        .split(/\s+/)
        .filter((t) => ALLOWED_RESEARCH_CLASSES.has(t))
      if (tokens.length) kept.push(`class="${tokens.join(' ')}"`)
    }

    const idMatch = attrs.match(/\bid\s*=\s*["']([^"']*)["']/i)
    if (idMatch && SRC_ID_RE.test(idMatch[1].trim())) {
      kept.push(`id="${idMatch[1].trim()}"`)
    }

    const hrefMatch = attrs.match(/\bhref\s*=\s*["']([^"']*)["']/i)
    if (hrefMatch) kept.push(`href="${hrefMatch[1]}"`)

    const relMatch = attrs.match(/\brel\s*=\s*["']([^"']*)["']/i)
    if (relMatch) kept.push(`rel="${relMatch[1]}"`)

    // Hover preview on citation markers ("Title — publisher"). Decode then escape once so a
    // value already escaped upstream (or by the anchor rewrite above) is not double-escaped.
    const titleMatch = attrs.match(/\btitle\s*=\s*["']([^"']*)["']/i)
    if (titleMatch) kept.push(`title="${escapeHtml(decodeBasicHtmlEntities(titleMatch[1]))}"`)

    return kept.length ? `<${tag.toLowerCase()} ${kept.join(' ')}>` : `<${tag.toLowerCase()}>`
  })
}

/** Decode the entities escapeHtml emits so allowlist compares and re-escapes stay single-pass. */
export function decodeBasicHtmlEntities(value) {
  return String(value ?? '')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
}

export function sanitizeResearchHtml(html, allowedUrls = []) {
  if (!html || typeof html !== 'string') return '<p></p>'
  let s = repairCommonSynthHtmlArtifacts(html)
  s = s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
  s = s.replace(/on\w+\s*=\s*["'][^"']*["']/gi, '')
  s = s.replace(/javascript:/gi, '')

  const allowed = new Set(allowedUrls.map((u) => String(u).trim()).filter(Boolean))

  function hrefAllowed(href) {
    if (!href) return false
    if (!/^https?:\/\//i.test(href)) return false
    try {
      const n = new URL(href).href
      for (const a of allowed) {
        if (n === a || n.startsWith(a) || a.startsWith(n)) return true
      }
      return false
    } catch {
      return false
    }
  }

  s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (full, attrs, inner) => {
    const hm = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)
    // Decode before allowlist compare — pre-escaped `&amp;` in query strings must still match
    // the raw URL in allowedUrls. Then escape once on the way out.
    const href = hm ? decodeBasicHtmlEntities(hm[1].trim()) : ''
    if (!hrefAllowed(href)) return inner
    const tm = attrs.match(/\btitle\s*=\s*["']([^"']*)["']/i)
    const title = tm ? ` title="${escapeHtml(decodeBasicHtmlEntities(tm[1]))}"` : ''
    return `<a href="${escapeHtml(href)}" rel="noopener noreferrer"${title}>${inner}</a>`
  })

  s = filterAttributes(s)

  if (s.length > 250_000) s = s.slice(0, 250_000)
  return s
}

/**
 * Pull `url_citation` annotations out of a Responses API `output_text` block.
 *
 * The web plugin returns its sources here — url, title, and the matched page content —
 * separately from the prose. Reading only `.text` throws every source away and leaves the
 * report with nothing to cite unless the model happened to inline links in its prose, which
 * it usually does not.
 */
export function extractAnnotationSources(textContent) {
  const annotations = textContent?.annotations
  if (!Array.isArray(annotations)) return []
  const prose = typeof textContent?.text === 'string' ? textContent.text : ''
  const byUrl = new Map()
  for (const a of annotations) {
    const cite = a?.type === 'url_citation' ? (a.url_citation || a) : null
    const url = cite?.url
    if (!url) continue
    let entry = byUrl.get(url)
    if (!entry) {
      entry = { title: cite.title || '', url, content: '' }
      byUrl.set(url, entry)
    }
    // Each annotation marks the span of prose this url grounds. Without the page snippet,
    // that span is the only text tying a claim to its source, so keep every one.
    const pieces = [cite.content, annotatedSpan(prose, cite.start_index, cite.end_index)]
    for (const piece of pieces) {
      const clean = String(piece || '').trim()
      if (clean && !entry.content.includes(clean)) {
        entry.content = entry.content ? `${entry.content}\n${clean}` : clean
      }
    }
  }
  return [...byUrl.values()]
}

/** The sentence(s) around an annotation's [start, end) span of the prose. */
function annotatedSpan(prose, start, end) {
  if (!prose || !Number.isInteger(start) || !Number.isInteger(end) || end <= start) return ''
  const before = prose.slice(0, start)
  const from = Math.max(before.lastIndexOf('. '), before.lastIndexOf('\n')) + 1
  const after = prose.slice(end)
  const stop = after.search(/[.!?](\s|$)|\n/)
  const to = stop < 0 ? prose.length : end + stop + 1
  return prose.slice(from, to).trim().slice(0, 600)
}

/**
 * The OpenRouter web plugin, on Exa unless `MUSE_V2_RESEARCH_SEARCH_ENGINE` says otherwise.
 *
 * With no engine set, Gemini models use Google's native search. Through the Responses API that
 * returned no url_citation annotations and no links on any query we tried, so reports had no
 * sources at all. Exa returns direct urls with extractive page text for each result, which is
 * what citation checking needs, and it costs less per search. `native` (or any engine name
 * OpenRouter accepts) restores another engine; `auto` omits the field and lets OpenRouter pick.
 */
export function webPlugin(maxResults) {
  const configured = String(process.env.MUSE_V2_RESEARCH_SEARCH_ENGINE || '').trim().toLowerCase()
  const engine = configured || 'exa'
  return { id: 'web', max_results: maxResults, ...(engine === 'auto' ? {} : { engine }) }
}

function asUrlCitation(entry) {
  if (!entry) return null
  if (typeof entry === 'string') return /^https?:\/\//i.test(entry) ? { type: 'url_citation', url: entry } : null
  if (entry.type === 'url_citation') return entry
  const url = entry.url || entry.uri || entry.link
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null
  return { type: 'url_citation', url, title: entry.title || entry.name || '', content: entry.content || entry.snippet || '' }
}

function pushCitations(bucket, list) {
  if (!Array.isArray(list)) return
  for (const entry of list) {
    const cite = asUrlCitation(entry)
    if (cite) bucket.push(cite)
  }
}

/** Add the citations on each part of an output block's content list. */
function pushContentPartCitations(bucket, block) {
  const parts = Array.isArray(block.content) ? block.content : []
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue
    pushCitations(bucket, part.annotations)
    pushCitations(bucket, part.citations)
  }
}

/** Add the citations one output block carries: its own, its search action's, and its content parts'. */
function pushOutputBlockCitations(bucket, block) {
  if (!block || typeof block !== 'object') return
  pushCitations(bucket, block.annotations)
  pushCitations(bucket, block.citations)
  const action = block.action && typeof block.action === 'object' ? block.action : null
  pushCitations(bucket, action?.sources)
  pushCitations(bucket, block.sources)
  pushContentPartCitations(bucket, block)
}

/** Add the citations on the first chat-completions message, when the payload has one. */
function pushMessageCitations(bucket, data) {
  const message = data.choices?.[0]?.message
  if (message && typeof message === 'object') {
    pushCitations(bucket, message.annotations)
    pushCitations(bucket, message.citations)
  }
}

/** The first non-empty `output_text` in the output blocks: the reply the annotation spans index into. */
function firstOutputText(outputs) {
  let prose = ''
  for (const block of outputs) {
    const parts = Array.isArray(block?.content) ? block.content : []
    for (const part of parts) {
      if (!prose && part?.type === 'output_text' && typeof part.text === 'string') prose = part.text
    }
  }
  return prose
}

/**
 * Every place the OpenRouter web plugin has put citations: on the prose, on the
 * message, on a web_search_call, or as a top-level list. Reading only one of
 * those dropped the URLs and left Em to invent them.
 */
export function sourcesFromOpenRouterPayload(data) {
  if (!data || typeof data !== 'object') return []
  const bucket = []
  pushCitations(bucket, data.citations)
  pushCitations(bucket, data.annotations)
  const outputs = Array.isArray(data.output) ? data.output : []
  for (const block of outputs) pushOutputBlockCitations(bucket, block)
  pushMessageCitations(bucket, data)
  // Annotations also mark a span of the reply. That span is what the url grounds,
  // so the page text and the span both have to reach the citation check.
  const prose = firstOutputText(outputs)
  return extractAnnotationSources({ text: prose, annotations: bucket })
}

/**
 * Web search via OpenRouter Responses API + web plugin.
 *
 * @returns {Promise<{text: string, sources: Array<{title: string, url: string, content: string}>}>}
 */
export async function webSearchDetailed(query, apiKey, options = {}) {
  const report = Boolean(options.report)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), report ? 90_000 : 50_000)
  try {
    const res = await fetch('https://openrouter.ai/api/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: GATHER_SEARCH_MODEL,
        input: query,
        plugins: [webPlugin(options.maxResults || (report ? 10 : 6))],
        max_output_tokens: report ? 8192 : 2000,
      }),
      signal: controller.signal,
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(`Search failed (${res.status}): ${err?.error?.message || res.statusText}`)
    }
    const data = await res.json()
    const messageOutput = data.output?.find((o) => o.type === 'message')
    const textContent = messageOutput?.content?.find((c) => c.type === 'output_text')
    return { text: textContent?.text || '', sources: sourcesFromOpenRouterPayload(data) }
  } finally {
    clearTimeout(timeout)
  }
}

/**
 * Text-only wrapper — callers that only need the prose. web_search uses webSearchDetailed so citations are kept.
 * @param {{ report?: boolean }} [options] — report mode uses higher token budget and more results.
 */
export async function webSearchRaw(query, apiKey, options = {}) {
  const { text } = await webSearchDetailed(query, apiKey, options)
  return text
}

/**
 * With numbered sources, each point names the source it came from, so Em can cite the
 * right link instead of guessing which of six bare urls goes with which point.
 */
function numberedSourcesPrompt(sources) {
  if (!Array.isArray(sources) || !sources.length) return { numbered: '', sourceRule: '' }
  const numbered = sources
    .map((s, i) => `[${i + 1}] ${s.title || ''} ${s.url}${s.content ? `\n${String(s.content).slice(0, 300)}` : ''}`.trim())
    .join('\n')
  const sourceRule = `\nEnd each key point with the number of the one source it came from, like "… [2]". Match by the link or site the research credits. If you cannot tell which source, leave the number off; never guess.`
  return { numbered, sourceRule }
}

/**
 * Extract structured key points (quick mode). ≤6 points, short lines.
 */
export async function extractKeyPoints(rawText, query, apiKey, { sources } = {}) {
  const { numbered, sourceRule } = numberedSourcesPrompt(sources)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 20_000)
  try {
    const res = await fetch('https://openrouter.ai/api/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: GATHER_EXTRACT_MODEL,
        input: `Extract 4-6 concrete, specific findings from this research about "${query}".
Return ONLY valid JSON (no markdown, no code fences): { "oneLiner": "one sentence summary", "keyPoints": ["point 1", "point 2", ...] }
Keep each key point under 120 chars. Facts and insights only.${sourceRule}
${numbered ? `\nSources:\n${numbered}\n` : ''}
Research:
${rawText.slice(0, 6000)}`,
        max_output_tokens: 600,
      }),
      signal: controller.signal,
    })
    clearTimeout(timeout)
    if (!res.ok) return { oneLiner: query, keyPoints: [] }
    const data = await res.json()
    const text =
      data.output?.find((o) => o.type === 'message')?.content?.find((c) => c.type === 'output_text')?.text || '{}'
    const match = text.match(/\{[\s\S]*\}/)
    const parsed = match ? JSON.parse(match[0]) : {}
    return {
      oneLiner: parsed.oneLiner || query,
      keyPoints: (parsed.keyPoints || []).slice(0, 6),
    }
  } catch {
    clearTimeout(timeout)
    return { oneLiner: query, keyPoints: [] }
  }
}

/** Web search + web plugin (gathering, not long-form voice). */
const GATHER_SEARCH_MODEL = resolveOpenRouterEmModel(
  ['MUSE_V2_RESEARCH_SEARCH_MODEL'],
  resolveA6Model('researchSearch'),
)

/** Key-point / JSON extraction from search text (gathering). */
const GATHER_EXTRACT_MODEL = resolveOpenRouterEmModel(
  ['MUSE_V2_RESEARCH_EXTRACT_MODEL', 'MUSE_V2_RESEARCH_SEARCH_MODEL'],
  resolveA6Model('researchExtract'),
)

/** Long-form HTML report (`synthesizeResearchReportHtml`) — prefer a premium “writer” (e.g. Opus). */
const SYNTH_MODEL = resolveOpenRouterEmModel(
  ['MUSE_V2_RESEARCH_WRITE_MODEL', 'MUSE_V2_RESEARCH_SYNTH_MODEL', 'MUSE_MEMORY_MODEL'],
  resolveA6Model('researchWrite'),
)

/**
 * Voice rules shared by every writing path (single-pass and sectioned).
 *
 * The negation rule is the load-bearing one. Left alone, the writer reaches for the
 * contrastive frame constantly — "not a rounding error, but a structural fault line", "the
 * story is not one of simple failure", "disagreement, not consensus" — three in one opening
 * on a live report. It reads as insight the first time and as a tic by the third, because the
 * sentence is doing rhythm rather than work. Stated positively (write the claim) rather than
 * as a bare prohibition, which models follow better.
 */
export const PROSE_DISCIPLINE = `VOICE:
- Make claims directly. State what is true rather than defining it against what is false: "the gap is a structural fault line", not "the gap is not a rounding error, but a structural fault line". The contrastive "not X, but Y" / "not merely X — Y" / "this isn't about A, it's about B" construction is a tic. Use it at most once in the entire report, and only where the reader plausibly holds X as a prior worth naming.
- Never open a section or paragraph by saying what something is not, or by clearing away what other people wrongly think. Open with the claim itself.
- Prefer concrete subjects and active verbs. Where a sentence could name who did what, name them.
- Vary sentence length. A run of same-length declaratives reads as generated.`

/** Cut at a word boundary and add an ellipsis — never mid-word like a raw slice(). */
export function truncateAtWord(text, max) {
  const s = String(text || '').trim()
  if (s.length <= max) return s
  const cut = s.slice(0, max)
  const lastSpace = cut.lastIndexOf(' ')
  const base = lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut
  return `${base.replace(/[\s,;:.—-]+$/, '')}…`
}

const OUTPUT_STYLE_LABEL = {
  executive_summary: 'Executive Summary',
  annotated_bibliography: 'Annotated Bibliography',
  deep_dive: 'Deep Dive',
}

const normalizeForCompare = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/**
 * True when the topic would just restate the headline sitting directly above it.
 *
 * The topic is usually the user's full brief and the title is the headline drawn from it, so
 * one is very often a prefix of the other. Printing both puts the same sentence twice in the
 * first two lines of the page.
 */
export function topicRestatesTitle(topic, title) {
  const t = normalizeForCompare(topic)
  const h = normalizeForCompare(title)
  if (!t || !h) return false
  return t.startsWith(h) || h.startsWith(t)
}

/**
 * Dateline that sits directly under the report title, inside the document.
 *
 * This replaces the separate subtitle text shape the old canvas artifact placed above the
 * paper — same information, one shape, truncated on a word boundary, and dropping the topic
 * when it only repeats the headline.
 */
export function buildDatelineHtml({ topic = '', title = '', outputStyle = 'deep_dive', timestamp } = {}) {
  const dateStr = new Date(timestamp || Date.now()).toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
  const parts = [dateStr, OUTPUT_STYLE_LABEL[outputStyle] || OUTPUT_STYLE_LABEL.deep_dive]
  if (!topicRestatesTitle(topic, title)) {
    const topicText = truncateAtWord(topic, 70)
    if (topicText) parts.push(topicText)
  }
  parts.push('Research by A6')
  return `<p class="a6-doc-meta">${escapeHtml(parts.join(' · '))}</p>`
}

/**
 * Synthesize a long-form HTML research report grounded in search text + a numbered source list.
 *
 * The writer model authors prose and places `[[n]]` citation tokens; it never authors the
 * Sources list or the anchor markup. `renderCitationMarkers` + `renderSourcesSection` build
 * those deterministically, so every reference resolves and no link can be invented.
 *
 * @returns {Promise<{html: string, sources: Array, citations: {resolved: number, dropped: number}}>}
 */
export async function synthesizeResearchReportHtml({
  title,
  query,
  rawText,
  outputStyle = 'deep_dive',
  apiKey,
  structuredSources = [],
  timestamp,
  userGrounding = null,
}) {
  const sources = buildSourceList({ structured: structuredSources, text: rawText, max: 28 })
  const sourceUrls = sources.map((s) => s.url)
  const sourceBlock =
    sources.length > 0
      ? formatSourcesForPrompt(sources)
      : '(No sources were retrieved. Say so plainly in the opening paragraph and do not name publishers or studies you cannot see in the excerpt.)'

  const excerpt = rawText.slice(0, 32_000)
  const groundingBlock = formatUserGroundingForPrompt(userGrounding)
  const groundingSection = groundingBlock
    ? `\nUSER MATERIAL (authoritative for the user's own terms and systems):\n${groundingBlock}\n`
    : ''
  const styleGuide =
    outputStyle === 'executive_summary'
      ? `- Sections (use h2): an opening summary section, then "Key findings".
- Keep it concise: 400–600 words. Opening is 2–3 short paragraphs; Key findings is a ul of 5–7 items.
- Include at least one <p class="a6-callout"> holding the single most decision-relevant finding.`
      : outputStyle === 'annotated_bibliography'
      ? `- Sections (use h2): "Overview", then "What the sources say".
- Overview: 2–3 paragraphs. "What the sources say": one h3 per source you actually discuss, each with 1–2 paragraphs on what it argues, how strong the evidence is, and why it matters here. Cite with [[n]].
- Include at least one <p class="a6-margin-note"> flagging a gap or a source worth treating carefully.`
      : `- This is a deep dive the reader will sit with, not a summary they will skim. **Target 1400–2200 words of body text across 4–6 h2 sections**, each with 1–3 h3 subsections where the material supports them. If the research excerpt genuinely cannot support that depth, write what it does support and say so plainly in the opening paragraph — do not pad with restatement.
- Choose your own h2 section headings based on the content — headings an analyst would naturally choose for this specific topic, not generic template labels. Avoid "Executive summary", "Analysis", "Implications" as first-choice names unless they genuinely fit.
- Argue, do not catalogue. Each section should advance a claim and support it, not list what sources said in turn. Paragraphs of real prose; use bullets only where the content is genuinely enumerable.
- Open with 1–2 paragraphs that state the argument of the whole piece, so the reader knows what they are about to be walked through.
- Include 2–3 annotation blocks across the report: <p class="a6-callout"> for a key finding worth stopping on, <p class="a6-margin-note"> for your own reading of what it means for the reader's work, <blockquote class="a6-pullquote"> for a quotation worth surfacing. Use them where they earn their place — do not decorate.
- Where sources disagree, say so explicitly in prose. Do not average conflicting findings into a single confident claim.
- Close with a section that translates the findings into practice for the reader — what they would actually do differently.`

  const input = `You write canvas-ready HTML research reports for A6 (a visual thinking app).

OUTPUT RULES — CRITICAL:
- Return ONLY valid JSON (no markdown fences): {"html":"..."}
- The "html" value is a single string of HTML using ONLY these tags: h1, h2, h3, p, ul, ol, li, strong, em, blockquote, br, hr
- Never use Markdown in the html string (no # headings, no **bold**). Use <h1>, <h2>, <p>, etc.
- In body text, use a literal ampersand character & in words like "R&D" — do not write the HTML entity spelling in prose (models often double-escape and users see "&amp;" on screen).
- Start with exactly one h1: use this title verbatim: ${JSON.stringify(title)}
${styleGuide}

CITATIONS — CRITICAL:
- Do NOT write a Sources section and do NOT write any <a> tags. Both are added automatically after you.
- Cite by placing a token like [[3]] or [[2,5]] immediately after the sentence or clause it supports, before the closing punctuation's tag. Only use numbers from the list below.
- Every non-obvious factual claim, statistic, or attributed position needs a citation token.
${SOURCE_ATTRIBUTION_RULES}
- Do NOT write author-date citations such as "(Smith, 2019)" unless that exact attribution appears in the research excerpt AND you also attach the [[n]] token for the source it came from. An unsupported-looking citation is worse than none.
- Do not invent statistics, findings, or sources. Ground every claim in the research excerpt.
- The only class attributes permitted are: a6-callout, a6-margin-note, a6-pullquote. No other class, id, or style attributes.

${PROSE_DISCIPLINE}

Numbered sources you may cite, each with the text it supplied:
${sourceBlock}
${groundingSection}
User research question:
${JSON.stringify(query)}

Research excerpt (from live web search):
${excerpt}`

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 120_000)
  try {
    const res = await fetch('https://openrouter.ai/api/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: SYNTH_MODEL,
        input,
        // Headroom for a 2200-word deep dive once HTML markup and JSON string escaping are
        // counted. Running out mid-object fails the JSON parse and drops to the fallback
        // planner, so the cap is set generously rather than tightly.
        max_output_tokens: 20_000,
      }),
      signal: controller.signal,
    })
    clearTimeout(timeout)
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err?.error?.message || `Synth HTTP ${res.status}`)
    }
    const data = await res.json()
    const text =
      data.output?.find((o) => o.type === 'message')?.content?.find((c) => c.type === 'output_text')?.text || ''
    let trimmed = text.trim()
    if (trimmed.startsWith('```')) {
      trimmed = trimmed.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim()
    }
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start < 0 || end <= start) throw new Error('No JSON object in synthesis response')
    let parsed
    try {
      parsed = JSON.parse(trimmed.slice(start, end + 1))
    } catch {
      throw new Error('Invalid synthesis JSON')
    }
    let html = parsed.html
    if (typeof html !== 'string' || !html.trim()) throw new Error('Empty html from synthesis')

    return assembleResearchReportHtml({ html, sources, sourceUrls, topic: query, outputStyle, timestamp })
  } catch (e) {
    clearTimeout(timeout)
    throw e
  }
}

/**
 * Turn writer output into the final document body: dateline, resolved citations, Sources.
 *
 * Split out from the network call so it is directly unit-testable.
 */
export function assembleResearchReportHtml({
  html,
  sources = [],
  sourceUrls = null,
  topic = '',
  outputStyle = 'deep_dive',
  timestamp,
}) {
  const urls = sourceUrls || sources.map((s) => s.url)
  const supported = checkCitationSupport(html, sources)
  const cited = renderCitationMarkers(supported.html, sources)

  let body = cited.html
  const h1Match = body.match(LEADING_H1_RE)

  // Dateline goes immediately after the h1 so the paper carries its own header block.
  // The headline text comes from the h1 itself so the dateline can avoid restating it.
  const headline = h1Match ? h1Match[0].replace(/<[^>]+>/g, ' ').trim() : ''
  const dateline = buildDatelineHtml({ topic, title: headline, outputStyle, timestamp })
  body = h1Match
    ? `${h1Match[0].trim()}\n${dateline}\n${body.slice(h1Match[0].length)}`
    : `${dateline}\n${body}`

  const assembled = `${body}\n${renderSourcesSection(sources)}`
  const finalHtml = sanitizeResearchHtml(assembled, urls)
  const check = validateCitations(finalHtml)
  const negations = countContrastiveNegations(finalHtml)

  return {
    html: finalHtml,
    sources,
    citations: {
      resolved: cited.resolved,
      dropped: cited.dropped,
      sourceCount: sources.length,
      valid: check.valid,
      dangling: check.dangling,
      attribution: supported.attribution,
    },
    style: { negations: negations.count, negationSamples: negations.samples },
  }
}

/**
 * Quick canvas HTML body (no &lt;h1&gt; — document shape uses props.title for the label row).
 */
export function formatResearchDocument(_title, oneLiner, keyPoints, sources = []) {
  const safeLine = escapeHtml(oneLiner)
  const pointsHtml = keyPoints.map((p) => `<li>${escapeHtml(p)}</li>`).join('\n')
  const sourcesHtml = sources
    .slice(0, 10)
    .map((s) => `<li><a href="${escapeHtml(s.url)}">${escapeHtml(s.title || s.url)}</a></li>`)
    .join('\n')

  return `<p>${safeLine}</p>
<h2>Key findings</h2>
<ul>
${pointsHtml}
</ul>
${sourcesHtml ? `<h2>Sources</h2><ul>\n${sourcesHtml}\n</ul>` : ''}`
}

/** The sources a report cites, as the short list Em reads back: number, title and exact url. */
export function sourceReceipt(sources = [], max = 12) {
  return (sources || [])
    .filter((source) => source?.url)
    .slice(0, max)
    .map((source, i) => ({ n: source.n ?? i + 1, title: source.title || source.url, url: source.url }))
}

/**
 * End-to-end report HTML with fallback to quick format on failure.
 *
 * Prefer passing `rawText` + `structuredSources` from `fetchers/searchWeb` so Tavily
 * (when configured) supplies titled direct URLs. When `rawText` is omitted, falls back
 * to the OpenRouter web plugin via `webSearchRaw` (Gemini grounding / vertexaisearch links).
 */
export async function buildResearchCanvasHtml({
  title,
  query,
  apiKey,
  mode = 'report',
  structuredSources = [],
  rawText = null,
  provider = null,
} = {}) {
  const quick = mode === 'quick'
  const raw =
    typeof rawText === 'string' && rawText.trim()
      ? rawText
      : await webSearchRaw(query, apiKey, { report: !quick })
  if (!raw) {
    return {
      html: formatResearchDocument(title, query, ['Search returned no text — try a narrower query.']),
      meta: { mode: quick ? 'quick' : 'report', fallback: true, reason: 'empty_search', provider },
    }
  }

  if (quick) {
    const { oneLiner, keyPoints } = await extractKeyPoints(raw, query, apiKey)
    const fromStructured = (structuredSources || [])
      .filter((s) => s?.url)
      .map((s) => ({ url: s.url, title: s.title || s.url }))
    const urls =
      fromStructured.length > 0
        ? fromStructured.slice(0, 10)
        : extractUrlsFromText(raw, 10).map((url) => ({ url, title: url }))
    return {
      html: formatResearchDocument(title, oneLiner, keyPoints, urls),
      meta: { mode: 'quick', oneLiner, keyPoints, provider, sources: sourceReceipt(urls) },
    }
  }

  try {
    const { html, sources, citations } = await synthesizeResearchReportHtml({
      title,
      query,
      rawText: raw,
      apiKey,
      structuredSources,
    })
    return {
      html,
      meta: {
        mode: 'report',
        sourceUrlCount: sources.length,
        sources: sourceReceipt(sources),
        approxInputChars: raw.length,
        citations,
        provider,
      },
    }
  } catch (err) {
    console.warn('[research] Report synthesis failed, falling back to quick:', err.message)
    const { oneLiner, keyPoints } = await extractKeyPoints(raw, query, apiKey)
    const fromStructured = (structuredSources || [])
      .filter((s) => s?.url)
      .map((s) => ({ url: s.url, title: s.title || s.url }))
    const urls =
      fromStructured.length > 0
        ? fromStructured.slice(0, 10)
        : extractUrlsFromText(raw, 10).map((url) => ({ url, title: url }))
    return {
      html: formatResearchDocument(title, oneLiner, keyPoints, urls),
      meta: { mode: 'report', fallback: true, reason: err.message, oneLiner, keyPoints, provider, sources: sourceReceipt(urls) },
    }
  }
}
