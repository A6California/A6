/** Renderer-neutral durable source, last-known-good output, and provenance. */
export const COMPUTED_SHAPE_TYPE = 'computed'
export const COMPUTED_CONTRACT_VERSION = 1
export const MERMAID_RENDERER_ID = 'mermaid'
export const MERMAID_RENDERER_VERSION = '11.6.0'
/** Hand-written (or Em-written) SVG markup, admitted only after sanitizeSvg. */
export const SVG_RENDERER_ID = 'svg'
export const SVG_RENDERER_VERSION = '1'
export const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
export const COMPUTED_SIZE_DEFAULTS = { w: 480, h: 320 }

/** Keep one object well below the native canvas 2 MB cloud-save ceiling. */
export const COMPUTED_SOURCE_MAX_CHARS = 100_000
export const COMPUTED_OUTPUT_MAX_BYTES = 256 * 1024

export const COMPUTED_PROP_KEYS = [
  'contractVersion', 'renderer', 'rendererVersion', 'source', 'sourceRevision',
  'renderedRevision', 'outputKind', 'lastGoodOutput', 'lastGoodOutputHash',
  'lastGoodOutputStorage', 'lastGoodRenderedAt', 'lastRunId', 'renderError',
  'rendererTheme',
]

export const SAMPLE_MERMAID_SOURCE = `flowchart LR
  A[Source] --> B[Renderer]
  B --> C[Canvas]
`

function nonNegativeInteger(value, fallback) {
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 ? n : fallback
}

function nullableRevision(value, fallback) {
  return value == null ? fallback : nonNegativeInteger(value, fallback)
}

function utf8ByteLength(value) {
  const text = String(value || '')
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).byteLength
  return unescape(encodeURIComponent(text)).length
}

const DEFAULT_RENDERER_VERSIONS = {
  [MERMAID_RENDERER_ID]: MERMAID_RENDERER_VERSION,
  [SVG_RENDERER_ID]: SVG_RENDERER_VERSION,
}

function nonEmptyString(value) {
  return typeof value === 'string' && value ? value : null
}

/** A missing version follows the renderer, so an SVG object never inherits Mermaid's. */
function resolveRendererIdentity(picked) {
  const renderer = nonEmptyString(picked.renderer) || MERMAID_RENDERER_ID
  const rendererVersion = nonEmptyString(picked.rendererVersion)
    || DEFAULT_RENDERER_VERSIONS[renderer] || MERMAID_RENDERER_VERSION
  return { renderer, rendererVersion }
}

export function pickComputedProps(props = {}) {
  const out = {}
  for (const key of COMPUTED_PROP_KEYS) if (props[key] !== undefined) out[key] = props[key]
  return out
}

/**
 * Normalize old computed objects as they cross a create/load/update boundary.
 * Pre-revision objects with a saved output are treated as clean at revision 1.
 */
export function createDefaultComputedProps(overrides = {}) {
  const picked = pickComputedProps(overrides)
  const source = typeof picked.source === 'string' ? picked.source : ''
  const lastGoodOutput = typeof picked.lastGoodOutput === 'string' ? picked.lastGoodOutput : ''
  const inferredSourceRevision = source ? 1 : 0
  const sourceRevision = nonNegativeInteger(picked.sourceRevision, inferredSourceRevision)
  const renderedRevision = nullableRevision(
    picked.renderedRevision,
    lastGoodOutput ? sourceRevision : null,
  )

  return {
    contractVersion: COMPUTED_CONTRACT_VERSION,
    ...resolveRendererIdentity(picked),
    source,
    sourceRevision,
    renderedRevision,
    outputKind: typeof picked.outputKind === 'string' && picked.outputKind ? picked.outputKind : 'svg',
    lastGoodOutput,
    lastGoodOutputHash: typeof picked.lastGoodOutputHash === 'string' && picked.lastGoodOutputHash
      ? picked.lastGoodOutputHash : (lastGoodOutput ? fingerprintComputedText(lastGoodOutput) : null),
    lastGoodOutputStorage: picked.lastGoodOutputStorage === 'source-only' ? 'source-only' : (lastGoodOutput ? 'inline' : null),
    lastGoodRenderedAt: typeof picked.lastGoodRenderedAt === 'string' ? picked.lastGoodRenderedAt : null,
    lastRunId: typeof picked.lastRunId === 'string' ? picked.lastRunId : null,
    renderError: picked.renderError == null ? null : String(picked.renderError),
    // Which default look the last good output was drawn with (null = before A6 theme).
    rendererTheme: typeof picked.rendererTheme === 'string' && picked.rendererTheme ? picked.rendererTheme : null,
  }
}

export function createDefaultComputedMeta(overrides = {}) {
  const computed = overrides.computed || {}
  return {
    ...overrides,
    computed: {
      ...computed,
      createdBy: computed.createdBy || 'user',
      createdAt: computed.createdAt || new Date().toISOString(),
      lastSourceEditBy: computed.lastSourceEditBy || null,
      lastSourceEditedAt: computed.lastSourceEditedAt || null,
      lastRenderBy: computed.lastRenderBy || null,
      lastRenderRuntime: computed.lastRenderRuntime || null,
      lastRenderDurationMs: Number.isFinite(computed.lastRenderDurationMs) ? computed.lastRenderDurationMs : null,
      runCount: nonNegativeInteger(computed.runCount, 0),
    },
  }
}

export function createComputedShapeData({ id, x = 520, y = 620,
  w = COMPUTED_SIZE_DEFAULTS.w, h = COMPUTED_SIZE_DEFAULTS.h,
  source = SAMPLE_MERMAID_SOURCE, lastGoodOutput = '', props, meta } = {}) {
  return {
    ...(id ? { id } : {}),
    type: COMPUTED_SHAPE_TYPE,
    x,
    y,
    w,
    h,
    props: createDefaultComputedProps({ source, lastGoodOutput, ...props }),
    meta: createDefaultComputedMeta(meta),
  }
}

export function validateComputedSource(source) {
  if (typeof source !== 'string') return { ok: false, error: 'Computed source must be text.' }
  if (source.length > COMPUTED_SOURCE_MAX_CHARS) {
    return { ok: false, error: `Computed source exceeds ${COMPUTED_SOURCE_MAX_CHARS.toLocaleString()} characters.` }
  }
  return { ok: true, source }
}

export function validateComputedOutput(output) {
  if (typeof output !== 'string' || !output) {
    return { ok: false, error: 'Renderer returned empty output.' }
  }
  const bytes = utf8ByteLength(output)
  if (bytes > COMPUTED_OUTPUT_MAX_BYTES) {
    return { ok: false, error: `Rendered output is too large (${Math.ceil(bytes / 1024)} KB; limit ${COMPUTED_OUTPUT_MAX_BYTES / 1024} KB).` }
  }
  return { ok: true, bytes }
}

/** A stable non-cryptographic content fingerprint for receipts and provenance. */
export function fingerprintComputedText(value) {
  const text = String(value || '')
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `fnv1a:${(hash >>> 0).toString(16).padStart(8, '0')}`
}

export function isComputedDirty(props = {}) {
  const normalized = createDefaultComputedProps(props)
  return normalized.renderedRevision !== normalized.sourceRevision
}

export function getComputedStatus(props = {}) {
  const normalized = createDefaultComputedProps(props)
  if (normalized.renderError) return 'error'
  if (normalized.renderedRevision !== normalized.sourceRevision) return 'dirty'
  if (!normalized.lastGoodOutput && normalized.lastGoodOutputStorage === 'source-only') return 'source-only'
  if (normalized.lastGoodOutput) return 'ready'
  return 'unrendered'
}

/** Source edits are durable immediately but never silently re-render output. */
export function applyComputedSourceEdit(props, { source } = {}) {
  const before = createDefaultComputedProps(props)
  const validation = validateComputedSource(source)
  if (!validation.ok) throw new Error(validation.error)
  if (validation.source === before.source) return before
  return {
    ...before,
    source: validation.source,
    sourceRevision: before.sourceRevision + 1,
    renderError: null,
  }
}

/**
 * Successful render replaces last-known-good and marks the current source
 * revision clean. Renderer identity comes from the registry result, never from
 * a Mermaid-specific branch in the object contract.
 */
export function applyRenderSuccess(props, { output, svg, outputKind = 'svg', renderer,
  rendererVersion, rendererTheme = null, runId = null, now = new Date().toISOString() } = {}) {
  const before = createDefaultComputedProps(props)
  const nextOutput = output || svg || ''
  const validation = validateComputedOutput(nextOutput)
  if (!validation.ok) return applyRenderFailure(before, { error: validation.error, runId })
  return {
    ...before,
    renderer: renderer || before.renderer,
    rendererVersion: rendererVersion || before.rendererVersion,
    outputKind,
    lastGoodOutput: nextOutput,
    lastGoodOutputHash: fingerprintComputedText(nextOutput),
    lastGoodOutputStorage: 'inline',
    lastGoodRenderedAt: now,
    lastRunId: runId,
    renderedRevision: before.sourceRevision,
    renderError: null,
    rendererTheme: typeof rendererTheme === 'string' && rendererTheme ? rendererTheme : null,
  }
}

export function applyRenderFailure(props, { error, runId = null } = {}) {
  return {
    ...createDefaultComputedProps(props),
    lastRunId: runId,
    renderError: String(error || 'Render failed'),
  }
}

// ── SVG sanitizer ──────────────────────────────────────────────────────────
// An allowlist walk over the parsed document where a DOM exists (the browser,
// where SVG is shown, copied and downloaded), and a fail-closed regex pass in
// Node. Both share the attribute and CSS rules below.

const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml'
const MATHML_NAMESPACE = 'http://www.w3.org/1998/Math/MathML'

/** Lowercase local names: anything that runs script, embeds a document, or animates an attribute. */
const FORBIDDEN_ELEMENT_NAMES = [
  'script', 'foreignobject', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'form', 'input',
  'textarea', 'button', 'set', 'animate', 'animatetransform', 'animatemotion', 'animatecolor',
  'discard', 'handler', 'listener',
]
const FORBIDDEN_ELEMENTS = new Set(FORBIDDEN_ELEMENT_NAMES)

/** href/src may point inside the document or carry an inline raster image, nothing else. */
const SAFE_REF_RE = /^(?:#|data:image\/(?:png|jpeg|jpg|gif|webp)[;,])/i
const UNSAFE_CSS_RE = /expression\s*\(|javascript:|vbscript:|-moz-binding|behavior\s*:|image-set\s*\(|cross-fade\s*\(|(?:^|[^\w-])image\s*\(/i
const CSS_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi
// Any url( left that does not open on '#' (an unclosed url(…), say) still fetches.
const EXTERNAL_CSS_URL_RE = /url\(\s*(?!['"]?\s*#)/i
const CSS_ESCAPE_RE = /\\(?:([0-9a-f]{1,6})[ \t\n\r\f]?|([\s\S]))/gi
const CSS_COMMENT_RE = /\/\*[\s\S]*?\*\//g

function cssCodePoint(hex) {
  const cp = parseInt(hex, 16)
  const valid = cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)
  return valid ? String.fromCodePoint(cp) : '�'
}

/**
 * CSS as the browser reads it: escapes decoded (`@\69mport` is `@import`,
 * `u\72l(` is `url(`), comments dropped, and no backslash left to re-form an
 * escape. Sanitizing and writing back this form means what was checked is
 * what is drawn.
 */
function decodeCss(css) {
  return String(css)
    .replace(CSS_ESCAPE_RE, (_match, hex, ch) => (hex ? cssCodePoint(hex) : (ch === '\n' ? '' : ch)))
    .replace(/\\/g, '')
    .replace(CSS_COMMENT_RE, '')
}

/** Where the at-rule that starts at `start` ends: its `;`, or the close of its block. */
function atRuleEnd(css, start) {
  let depth = 0
  for (let i = start; i < css.length; i += 1) {
    const ch = css[i]
    if (ch === ';' && depth === 0) return i + 1
    if (ch === '{') depth += 1
    if (ch === '}' && depth === 0) return i
    if (ch === '}' && --depth === 0) return i + 1
  }
  return css.length
}

/** Drop every at-rule (@import, @font-face, @namespace, @media…) with its block. */
function stripCssAtRules(css) {
  let out = ''
  let i = 0
  while (i < css.length) {
    const at = css.indexOf('@', i)
    if (at < 0) return out + css.slice(i)
    out += css.slice(i, at)
    i = atRuleEnd(css, at)
  }
  return out
}

function isLocalCssUrl(target) {
  return String(target).trim().startsWith('#')
}

function replaceExternalCssUrls(css) {
  return css.replace(CSS_URL_RE, (match, dq, sq, bare) => (isLocalCssUrl(dq ?? sq ?? bare) ? match : 'none'))
}

/** Stylesheet or style="" text with nothing that runs or fetches; null when it cannot be made safe. */
function sanitizeCssText(css) {
  const decoded = decodeCss(css)
  if (UNSAFE_CSS_RE.test(decoded)) return null
  const clean = replaceExternalCssUrls(stripCssAtRules(decoded))
  return EXTERNAL_CSS_URL_RE.test(clean) ? null : clean
}

/** A presentation attribute (fill, filter, mask, cursor, marker-*…) that would run or fetch. */
function isUnsafeCssValue(value) {
  const decoded = decodeCss(value)
  return UNSAFE_CSS_RE.test(decoded) || EXTERNAL_CSS_URL_RE.test(decoded)
}

/**
 * The value an attribute may keep, or null to drop it. `name` is the local
 * name, so a prefix (x:href, h:onclick) changes nothing.
 */
function safeAttributeValue(name, value) {
  const local = String(name).toLowerCase()
  if (local.startsWith('on')) return null
  if (local === 'href' || local === 'src') return SAFE_REF_RE.test(String(value).trim()) ? value : null
  if (local === 'style') return sanitizeCssText(value)
  return isUnsafeCssValue(value) ? null : value
}

function isForbiddenElement(el) {
  return el.namespaceURI !== SVG_NAMESPACE || FORBIDDEN_ELEMENTS.has(String(el.localName).toLowerCase())
}

function sanitizeDomAttributes(el) {
  for (const attr of Array.from(el.attributes)) {
    const safe = safeAttributeValue(attr.localName, attr.value)
    if (safe === null) el.removeAttributeNode(attr)
    else if (safe !== attr.value) attr.value = safe
  }
}

function sanitizeDomStyleElement(el) {
  el.textContent = sanitizeCssText(el.textContent || '') ?? ''
}

/** Text and comments stay; processing instructions and forbidden or foreign elements go. */
function keepDomNode(node) {
  if (node.nodeType === 7) return false
  return node.nodeType !== 1 || !isForbiddenElement(node)
}

/** Iterative, so a deeply nested graphic cannot overflow the stack. */
function sanitizeDomTree(root) {
  const stack = [root]
  while (stack.length) {
    const el = stack.pop()
    sanitizeDomAttributes(el)
    if (String(el.localName).toLowerCase() === 'style') {
      sanitizeDomStyleElement(el)
      continue
    }
    for (const child of Array.from(el.childNodes)) {
      if (!keepDomNode(child)) el.removeChild(child)
      else if (child.nodeType === 1) stack.push(child)
    }
  }
}

function hasDomSvgSupport() {
  return typeof DOMParser !== 'undefined' && typeof XMLSerializer !== 'undefined'
}

/** Parse as SVG, keep only the allowlist, serialize. Null when it is not one well-formed SVG root. */
function sanitizeSvgWithDom(svg) {
  // HTML serializers write &nbsp;, which XML does not know.
  const doc = new DOMParser().parseFromString(svg.replace(/&nbsp;/g, '&#160;'), 'image/svg+xml')
  const root = doc.documentElement
  if (!root || doc.getElementsByTagName('parsererror').length) return null
  if (root.localName !== 'svg' || root.namespaceURI !== SVG_NAMESPACE) return null
  sanitizeDomTree(root)
  return ensureSvgNamespace(new XMLSerializer().serializeToString(root))
}

// ── Node fallback: regex, fail closed ───────────────────────────────────────

const XML_PREFIX = '(?:[A-Za-z_][\\w.-]*:)?'
const FORBIDDEN_TAG_GROUP = `(${FORBIDDEN_ELEMENT_NAMES.join('|')})`
const FORBIDDEN_BLOCK_RE = new RegExp(`<(${XML_PREFIX}${FORBIDDEN_TAG_GROUP})\\b[^>]*>[\\s\\S]*?<\\/\\1\\s*>`, 'gi')
const FORBIDDEN_SELF_CLOSING_RE = new RegExp(`<${XML_PREFIX}${FORBIDDEN_TAG_GROUP}\\b[^>]*\\/>`, 'gi')
const FORBIDDEN_LEFTOVER_RE = new RegExp(`<\\/?${XML_PREFIX}${FORBIDDEN_TAG_GROUP}\\b`, 'i')
const STYLE_BLOCK_RE = new RegExp(`(<(${XML_PREFIX}style)\\b[^>]*>)([\\s\\S]*?)(<\\/\\2\\s*>)`, 'gi')
const HANDLER_ATTR_RE = /\s+(?:[\w.-]+:)?on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi
// Attribute values cannot hold '<' in XML, so a match never runs across a tag.
const QUOTED_ATTR_RE = /(\s)([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g
const UNQUOTED_REF_RE = /\s(?:[\w.-]+:)?(?:href|src)\s*=\s*(?!["'])[^\s>]+/gi
const XMLNS_DECL_RE = /\sxmlns(?::[\w.-]+)?\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
const XML_ENTITY_RE = /&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos|nbsp));/gi
const NAMED_XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function xmlCodePoint(code) {
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '�'
}

function decodeXmlEntities(text) {
  return String(text).replace(XML_ENTITY_RE, (_m, hex, dec, named) => {
    if (named) return NAMED_XML_ENTITIES[named.toLowerCase()]
    return xmlCodePoint(hex ? parseInt(hex, 16) : Number(dec))
  })
}

function escapeXmlText(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;')
}

function escapeXmlAttr(text) {
  return escapeXmlText(text).replace(/"/g, '&quot;')
}

/** XHTML or MathML (or a namespace hidden behind an entity) would let HTML in. */
function declaresForeignMarkupNamespace(svg) {
  for (const match of svg.matchAll(XMLNS_DECL_RE)) {
    const uri = String(match[1] ?? match[2])
    if (uri.includes('&') || uri.trim() === XHTML_NAMESPACE || uri.trim() === MATHML_NAMESPACE) return true
  }
  return false
}

function sanitizeQuotedAttribute(match, space, name, dq, sq) {
  const raw = dq ?? sq
  const value = decodeXmlEntities(raw)
  const safe = safeAttributeValue(name.slice(name.lastIndexOf(':') + 1), value)
  if (safe === null) return ''
  return safe === value ? match : `${space}${name}="${escapeXmlAttr(safe)}"`
}

function sanitizeStyleBlock(_match, open, _name, css, close) {
  const text = decodeXmlEntities(css.replace(/<!\[CDATA\[|\]\]>/g, ''))
  return `${open}${escapeXmlText(sanitizeCssText(text) ?? '')}${close}`
}

function sanitizeSvgWithRegex(svg) {
  if (declaresForeignMarkupNamespace(svg)) return null
  const out = svg
    .replace(FORBIDDEN_BLOCK_RE, '')
    .replace(FORBIDDEN_SELF_CLOSING_RE, '')
    .replace(HANDLER_ATTR_RE, '')
    .replace(UNQUOTED_REF_RE, '')
    .replace(QUOTED_ATTR_RE, sanitizeQuotedAttribute)
    .replace(STYLE_BLOCK_RE, sanitizeStyleBlock)
  if (FORBIDDEN_LEFTOVER_RE.test(out)) return null
  if (!/^<svg[\s>]/.test(out) || !/<\/svg>\s*$/.test(out)) return null
  return ensureSvgNamespace(out)
}

/** The root start tag, read past quoted values that hold '>'. */
const ROOT_SVG_START_RE = /^<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/

/** Without xmlns, <img src="data:image/svg+xml,…"> paints nothing and Figma paste breaks. */
function ensureSvgNamespace(svg) {
  const tag = (svg.match(ROOT_SVG_START_RE) || [])[0]
  if (!tag || /\sxmlns\s*=/.test(tag)) return svg
  return `<svg xmlns="${SVG_NAMESPACE}"${svg.slice(4)}`
}

function stripSvgPreamble(input) {
  return input.replace(/^﻿/, '').trim()
    .replace(/^<\?xml[^>]*>\s*/i, '')
    .replace(/^<!DOCTYPE[^>]*>\s*/i, '')
}

/**
 * Persist only inert SVG: no script, no event handlers, no animation of
 * attributes, no external references or network-fetching CSS. Every
 * renderer's output (Mermaid's and hand-written SVG alike) passes through
 * here before it is stored, shown, copied or downloaded. The root must be a
 * lowercase <svg> (XML is case-sensitive; <SVG> is not an SVG element).
 */
export function sanitizeSvg(input) {
  if (typeof input !== 'string') return null
  const svg = stripSvgPreamble(input)
  if (!/^<svg[\s>]/.test(svg)) return null
  return hasDomSvgSupport() ? sanitizeSvgWithDom(ensureSvgNamespace(svg)) : sanitizeSvgWithRegex(svg)
}

const NUM = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[-+]?\\d+)?'
const VIEWBOX_RE = new RegExp(`\\bviewBox\\s*=\\s*["']\\s*(${NUM})[\\s,]+(${NUM})[\\s,]+(${NUM})[\\s,]+(${NUM})\\s*["']`, 'i')

function rootSvgTag(svg) {
  if (typeof svg !== 'string') return ''
  const match = svg.match(/<svg\b[^>]*>/i)
  return match ? match[0] : ''
}

function readViewBoxSize(tag) {
  const vb = tag.match(VIEWBOX_RE)
  if (!vb) return null
  const w = Number(vb[3])
  const h = Number(vb[4])
  return w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h) ? { w, h } : null
}

/** Numeric (px or unitless) width/height only; "100%" and friends read as null. */
function readNumericAttrSize(tag) {
  const w = Number((tag.match(/\swidth\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i) || [])[1])
  const h = Number((tag.match(/\sheight\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i) || [])[1])
  return w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h) ? { w, h } : null
}

/**
 * Size the renderer drew at, in SVG user units (= canvas px at 100% zoom).
 * The viewBox wins by default: Mermaid's content fit (fitSvgToContent) widens
 * the viewBox and leaves width/height alone. `preferExplicit` (hand-written
 * SVG) lets numeric width/height win instead, so an icon drawn as width="80"
 * on a 24-unit viewBox shows at 80 px. Non-numeric sizes ("100%") never win.
 */
export function getSvgNaturalSize(svg, { preferExplicit = false } = {}) {
  const tag = rootSvgTag(svg)
  if (!tag) return null
  if (preferExplicit) return readNumericAttrSize(tag) || readViewBoxSize(tag)
  return readViewBoxSize(tag) || readNumericAttrSize(tag)
}

export const COMPUTED_FIT_MIN = { w: 120, h: 60 }
export const COMPUTED_FIT_MAX = { w: 2880, h: 2880 }
/** Hand-written SVG may be a small icon; keep its aspect, stop at 24 px on the short side. */
export const COMPUTED_SVG_FIT_MIN = 24

function fitSvgGraphicSize(natural) {
  const down = Math.min(1, COMPUTED_FIT_MAX.w / natural.w, COMPUTED_FIT_MAX.h / natural.h)
  const up = Math.max(1, COMPUTED_SVG_FIT_MIN / Math.min(natural.w * down, natural.h * down))
  // Growing a sliver to the minimum may not push its long side past the max box.
  const scale = Math.min(down * up, COMPUTED_FIT_MAX.w / natural.w, COMPUTED_FIT_MAX.h / natural.h)
  return { w: Math.ceil(natural.w * scale), h: Math.ceil(natural.h * scale) }
}

/**
 * Shape size that shows the output at its natural size, so diagram text
 * matches note text at the same zoom. Oversized output shrinks to fit the
 * max box with its aspect ratio kept. Mermaid diagrams keep a 120x60 floor;
 * hand-written SVG keeps its aspect down to a 24 px short side.
 */
export function fitComputedSizeToOutput(svg, { renderer } = {}) {
  const natural = getSvgNaturalSize(svg, { preferExplicit: renderer === SVG_RENDERER_ID })
  if (!natural) return null
  if (renderer === SVG_RENDERER_ID) return fitSvgGraphicSize(natural)
  const scale = Math.min(1, COMPUTED_FIT_MAX.w / natural.w, COMPUTED_FIT_MAX.h / natural.h)
  return {
    w: Math.max(COMPUTED_FIT_MIN.w, Math.ceil(natural.w * scale)),
    h: Math.max(COMPUTED_FIT_MIN.h, Math.ceil(natural.h * scale)),
  }
}

export function svgToDataUrl(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/** Visible SVG text for render receipts; empty means the renderer drew no words. */
export function extractSvgText(svg) {
  if (typeof svg !== 'string') return ''
  return [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)]
    .map((match) => match[1].replace(/<[^>]+>/g, ' ').replace(/&(?:nbsp|#160);/gi, ' ')
      .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>'))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}
