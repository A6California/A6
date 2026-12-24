/**
 * Make stored rich text safe to put in the page.
 *
 * A note's `htmlContent` can come from anywhere: Em (steered by a web page it
 * read), a paste, a board file from a shared vault, an outside agent. It is
 * shown with `innerHTML`, so `<img onerror=…>` in it would run as A6's own
 * page, which can read every board and change the model address.
 *
 * This keeps the tags and attributes the editor writes and drops the rest.
 * It never copies a tag through: it reads each tag, then writes a new one
 * from the allowed name and the allowed attributes, with values re-quoted.
 * So every `<` in the result is one written here. It works on plain strings,
 * so the runtime (no DOM) cleans what Em writes with the same code.
 */

/** Kept as they are. Everything the editor writes, plus harmless text markup from a paste. */
const KEEP = new Set([
  'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'del', 'ins', 'mark', 'code', 'pre', 'kbd', 'samp', 'var',
  'sub', 'sup', 'small', 'abbr', 'cite', 'q', 'span', 'div', 'a', 'label', 'input',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'blockquote',
  'table', 'caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
])

/** Dropped with everything inside: their content is code, a frame, or not text. */
const DROP_WHOLE = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'svg', 'math', 'template',
  'noscript', 'noembed', 'noframes', 'textarea', 'title', 'xmp', 'plaintext', 'head', 'select', 'audio', 'video', 'canvas',
])

const VOID = new Set(['br', 'hr', 'input', 'col'])

const ANY_TAG = ['class', 'title', 'dir', 'lang', 'style']
const PER_TAG = {
  a: ['href', 'target', 'rel'],
  ol: ['start', 'type', 'reversed'],
  li: ['value', 'id'],
  input: ['type', 'checked', 'disabled'],
  label: ['contenteditable'],
  div: ['contenteditable'],
  td: ['colspan', 'rowspan', 'colwidth', 'align'],
  th: ['colspan', 'rowspan', 'colwidth', 'align', 'scope'],
  col: ['span', 'width'],
  colgroup: ['span'],
  p: ['align'],
}

/** What the editor's own marks and tables set. Layout that could cover the app (position, z-index) is not here. */
const STYLE_PROPS = new Set([
  'color', 'background-color', 'background', 'text-align', 'font-weight', 'font-style', 'font-size', 'font-family',
  'text-decoration', 'text-decoration-line', 'text-decoration-color', 'text-decoration-style',
  'line-height', 'letter-spacing', 'vertical-align', 'white-space', 'text-indent', 'list-style-type',
  'width', 'min-width', 'max-width', 'height', 'min-height',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-color', 'border-width', 'border-style',
])

// A value may be a colour, a size, a font list or a keyword. No function that loads something (url, image-set).
const STYLE_VALUE_RE = /^[#\w\s(),.%+\-/'"!]*$/
const STYLE_LOADS_RE = /url|image|element|expression|src|attr\s*\(/i

const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/y
const ATTR_RE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

function quoteAttr(value) {
  return String(value).replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function cleanStyle(raw) {
  // An entity or a CSS escape could spell `url(` without the letters being there to see.
  if (/[&\\]/.test(raw)) return ''
  const kept = []
  for (const part of raw.split(';')) {
    const at = part.indexOf(':')
    if (at < 1) continue
    const prop = part.slice(0, at).trim().toLowerCase()
    const value = part.slice(at + 1).trim()
    if (!STYLE_PROPS.has(prop) || !value) continue
    if (!STYLE_VALUE_RE.test(value) || STYLE_LOADS_RE.test(value)) continue
    kept.push(part.trim())
  }
  if (!kept.length) return ''
  return `${kept.join('; ')}${/;\s*$/.test(raw) ? ';' : ''}`
}

const SIMPLE = {
  class: /^[\w\- ]*$/,
  dir: /^(ltr|rtl|auto)$/i,
  lang: /^[\w-]{1,20}$/,
  target: /^_blank$/i,
  rel: /^[\w\- ]*$/,
  start: /^-?\d{1,9}$/,
  value: /^-?\d{1,9}$/,
  type: /^(checkbox|[1aAiI])$/,
  colspan: /^\d{1,4}$/,
  rowspan: /^\d{1,4}$/,
  span: /^\d{1,4}$/,
  colwidth: /^[\d,]{1,60}$/,
  width: /^\d{1,5}%?$/,
  align: /^(left|right|center|justify)$/i,
  scope: /^(row|col|rowgroup|colgroup)$/i,
  contenteditable: /^false$/i,
  id: /^src-\d+$/,
}
const FLAGS = new Set(['checked', 'disabled', 'reversed'])

/** The value to write for one attribute, or null to leave the attribute out. */
function cleanAttr(tag, name, value) {
  if (/^data-[a-z0-9-]{1,40}$/.test(name)) return value
  if (!ANY_TAG.includes(name) && !(PER_TAG[tag] || []).includes(name)) return null
  if (name === 'style') return cleanStyle(value) || null
  if (name === 'title') return value
  if (name === 'href') {
    // The address must start with the scheme as written, or match an internal research citation (#src-N).
    const href = value.trim()
    return /^(https?:\/\/|mailto:)[^\s"'<>`\\]*$|^#src-\d+$/i.test(href) ? href : null
  }
  if (FLAGS.has(name)) return name
  return SIMPLE[name]?.test(value) ? value : null
}

function writeOpenTag(tag, attrText) {
  const attrs = []
  const seen = new Set()
  ATTR_RE.lastIndex = 0
  let match
  while ((match = ATTR_RE.exec(attrText)) != null) {
    const name = match[1].toLowerCase()
    if (seen.has(name)) continue
    seen.add(name)
    const cleaned = cleanAttr(tag, name, match[2] ?? match[3] ?? match[4] ?? '')
    if (cleaned != null) attrs.push({ name, value: cleaned })
  }
  // The only form control a note carries is a task item's checkbox.
  if (tag === 'input' && !attrs.some((attr) => attr.name === 'type' && attr.value.toLowerCase() === 'checkbox')) return ''
  return `<${tag}${attrs.map((attr) => ` ${attr.name}="${quoteAttr(attr.value)}"`).join('')}>`
}

/** Where a dropped element ends: just past its closing tag, or the end of the text when it has none. */
function endOfDropped(html, from, tag) {
  const close = new RegExp(`</${tag}\\s*>`, 'i')
  const found = close.exec(html.slice(from))
  return found ? from + found.index + found[0].length : html.length
}

/** Skips `<!-- … -->`, `<!doctype …>` and `<? … ?>`. Returns the index after it, or -1 when `at` is none of them. */
function endOfDeclaration(html, at) {
  if (html.startsWith('<!--', at)) {
    const end = html.indexOf('-->', at + 4)
    return end === -1 ? html.length : end + 3
  }
  if (html[at + 1] === '!' || html[at + 1] === '?') {
    const end = html.indexOf('>', at + 2)
    return end === -1 ? html.length : end + 1
  }
  return -1
}

/** Writes the cleaned form of the tag at `at` into `out` and returns where reading continues. */
function readTag(html, at, out) {
  TAG_RE.lastIndex = at
  const match = TAG_RE.exec(html)
  if (!match) {
    // A `<` that opens no tag is text.
    out.push('&lt;')
    return at + 1
  }
  const next = at + match[0].length
  const closing = match[1] === '/'
  const tag = match[2].toLowerCase()
  if (DROP_WHOLE.has(tag)) return closing ? next : endOfDropped(html, next, tag)
  if (!KEEP.has(tag)) return next
  if (closing) {
    if (!VOID.has(tag)) out.push(`</${tag}>`)
    return next
  }
  out.push(writeOpenTag(tag, match[3]))
  return next
}

function clean(html) {
  const out = []
  let at = 0
  while (at < html.length) {
    const open = html.indexOf('<', at)
    if (open === -1) {
      out.push(html.slice(at))
      break
    }
    if (open > at) out.push(html.slice(at, open))
    const declarationEnd = endOfDeclaration(html, open)
    at = declarationEnd === -1 ? readTag(html, open, out) : declarationEnd
  }
  return out.join('')
}

// Notes re-render often with the same text. Cleaning is the same answer every time.
const CACHE_MAX = 400
const CACHE_TEXT_MAX = 20_000
const cache = new Map()

/**
 * @param {string} html stored or incoming rich text
 * @returns {string} the same text with only allowed tags and attributes
 */
export function sanitizeRichHtml(html) {
  const text = String(html ?? '')
  if (!text.includes('<')) return text
  const hit = cache.get(text)
  if (hit !== undefined) return hit
  const cleaned = clean(text)
  if (text.length <= CACHE_TEXT_MAX) {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value)
    cache.set(text, cleaned)
  }
  return cleaned
}

/** A colour as CSS reads it: hex, rgb()/hsl(), or a named colour. Anything else is not a colour. */
const COLOR_RE = /^(#[0-9a-f]{3,8}|(?:rgb|hsl)a?\([\d\s.,%/-]+(?:deg)?[\d\s.,%/-]*\)|[a-z]{3,24})$/i

/**
 * A stored colour is written into SVG attributes and CSS. A value that is not
 * a colour (`#fff"><img onerror=…>`, `url(…)`) is replaced by the fallback.
 */
export function safeColor(value, fallback = '') {
  const text = String(value ?? '').trim()
  return COLOR_RE.test(text) ? text : fallback
}
