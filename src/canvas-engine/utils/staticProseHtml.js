/**
 * Shared HTML parity helpers for static (read-only) vs TipTap/ProseMirror views
 * across notes, text frames, and documents.
 */

const BLOCK_TAG = '(?:p|h[1-6]|ul|ol|li|blockquote|table|thead|tbody|tfoot|tr|th|td|hr|div|label|pre)'
const INTER_BLOCK_WS_RE = new RegExp(`(<\\/?${BLOCK_TAG}\\b[^>]*>)\\s+(?=<\\/?${BLOCK_TAG}\\b)`, 'gi')
const LEADING_BLOCK_WS_RE = new RegExp(`^\\s+(?=<\\/?${BLOCK_TAG}\\b)`, 'i')
const TRAILING_BLOCK_WS_RE = new RegExp(`(<\\/?${BLOCK_TAG}\\b[^>]*>)\\s+$`, 'i')
const PRE_SPLIT_RE = /(<pre\b[^>]*>[\s\S]*?<\/pre>)/gi
const SINGLE_EMPTY_P_RE = /^<p(?:\s[^>]*)?>(?:\s|&nbsp;|<br(?:\s+[^>]*)?\/?>)*<\/p>$/i
const EMPTY_DOC_BLOCK_RE = /<(p|h[1-6])([^>]*)>\s*<\/\1>/gi
const TRAILING_BR_RE = /(<br(?![^>]*\bclass\s*=\s*"[^"]*ProseMirror-trailingBreak[^"]*")(?:\s+[^>]*)?\/?>)(\s*<\/(?:p|h[1-6])>)/gi

/**
 * Escape plain text for safe insertion into HTML text nodes.
 * @param {string} text
 * @returns {string}
 */
export function escapeProseHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Remove whitespace strictly between block tags so `white-space: pre-wrap` in
 * static read-only containers does not turn pretty-printed `\n` into blank lines.
 * Preserves inline spaces and `<pre>...</pre>` blocks verbatim.
 * @param {string} html
 * @returns {string}
 */
export function stripInterBlockWhitespace(html) {
  const input = String(html ?? '')
  if (!input) return ''
  const parts = input.split(PRE_SPLIT_RE)
  return parts
    .map((chunk, i) => {
      if (i % 2 === 1) return chunk
      let next = chunk.replace(INTER_BLOCK_WS_RE, '$1')
      if (i > 0) next = next.replace(LEADING_BLOCK_WS_RE, '')
      if (i < parts.length - 1) next = next.replace(TRAILING_BLOCK_WS_RE, '$1')
      return next
    })
    .join('')
}

/**
 * Convert plain text (`\n` separated lines) into `<p>` blocks matching TipTap.
 * @param {string} text
 * @param {{ trailingBreak?: boolean }} [opts]
 * @returns {string}
 */
export function plainTextToParagraphHtml(text, { trailingBreak = false } = {}) {
  const emptyInner = trailingBreak ? '<br class="ProseMirror-trailingBreak">' : ''
  if (text == null || text === '') return `<p>${emptyInner}</p>`
  return String(text)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((ln) => `<p>${ln ? escapeProseHtml(ln) : emptyInner}</p>`)
    .join('')
}

/**
 * True only when the HTML represents a single empty paragraph (and not 2+ blank lines).
 * @param {string} html
 * @returns {boolean}
 */
export function isSingleEmptyParagraphHtml(html) {
  const trimmed = String(html ?? '').trim()
  if (!SINGLE_EMPTY_P_RE.test(trimmed)) return false
  return (trimmed.match(/<p\b/gi) || []).length === 1
}

/**
 * Mirror ProseMirror's trailing caret break inside empty paragraphs/headings and
 * after trailing hard breaks (`Shift+Enter`) so static document HTML keeps exact line heights.
 * @param {string} html
 * @returns {string}
 */
export function addDocumentTrailingBreaks(html) {
  return String(html ?? '')
    .replace(EMPTY_DOC_BLOCK_RE, '<$1$2><br class="ProseMirror-trailingBreak"></$1>')
    .replace(TRAILING_BR_RE, '$1<br class="ProseMirror-trailingBreak">$2')
}
