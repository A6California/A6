/**
 * Shared text-edit planner for Em canvas writes.
 *
 * Targeted edits (search/replace) and full-body replaces go through one
 * function so we never silently wipe a non-empty text block.
 */
import { findShown, isHtmlBody, replaceShown, shownLines } from './shownText.js'

/**
 * True when a text/HTML body has no visible content.
 * Treats empty tags (`<p></p>`) and HTML whitespace as empty.
 */
export function isVisuallyEmpty(value) {
  if (value == null) return true
  return String(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#160;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() === ''
}

/**
 * Every match of `needle` replaced. A formatted (HTML) body is searched in
 * the text it shows, the same view Em reads (src/utils/shownText.js), so a
 * search never lands inside a tag or an entity; plain text is searched as
 * stored. Null when not found.
 */
function searchReplace(before, needle, replacement) {
  if (!isHtmlBody(before)) return before.includes(needle) ? before.split(needle).join(replacement) : null
  const ranges = findShown(before, needle)
  return ranges.length ? replaceShown(before, ranges, replacement) : null // '' is a hit that empties the body
}

/**
 * Why a search missed. When the words are in the stored HTML but not in what
 * it shows (Em copied markup or escapes), say so and give the shown words.
 */
function notFoundError(before, needle) {
  const preview = needle.length > 48 ? `${needle.slice(0, 48)}…` : needle
  const base = `search string not found: "${preview}"`
  if (!isHtmlBody(before) || !before.includes(needle)) return base
  const shown = shownLines(`<p>${needle}</p>`).join(' ')
  return `${base}. That is the stored HTML; search the words as the document shows them${shown && shown !== needle ? `: "${shown.slice(0, 60)}"` : ' (no tags, quotes as ")'}`
}

/**
 * Plan a text body change without applying it.
 *
 * @param {object} input
 * @param {string} [input.current] Existing stored body (plain text or HTML)
 * @param {string} [input.text] Full replacement body
 * @param {string} [input.search] Exact substring to replace (preferred for targeted edits)
 * @param {string} [input.replace] Replacement for `search` (empty string deletes the match)
 * @returns {{ ok: boolean, before: string, after: string, mode?: string, refused?: boolean, error?: string }}
 */
export function planTextEdit({ current = '', text, search, replace } = {}) {
  const before = current == null ? '' : String(current)
  const hasSearch = search !== undefined && search !== null
  const hasText = text !== undefined && text !== null

  if (hasSearch) {
    const needle = String(search)
    if (needle === '') {
      return {
        ok: false,
        before,
        after: before,
        error: 'search must be a non-empty string',
      }
    }
    const found = searchReplace(before, needle, replace == null ? '' : String(replace))
    if (found === null) {
      return { ok: false, before, after: before, error: notFoundError(before, needle) }
    }
    const next = found
    if (isVisuallyEmpty(next) && !isVisuallyEmpty(before)) {
      return {
        ok: false,
        refused: true,
        before,
        after: before,
        error: 'Refused to replace non-empty text with empty content',
      }
    }
    return { ok: true, before, after: next, mode: 'search-replace' }
  }

  if (hasText) {
    const next = String(text)
    if (isVisuallyEmpty(next) && !isVisuallyEmpty(before)) {
      return {
        ok: false,
        refused: true,
        before,
        after: before,
        error: 'Refused to replace non-empty text with empty content',
      }
    }
    return { ok: true, before, after: next, mode: 'replace' }
  }

  return {
    ok: false,
    before,
    after: before,
    error: 'Provide search/replace or text',
  }
}

/** The same body a document draws and canvas_bash reads (DocumentShape). */
const documentBody = (props) => props.htmlContent || props.content || ''

/**
 * Read the stored text/HTML body for a canvas shape.
 * Prefers the representation that preserves formatting.
 */
export function readShapeTextBody(shape, editor, extractTextFromRichText) {
  if (!shape?.props) return ''
  const { type, props } = shape

  if (type === 'text-document' || type === 'document') {
    return documentBody(props)
  }
  if (type === 'colored-text-box') {
    return props.text || props.content || ''
  }
  if (type === 'note' || type === 'text') {
    if (props.htmlContent) return props.htmlContent
    if (props.content && !props.richText) return props.content
    if (props.text) return props.text
    if (props.richText && typeof extractTextFromRichText === 'function') {
      return extractTextFromRichText(props.richText, editor) || ''
    }
    return ''
  }
  return props.text || props.content || ''
}
