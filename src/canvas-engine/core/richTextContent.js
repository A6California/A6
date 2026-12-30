/**
 * Shared text, rich-HTML, shadow, and config-copy helpers for Em canvas actions.
 */
import { markdownToSafeHtml, normalizeRawText, hasMarkdown } from '../utils/markdownToSafeHtml.js'
import { normalizeRichHtml } from '../utils/normalizeRichHtml.js'
import { preserveRichCardHtml } from '../utils/richRewrite.js'
import { htmlWithRealLists, markdownToRichHtml, markdownWithRealLists } from '../utils/realLists.js'
import { applyContentRichness, isStickyVariant } from '../utils/stickyRichness.js'
import { normalizeShadowProp } from '../utils/noteShadow.js'
import { planTextEdit, readShapeTextBody } from '../../utils/textEditTransform.js'

const TEXT_BODY_TYPES = new Set(['note', 'text', 'document', 'text-document', 'mindnode'])

export function assignShadow(props, value) {
  const shadow = normalizeShadowProp(value)
  if (shadow !== undefined) props.shadow = shadow
}

/** Copy each listed key from config to target when config has a non-nullish value. */
export function copyPresentKeys(target, config, keys) {
  for (const key of keys) {
    if (config[key] != null) target[key] = config[key]
  }
}

/** Copy each listed key from config to target when config has a truthy value. */
export function copyTruthyKeys(target, config, keys) {
  for (const key of keys) {
    if (config[key]) target[key] = config[key]
  }
}

export function styleTextIntent(params = {}) {
  if (params.search != null && params.search !== '') {
    return { search: String(params.search), replace: params.replace }
  }
  if (typeof params.content === 'string') return { text: params.content }
  if (typeof params.text === 'string') return { text: params.text }
  if (typeof params.htmlContent === 'string') return { text: params.htmlContent }
  return null
}

/** Refuse a direct update that would blank a non-empty text shape (A6-448 / emboard-2). */
export function emptyUpdateRefusal(existingShape, config = {}) {
  if (!existingShape || !TEXT_BODY_TYPES.has(existingShape.type)) return null
  if (config.allowDestructiveReplace === true) return null
  const intent = styleTextIntent(config)
  if (!intent || intent.search !== undefined) return null
  const planned = planTextEdit({ current: readShapeTextBody(existingShape), text: intent.text })
  return !planned.ok && planned.refused ? planned.error : null
}

function hasHtmlTags(value) {
  return typeof value === 'string' && /<[a-z][\s\S]*?>/i.test(value)
}

/**
 * Last-ditch guard: a single artifact's text should be a string. Models sometimes
 * pass an actual array, or a JSON-stringified array literal, for one shape — which
 * otherwise renders as raw `[ "..." ]`. Coalesce it into readable text.
 */
function coalesceContentLiteral(value) {
  if (Array.isArray(value)) {
    return value.filter((v) => typeof v === 'string').join('\n\n')
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (Array.isArray(parsed)) {
          return parsed.filter((v) => typeof v === 'string').join('\n\n')
        }
      } catch {
        /* not JSON — leave as-is */
      }
    }
  }
  return value
}

const BASIC_ENTITIES = {
  '&#39;': "'",
  '&#x27;': "'",
  '&apos;': "'",
  '&quot;': '"',
  '&lt;': '<',
  '&gt;': '>',
  '&nbsp;': ' ',
  '&amp;': '&',
}
const BASIC_ENTITY_RE = /&#39;|&#x27;|&apos;|&quot;|&lt;|&gt;|&nbsp;|&amp;/gi

function decodeBasicHtmlEntities(text) {
  return text.replace(BASIC_ENTITY_RE, (entity) => BASIC_ENTITIES[entity.toLowerCase()] ?? entity)
}

export function stripHtmlToPlain(value) {
  const stripped = String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|h[1-6]|li|tr|blockquote|pre)>|<hr\s*\/?>/gi, '\n')
    .replace(/<\/(td|th)>\s*<(td|th)\b/gi, '\t<$2')
    .replace(/<[^>]+>/g, '')
  return decodeBasicHtmlEntities(stripped)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * A whole-text rewrite that arrives as plain lines (or partial Markdown) keeps
 * the formatting of the rich body it replaces (headings, tables, bold labels,
 * bullets, links) when the rewrite edits that structure.
 */
export function keepRichBlocks(config, existingProps, variant = 'card') {
  if (isStickyVariant(variant)) return config
  const oldHtml = existingProps?.htmlContent
  const wrote = config?.content ?? config?.text
  if (!oldHtml || typeof wrote !== 'string' || config.htmlContent) return config
  const raw = normalizeRawText(coalesceContentLiteral(wrote))
  if (hasHtmlTags(raw)) return config
  const html = preserveRichCardHtml(oldHtml, raw)
  return html ? { ...config, content: raw, text: undefined, htmlContent: html } : config
}

function authoredHtmlContentProps(config, raw, explicitHtml, rich) {
  // Aggressive normalize at Em ingest so view/edit can render authored HTML
  // faithfully without re-collapsing user blank lines (A6-332 / A6-364).
  const authored = explicitHtml || String(raw)
  const htmlContent = normalizeRichHtml(rich ? htmlWithRealLists(authored) : authored)
  return {
    content: stripHtmlToPlain(config.content ?? config.text ?? htmlContent),
    htmlContent: htmlContent || undefined,
  }
}

function plainOrMarkdownContentProps(config, raw, rich) {
  // Markdown authoring → safe HTML (rendered via .nce-note__body--rich).
  const normalized = normalizeRawText(raw)
  const candidate = rich ? markdownWithRealLists(normalized) : normalized
  if (hasMarkdown(candidate)) {
    const rendered = rich ? markdownToRichHtml(normalized) : markdownToSafeHtml(normalized, { taskLists: false })
    const htmlContent = normalizeRichHtml(rendered)
    return {
      content: stripHtmlToPlain(htmlContent),
      htmlContent: htmlContent || undefined,
    }
  }
  const hasExplicitHtmlKey = Object.prototype.hasOwnProperty.call(config || {}, 'htmlContent')
  if (hasExplicitHtmlKey || config.content != null || config.text != null) {
    // Plain rewrite (or explicit empty htmlContent clear): always clear stale
    // rich display. NoteShape prefers htmlContent over content, so leaving an
    // old html snapshot makes Em claim "updated" while the sticky face still
    // shows prior bullets (A6-324 / A6-355). Empty string is falsy in the renderer.
    return { content: normalized, htmlContent: '' }
  }
  return { content: normalized }
}

export function textContentPropsFromConfig(config) {
  const explicitHtml = typeof config.htmlContent === 'string' ? config.htmlContent : ''
  const raw = coalesceContentLiteral(config.content ?? config.text ?? '')
  // Only sticky notes strip headings/lists. Callers must pass variant explicitly
  // ('sticky' | 'card'); text shapes should pass a non-sticky variant (or omit
  // and stay rich). See docs/ai/canvas-richness-tiers.md.
  const richness = isStickyVariant(config.variant) ? 'sticky' : 'rich'
  // A rich frame holds real lists: a typed "• " or "☐ " lands as the list it names.
  const rich = richness === 'rich'
  const props = (explicitHtml || hasHtmlTags(raw))
    ? authoredHtmlContentProps(config, raw, explicitHtml, rich)
    : plainOrMarkdownContentProps(config, raw, rich)
  return applyContentRichness(props, richness)
}
