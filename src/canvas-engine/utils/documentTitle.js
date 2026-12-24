/**
 * The label a document shows above it when nobody gave it a title: the start of
 * its first line, cut at a word and marked with an ellipsis, never left hanging
 * in the middle of a phrase ("Draft intro for").
 */

const LEAD_WORDS = 7
const KEPT_WORDS = 6
const MAX_CHARS = 48
// Words a label should not end on.
const HANGING = new Set(['a', 'an', 'the', 'for', 'to', 'of', 'and', 'or', 'but', 'with', 'in', 'on', 'at', 'by', 'from', 'as', 'is', 'we', 'i'])

const words = (text) => String(text || '').trim().replace(/\s+/g, ' ').split(' ').filter(Boolean)

/** @param {string[]} blocks the document's text blocks in order (headings, paragraphs, list items) */
export function documentTitleFromBlocks(blocks) {
  const lines = (blocks || []).map((block) => words(block).join(' ')).filter(Boolean)
  if (!lines.length) return ''
  // A document of a few words is its own label.
  const all = words(lines.join(' '))
  if (all.length <= 3) return all.join(' ')

  const lead = words(lines[0])
  if (lead.length <= LEAD_WORDS && lines[0].length <= MAX_CHARS) return lines[0].replace(/[.:;,]+$/, '')
  let kept = lead.slice(0, KEPT_WORDS)
  while (kept.length > 2 && (HANGING.has(kept[kept.length - 1].toLowerCase().replace(/[^a-z]/g, '')) || kept.join(' ').length > MAX_CHARS)) kept = kept.slice(0, -1)
  return `${kept.join(' ').replace(/[.:;,\-–—]+$/, '')}…`
}
