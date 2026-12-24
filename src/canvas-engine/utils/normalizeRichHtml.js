/**
 * Normalize TipTap/ProseMirror HTML before persisting to shape props.
 *
 * TipTap often appends a trailing empty <p></p>, and Em-authored notes
 * frequently include an empty paragraph between a lead sentence and a list.
 * Those empty blocks render as real blank lines via `p:empty { min-height: 1lh }`.
 * Users who delete that gap expect it to stay gone across blur/re-edit.
 */

import { sanitizeRichHtml } from './sanitizeRichHtml.js'

const EMPTY_P_RE = /^<p>(?:\s|&nbsp;|<br\s*\/?>)*<\/p>$/i

/** Runaway paste guard for authored blank paragraphs (A6-364 blank-line path). */
const MAX_CONSECUTIVE_EMPTY_P = 20

function isEmptyParagraphHtml(html) {
  return EMPTY_P_RE.test(String(html || '').trim())
}

/**
 * Split a top-level HTML fragment into block strings without nesting.
 * Assumes TipTap getHTML() output (flat blocks: p, h1-h6, ul, ol, blockquote).
 * @param {string} html
 * @returns {string[]}
 */
export function splitTopLevelBlocks(html) {
  const input = String(html || '').trim()
  if (!input) return []
  const blocks = []
  const re = /<\/?(p|h[1-6]|ul|ol|blockquote|pre|hr|table)(?:\s[^>]*)?>/gi
  let depth = 0
  let start = 0
  let openTag = null
  let match
  while ((match = re.exec(input)) != null) {
    const tag = match[1].toLowerCase()
    const isClose = match[0].startsWith('</')
    if (!isClose) {
      if (depth === 0) {
        start = match.index
        openTag = tag
      }
      if (tag !== 'hr') depth += 1
      else if (depth === 0) blocks.push(input.slice(match.index, re.lastIndex))
      continue
    }
    if (depth > 0) depth -= 1
    if (depth === 0 && openTag) {
      blocks.push(input.slice(start, re.lastIndex))
      openTag = null
    }
  }
  return blocks.length ? blocks : [input]
}

function isListBlock(block) {
  return /^\s*<(ul|ol)\b/i.test(block)
}

/**
 * Aggressive normalizer for machine-authored / derived HTML (Em, markdown).
 * @param {string} html
 * @returns {string}
 */
export function normalizeRichHtml(html) {
  // Both normalizers clean first: what they return is stored and shown with innerHTML.
  const raw = sanitizeRichHtml(html).trim()
  if (!raw) return ''

  let blocks = splitTopLevelBlocks(raw)
  if (!blocks.length) return raw

  // Drop trailing empty paragraphs TipTap keeps for caret placement.
  while (blocks.length && isEmptyParagraphHtml(blocks[blocks.length - 1])) {
    blocks.pop()
  }

  // Remove empty paragraphs immediately before a list — these read as a
  // "ghost" blank line between a lead sentence and "1. …" / bullets.
  const next = []
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    const following = blocks[i + 1]
    if (isEmptyParagraphHtml(block) && following && isListBlock(following)) {
      continue
    }
    next.push(block)
  }
  blocks = next

  // Collapse runs of empty paragraphs to a single blank (real paragraph gap).
  const collapsed = []
  for (const block of blocks) {
    if (isEmptyParagraphHtml(block) && collapsed.length && isEmptyParagraphHtml(collapsed[collapsed.length - 1])) {
      continue
    }
    collapsed.push(block)
  }

  return collapsed.join('') || '<p></p>'
}

/**
 * Gentle normalizer for live user edits and rendering stored authored HTML.
 * Preserves leading / interior / trailing empty paragraphs; only caps runaway
 * consecutive empties so a pathological paste cannot explode shape height.
 * @param {string} html
 * @returns {string}
 */
export function normalizeAuthoredRichHtml(html) {
  const raw = sanitizeRichHtml(html).trim()
  if (!raw) return ''

  const blocks = splitTopLevelBlocks(raw)
  if (!blocks.length) return raw

  const capped = []
  let emptyRun = 0
  for (const block of blocks) {
    if (isEmptyParagraphHtml(block)) {
      emptyRun += 1
      if (emptyRun > MAX_CONSECUTIVE_EMPTY_P) continue
    } else {
      emptyRun = 0
    }
    capped.push(block)
  }

  return capped.join('') || '<p></p>'
}

/**
 * Plain-text companion for htmlContent. Avoids TipTap getText emitting
 * multiple blank lines around lists that later round-trip into empty <p>s.
 * @param {string} text
 * @returns {string}
 */
export function normalizePlainFromEditor(text) {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n+$/g, '')
}

/**
 * Gentle plain companion for user-authored editor commits.
 * Preserves blank lines and trailing newlines; caps runaway newline runs.
 * @param {string} text
 * @returns {string}
 */
export function normalizeAuthoredPlainFromEditor(text) {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{21,}/g, '\n'.repeat(20))
}
