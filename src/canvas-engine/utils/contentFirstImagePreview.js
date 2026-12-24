/**
 * Compact image preview text that leads with OCR / semantic content.
 *
 * Note photos often get captions like “A photo of a white sticky note with
 * handwritten…”. Compact UI (matte footer, ~100 chars) truncates before the
 * useful wording — this helper reorders or extracts so meaning comes first.
 */

export const CONTENT_FIRST_PREVIEW_MAX_LEN = 100

const MEDIUM_LEAD_RE =
  /^(?:(?:A|An|The)\s+)?(?:close-?up\s+)?(?:photo|photograph|image|picture|scan|screenshot|snapshot)\s+of\s+(?:a\s+|an\s+|the\s+)?/i

const NOTE_MEDIUM_RE =
  /\b(?:sticky\s*notes?|post-?its?|handwritten|handwriting|whiteboard|index\s*cards?|notepad|notebook|scrap\s*of\s*paper|ink\s+text)\b/i

/** Section names the detailed describe pass is asked to produce (see src/runtime/describe-image.js). */
const SECTION_NAMES = ['IMAGE TYPE', 'VISIBLE TEXT', 'STRUCTURE', 'KEY CONTENT', 'VISUAL DETAILS']
const SECTION_NAME_SRC = SECTION_NAMES.map((n) => n.replace(' ', '\\s+')).join('|')

/**
 * One section heading line, in any of the shapes models return:
 * `VISIBLE TEXT: …`, `### 2. VISIBLE TEXT`, `**Visible text** — …`, `- KEY CONTENT: …`.
 * Group 1 = section name, group 2 = inline content after the heading.
 */
const SECTION_HEADING_RE = new RegExp(
  `^\\s*(?:#{1,6}\\s*)?(?:[-*•]\\s+)?(?:\\*\\*|__)?\\s*(?:\\d+[.)]\\s*)?(?:\\*\\*|__)?\\s*(${SECTION_NAME_SRC})\\s*(?:\\*\\*|__)?\\s*(?:[:\u2014\u2013]|-(?=\\s)|$)\\s*(?:\\*\\*|__)?\\s*(.*)$`,
  'i',
)

/**
 * Same heading found mid-line (whitespace-collapsed analysis text). Needs a
 * heading prefix (`###`, `2.`) or a trailing colon so plain prose like
 * "the structure of…" never matches.
 */
const INLINE_SECTION_RE = new RegExp(
  `(?:(?:#{1,6}\\s*(?:\\d+[.)]\\s*)?|\\d+[.)]\\s*)(?:\\*\\*|__)?\\s*\\b(?:${SECTION_NAME_SRC})\\b(?:\\s*(?:\\*\\*|__))?(?:\\s*[:—–])?` +
    `|(?:\\*\\*|__)?\\b(?:${SECTION_NAME_SRC})\\b\\s*(?:\\*\\*|__)?\\s*[:—–](?:\\s*(?:\\*\\*|__))?)`,
  'gi',
)

// "None", "None found.", "N/A", "No visible text", "There is no readable text in the image."
const NO_TEXT_RE =
  /^(?:none(?:\s+(?:found|visible|detected|present|readable|legible))?|n\/a|not applicable|nothing(?:\s+\w+)?|(?:there\s+is\s+)?no\b.{0,60}\b(?:text|writing|words)\b.{0,40})[.!\s]*$/i

const TEXT_BRIDGE_RE =
  /\b(?:handwritten\s+)?(?:(?:black|blue|red|green)\s+ink\s+)?(?:text|handwriting|writing|words|notes?)\s+(?:that\s+)?(?:says?|reads?|asking|asks|reading|about|containing|with)\s+/i

/**
 * Remove markdown syntax (headings, bold/italic, code, links, list markers).
 * @param {string} text
 * @returns {string}
 */
export function stripMarkdown(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*#{1,6}\s*/, '')
        .replace(/^\s*>\s?/, '')
        .replace(/^\s*(?:[-*•+]|\d+[.)])\s+/, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/(\*\*|__)(.+?)\1/g, '$2')
        .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?!\w)/g, '$1$2')
        .replace(/`+/g, '')
        .replace(/\*\*|__/g, '')
        .replace(/#{2,}/g, ''),
    )
    .join('\n')
}

/**
 * Split a detailed analysis into its labelled sections.
 * @param {string} detailed
 * @returns {Record<string, string>} keys like 'VISIBLE TEXT'; empty when no headings found
 */
export function parseDetailedSections(detailed) {
  /** @type {Record<string, string[]>} */
  const acc = {}
  let current = ''
  for (const line of String(detailed || '').split(/\r?\n/)) {
    const heading = line.match(SECTION_HEADING_RE)
    if (heading) {
      current = heading[1].toUpperCase().replace(/\s+/g, ' ')
      acc[current] = acc[current] || []
      if (heading[2].trim()) acc[current].push(heading[2])
    } else if (current) {
      acc[current].push(line)
    }
  }
  /** @type {Record<string, string>} */
  const out = {}
  for (const [k, lines] of Object.entries(acc)) out[k] = lines.join('\n').trim()
  return out
}

/**
 * Turn any stored caption into plain display text: no markdown, no section labels.
 * If a full analysis leaked in, keep its key content (or image type) only.
 * @param {string} text
 * @returns {string}
 */
export function cleanCaptionText(text) {
  const raw = String(text || '').trim()
  if (!raw) return ''

  INLINE_SECTION_RE.lastIndex = 0
  if (INLINE_SECTION_RE.test(raw)) {
    INLINE_SECTION_RE.lastIndex = 0
    // Put every heading on its own line so whitespace-collapsed analyses parse too.
    const lined = raw.replace(INLINE_SECTION_RE, (m) => `\n${m.trim()}\n`)
    const sections = parseDetailedSections(lined)
    const picked = [sections['KEY CONTENT'], sections['IMAGE TYPE']]
      .map((s) => firstSentence(stripMarkdown(s || '')))
      .find(Boolean)
    if (picked) return picked
  }

  const plain = stripMarkdown(raw)
    .split(/\r?\n/)
    .map((line) => cleanPreviewFragment(line))
    .find(Boolean)
  return plain || ''
}

/**
 * @param {string} text
 * @returns {string[]}
 */
export function extractQuotedSnippets(text) {
  if (!text) return []
  const out = []
  const re = /[\u201C"']([^\u201D"']{3,240})[\u201D"']/g
  let m
  while ((m = re.exec(text))) {
    const s = cleanPreviewFragment(m[1])
    if (s && !out.includes(s)) out.push(s)
  }
  return out
}

/**
 * Pull the most useful visible-text snippets from a detailed describe pass.
 * @param {string} detailed
 * @returns {string}
 */
export function extractVisibleTextPreview(detailed) {
  const raw = String(detailed || '').trim()
  if (!raw) return ''

  // Only the VISIBLE TEXT section is OCR. Without it there is nothing to lead
  // with, and showing the raw analysis leaks headings and labels into captions.
  const body = stripMarkdown(parseDetailedSections(raw)['VISIBLE TEXT'] || '').trim()
  if (!body || NO_TEXT_RE.test(body.replace(/\s+/g, ' '))) return ''

  const quotes = extractQuotedSnippets(body)
  if (quotes.length) return quotes.slice(0, 2).join(' · ')

  const lines = body
    .split(/\r?\n/)
    .map((line) => line.replace(/^[^:\n]{1,48}:\s*/, '').trim())
    .map(cleanPreviewFragment)
    .filter((line) => line.length >= 4 && !NO_TEXT_RE.test(line))
  if (!lines.length) return ''
  return lines.slice(0, 2).join(' · ')
}

/**
 * Rewrite a medium-first caption when it looks like a photographed note.
 * Returns the original caption when no safer content-first form is found.
 * @param {string} caption
 * @returns {string}
 */
export function contentFirstFromCaption(caption) {
  const original = String(caption || '').replace(/\s+/g, ' ').trim()
  if (!original) return ''

  const quotes = extractQuotedSnippets(original)
  if (quotes.length) return quotes[0]

  const stripped = original.replace(MEDIUM_LEAD_RE, '').trim() || original
  const noteLike = NOTE_MEDIUM_RE.test(original) || NOTE_MEDIUM_RE.test(stripped)
  if (!noteLike) return original

  const bridgeParts = stripped.split(TEXT_BRIDGE_RE)
  if (bridgeParts.length > 1) {
    const rest = cleanPreviewFragment(bridgeParts.slice(1).join(' '))
    if (rest.length >= 4) return ensureSentenceCase(rest)
  }

  const colon = stripped.match(/\b(?:text|reading|says?)\s*[:\u2014\u2013-]\s*(.+)$/i)
  if (colon?.[1]) {
    const rest = cleanPreviewFragment(colon[1])
    if (rest.length >= 4) return ensureSentenceCase(rest)
  }

  const question = original.match(
    /((?:How|What|Why|When|Where|Who)\b[^?]{2,140}\?)/,
  )
  if (question?.[1]) return cleanPreviewFragment(question[1])

  const labeled = original.match(
    /\b((?:Worry|Concern|Risk|Blocker|Idea|Question|Note)\s*:\s*[^.;]{3,120})/i,
  )
  if (labeled?.[1]) return cleanPreviewFragment(labeled[1])

  return original
}

/**
 * Prefer explicit titles, then detailed OCR, then content-first caption, then alt.
 * @param {{
 *   matteTitle?: unknown,
 *   matteCaption?: unknown,
 *   visualSummary?: unknown,
 *   visualSummaryDetailed?: unknown,
 *   alt?: unknown,
 * }} fields
 * @param {number} [maxLen]
 * @returns {string}
 */
export function getContentFirstImagePreview(fields = {}, maxLen = CONTENT_FIRST_PREVIEW_MAX_LEN) {
  const explicit = String(fields.matteTitle ?? fields.matteCaption ?? '').trim()
  if (explicit) return truncatePreview(explicit, maxLen)

  const fromDetailed = extractVisibleTextPreview(String(fields.visualSummaryDetailed ?? ''))
  if (fromDetailed) return truncatePreview(fromDetailed, maxLen)

  const vs = cleanCaptionText(String(fields.visualSummary ?? ''))
  if (vs) return truncatePreview(contentFirstFromCaption(vs), maxLen)

  const alt = String(fields.alt ?? '').trim()
  if (alt && !/^pasted image$/i.test(alt) && alt.length > 1) {
    return truncatePreview(alt, maxLen)
  }
  return ''
}

/**
 * Longer content-first caption for stored meta.visualSummary (AI index + UI).
 * Uses detailed VISIBLE TEXT when the short caption still leads with medium framing.
 * @param {string} caption
 * @param {string} [detailed]
 * @param {number} [maxLen]
 * @returns {string}
 */
export function refineVisualSummaryCaption(caption, detailed, maxLen = 440) {
  const base = cleanCaptionText(caption)
  if (!base) return ''

  const contentFirst = contentFirstFromCaption(base)
  const noteLikeMedium =
    NOTE_MEDIUM_RE.test(base) && (MEDIUM_LEAD_RE.test(base) || contentFirst !== base)
  const fromDetailed = extractVisibleTextPreview(detailed)

  // Detailed VISIBLE TEXT is the best compact source for note photos.
  if (fromDetailed && noteLikeMedium) {
    const type = stripMarkdown(parseDetailedSections(detailed)['IMAGE TYPE'] || '')
      .split(/[\n.]/)[0]
      .trim()
    const suffix =
      type && NOTE_MEDIUM_RE.test(type) ? ` (${cleanPreviewFragment(type)})` : ''
    const combined = `${fromDetailed}${suffix}`
    return truncatePreview(combined, maxLen)
  }

  return truncatePreview(contentFirst, maxLen)
}

function cleanPreviewFragment(s) {
  return String(s || '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'“”':\-–—·•|]+/, '')
    .replace(/[\s"'“”']+$/, '')
    .replace(/\s+\(\s*$/, '')
    .trim()
}

function firstSentence(s) {
  const flat = cleanPreviewFragment(s)
  if (!flat) return ''
  const m = flat.match(/^.+?[.!?](?=\s|$)/)
  return (m ? m[0] : flat).replace(/[.]$/, '').trim()
}

function ensureSentenceCase(s) {
  if (!s) return s
  // Keep existing capitals for acronyms / titles; only lift a leading lowercase letter.
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function truncatePreview(s, maxLen) {
  const n = Math.max(1, Number(maxLen) || CONTENT_FIRST_PREVIEW_MAX_LEN)
  if (s.length <= n) return s
  return `${s.slice(0, n - 1)}…`
}
