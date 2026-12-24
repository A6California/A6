/**
 * Helpers for turning a system-clipboard HTML payload into the fragment
 * canvas text/notes already store as `htmlContent`.
 *
 * Browsers often wrap a copy in <html><body><!--StartFragment-->…</body>.
 * Em chat copy writes a clean fragment; both forms must land as rich text.
 */

/**
 * @param {unknown} html
 * @returns {string}
 */
export function unwrapClipboardHtml(html) {
  const raw = String(html ?? '')
  if (!raw.trim()) return ''
  const fragment = raw.match(/<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/i)
  if (fragment) return fragment[1].trim()
  const body = raw.match(/<body[^>]*>([\s\S]*)<\/body>/i)
  if (body) return body[1].trim()
  return raw.trim()
}

const RICH_TAG_RE = /<(h[1-6]|strong|b|em|i|u|s|del|strike|mark|code|pre|ul|ol|li|a|table|tr|th|td)\b/i
const SPAN_STYLE_RE = /<span\b[^>]*\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
const COLOR_STYLE_PROP_RE = /(?:^|;)\s*color\s*:/i

function hasColoredSpan(raw) {
  SPAN_STYLE_RE.lastIndex = 0
  let match
  while ((match = SPAN_STYLE_RE.exec(raw)) != null) {
    if (COLOR_STYLE_PROP_RE.test(match[1] ?? match[2] ?? '')) return true
  }
  return false
}

/**
 * True when the fragment has marks or structure the canvas rich renderer will
 * show (headings, emphasis, highlight, strikethrough, code, lists, links,
 * tables, or colored spans). Plain escaped paragraphs stay plain.
 *
 * @param {unknown} html
 * @returns {boolean}
 */
export function clipboardHtmlLooksRich(html) {
  const raw = String(html ?? '')
  return RICH_TAG_RE.test(raw) || hasColoredSpan(raw)
}
