/**
 * Document inline tag extraction and display validation.
 *
 * A document's footer shows short inline #tags (e.g. #Q1, #design-review).
 * Extraction only reads real whitespace-delimited hashtags — never text spanning
 * between two arbitrary "#" characters (such as HTML entities "&#39;", issue
 * numbers "#357", or Markdown headings), and rendering filters out any legacy
 * corrupted entries already saved in shape.props.tags.
 */

const VALID_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9_/-]{0,31}$/
const HAS_LETTER_RE = /[A-Za-z]/
const INLINE_HASHTAG_RE = /(?:^|[\s([{"'])#([A-Za-z0-9][A-Za-z0-9_/-]{0,31})(?=$|[\s.,!?;:)\]}"'])/g

const BLOCK_BREAK_RE = /<\/(?:p|div|li|h[1-6]|blockquote|tr|pre)>|<br\s*\/?>/gi
const HTML_TAG_RE = /<[^>]+>/g

/** True when a tag string is a short, well-formed hashtag token. */
export function isValidDocumentTag(tag) {
  if (typeof tag !== 'string') return false
  return VALID_TAG_RE.test(tag) && HAS_LETTER_RE.test(tag)
}

/** Drop corrupted, overly long, or duplicate tags before rendering a document footer. */
export function sanitizeDocumentTags(tags) {
  if (!Array.isArray(tags) || tags.length === 0) return []
  const clean = new Set()
  for (const raw of tags) {
    if (isValidDocumentTag(raw)) clean.add(raw)
  }
  return Array.from(clean)
}

function htmlToTagSearchText(html) {
  return String(html || '')
    .replace(BLOCK_BREAK_RE, '\n')
    .replace(HTML_TAG_RE, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

/** Extract valid inline #tags from a document's HTML body. */
export function extractDocumentTags(html) {
  if (!html) return []
  const text = htmlToTagSearchText(html)
  const tags = new Set()
  INLINE_HASHTAG_RE.lastIndex = 0
  let match
  while ((match = INLINE_HASHTAG_RE.exec(text)) !== null) {
    const candidate = match[1]
    if (isValidDocumentTag(candidate)) tags.add(candidate)
  }
  return Array.from(tags)
}
