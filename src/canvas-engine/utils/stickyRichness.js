/**
 * Sticky vs rich content tiers for notes/text.
 *
 * Stickies are "one thought, big type" — marks only (bold/italic/highlight/links).
 * Headings and lists are stripped so the simple sticky toolbar stays honest
 * (no H2 in content that the bar cannot show or apply).
 *
 * Card notes + text shapes keep full inline richness (headings, lists).
 * Documents stay the full writing surface.
 *
 * ## Dual defaults for missing `props.variant` (do not collapse)
 *
 * | Context | Missing variant means | Helper / constant |
 * | --- | --- | --- |
 * | UI display, richness, Em **update** of an existing note | `card` (rich) | {@link defaultNoteVariant} |
 * | Em **create** of a new note (no existing shape) | `sticky` | {@link EM_CREATE_NOTE_VARIANT} |
 *
 * Legacy notes predate the sticky/card split and already render as cards
 * (`NoteShape` uses `variant ?? 'card'`). Em update/style paths must use the
 * same fallback — otherwise `stripToStickyHtml` permanently flattens headings
 * and lists (A6-343). New Em creates still default to sticky by design.
 *
 * @see docs/ai/canvas-richness-tiers.md
 */

import { normalizeAuthoredRichHtml, normalizeRichHtml, splitTopLevelBlocks } from './normalizeRichHtml.js'

/** @typedef {'sticky' | 'rich'} ContentRichness */
/** @typedef {'sticky' | 'card'} NoteVariant */

/** UI / update contract when an existing note has no `props.variant`. */
export const DEFAULT_NOTE_VARIANT = /** @type {NoteVariant} */ ('card')

/** Em `create_shape` default when the model omits variant on a new note. */
export const EM_CREATE_NOTE_VARIANT = /** @type {NoteVariant} */ ('sticky')

/**
 * Resolve variant for an existing note (display, richness, Em updates).
 * Missing / nullish variant → card (rich), matching NoteShape and the toolbar.
 *
 * @param {{ variant?: string | null } | null | undefined} props
 * @returns {NoteVariant | string}
 */
export function defaultNoteVariant(props) {
  return props?.variant ?? DEFAULT_NOTE_VARIANT
}

/**
 * Variant used when applying content richness on Em update/style paths.
 * Explicit config/params win; otherwise fall back to the live shape's UI default.
 *
 * @param {{ explicitVariant?: string | null, existingProps?: { variant?: string | null } | null }} [opts]
 * @returns {NoteVariant | string}
 */
export function resolveNoteVariantForRichness({ explicitVariant, existingProps } = {}) {
  if (explicitVariant != null) return explicitVariant
  return defaultNoteVariant(existingProps)
}

/**
 * @param {{ type?: string, props?: { variant?: string } } | null | undefined} shape
 * @returns {ContentRichness}
 */
export function richnessForShape(shape) {
  if (!shape) return 'rich'
  if (shape.type === 'note' && defaultNoteVariant(shape.props) === 'sticky') {
    return 'sticky'
  }
  return 'rich'
}

/**
 * @param {string | null | undefined} variant
 * @returns {boolean}
 */
export function isStickyVariant(variant) {
  return variant === 'sticky'
}

const HEADING_OPEN_RE = /^<(h[1-6])\b[^>]*>/i
const LIST_OPEN_RE = /^<(ul|ol)\b/i
const BLOCKQUOTE_OPEN_RE = /^<blockquote\b/i

/**
 * Unwrap a single HTML element tag, keeping inner HTML.
 * @param {string} block
 * @param {string} tag
 */
function unwrapTag(block, tag) {
  const re = new RegExp(`^<${tag}\\b[^>]*>([\\s\\S]*)<\\/${tag}>\\s*$`, 'i')
  const m = re.exec(String(block || '').trim())
  return m ? m[1] : String(block || '')
}

/**
 * Convert a list block into plain paragraphs (one per li). A numbered list keeps its numbers as text.
 * @param {string} block
 * @returns {string[]}
 */
function listBlockToParagraphs(block) {
  const ordered = /^<ol\b/i.test(String(block || '').trim())
  const inner = unwrapTag(block, ordered ? 'ol' : 'ul')
  const items = []
  const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi
  let m
  while ((m = liRe.exec(inner)) != null) {
    // TipTap wraps li content in <p>; unwrap one level when present.
    let body = m[1].trim()
    const pOnly = /^<p\b[^>]*>([\s\S]*)<\/p>$/i.exec(body)
    if (pOnly) body = pOnly[1].trim()
    // Drop task-list chrome if present.
    body = body
      .replace(/<label\b[^>]*>[\s\S]*?<\/label>/gi, '')
      .replace(/<input\b[^>]*>/gi, '')
      .trim()
      // A to-do's words sit in a <div>: left there, the line becomes <p><div><p>.
      .replace(/^<div>\s*<p\b[^>]*>([\s\S]*)<\/p>\s*<\/div>$/i, '$1')
    // A bullet carries no information a sticky needs; the order of a numbered list does.
    if (body) items.push(`<p>${ordered ? `${items.length + 1}. ` : ''}${body}</p>`)
  }
  return items.length ? items : ['<p></p>']
}

function stripStickyHeading(trimmed, tag) {
  const inner = unwrapTag(trimmed, tag).trim()
  if (!inner) return null
  // Avoid double-wrapping if the heading was already <strong>…</strong>.
  const alreadyStrong = /^<strong\b[\s\S]*<\/strong>$/i.test(inner)
  return alreadyStrong ? `<p>${inner}</p>` : `<p><strong>${inner}</strong></p>`
}

function stripStickyBlockquote(trimmed, authored) {
  const inner = unwrapTag(trimmed, 'blockquote').trim()
  const nested = splitTopLevelBlocks(inner)
  if (nested.length) {
    const out = []
    for (const n of nested) {
      const stripped = stripToStickyHtml(n, { authored })
      if (stripped) out.push(...splitTopLevelBlocks(stripped))
    }
    return out
  }
  return inner ? [`<p>${inner}</p>`] : []
}

function stripStickyBlock(trimmed, authored) {
  const heading = HEADING_OPEN_RE.exec(trimmed)
  if (heading) {
    const p = stripStickyHeading(trimmed, heading[1])
    return p ? [p] : []
  }
  if (LIST_OPEN_RE.test(trimmed)) return listBlockToParagraphs(trimmed)
  if (BLOCKQUOTE_OPEN_RE.test(trimmed)) return stripStickyBlockquote(trimmed, authored)
  return [trimmed]
}

/**
 * Strip sticky-forbidden block structure. Keeps marks (strong/em/mark/a/code).
 * Headings become paragraphs with <strong> so emphasis survives without H-size.
 *
 * @param {string} html
 * @param {{ authored?: boolean }} [opts]
 * @returns {string}
 */
export function stripToStickyHtml(html, { authored = false } = {}) {
  const raw = String(html ?? '').trim()
  if (!raw) return ''

  const normalize = authored ? normalizeAuthoredRichHtml : normalizeRichHtml
  const blocks = splitTopLevelBlocks(normalize(raw))
  const out = []
  for (const block of blocks) {
    const trimmed = block.trim()
    if (trimmed) out.push(...stripStickyBlock(trimmed, authored))
  }
  return normalize(out.join(''))
}

/**
 * Apply sticky richness to content props. No-op when richness is rich.
 *
 * @param {{ content?: string, htmlContent?: string | null | undefined }} props
 * @param {ContentRichness} richness
 * @param {{ authored?: boolean }} [opts]
 * @returns {{ content?: string, htmlContent?: string }}
 */
export function applyContentRichness(props, richness, { authored = false } = {}) {
  const next = { ...props }
  if (richness !== 'sticky') return next

  if (typeof next.htmlContent === 'string' && next.htmlContent) {
    const stripped = stripToStickyHtml(next.htmlContent, { authored })
    if (!stripped || stripped === '<p></p>') delete next.htmlContent
    else next.htmlContent = stripped
  }

  return next
}
