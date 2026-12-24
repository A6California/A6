/**
 * Convert rich note-card HTML (headings, tables, lists, inline marks) back to
 * clean Markdown so Em sees headings (`###`) and pipe tables (`| a | b |`) when
 * reading the board and naturally writes Markdown back on update.
 */
import { splitTopLevelBlocks } from './normalizeRichHtml.js'
import { defaultNoteVariant } from './stickyRichness.js'

const RICH_CARD_STRUCTURE_RE = /<(?:h[1-3]|table)\b/i

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

export function decodeHtmlEntities(value) {
  return String(value ?? '').replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (full, body) => {
    if (body[0] !== '#') return NAMED_ENTITIES[body.toLowerCase()] ?? full
    const code = /^#x/i.test(body) ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
    try { return String.fromCodePoint(code) } catch { return full }
  })
}

/** True when HTML carries block structure (headings or tables) that plain text loses. */
export function hasRichCardStructure(html) {
  return typeof html === 'string' && RICH_CARD_STRUCTURE_RE.test(html)
}

function inlineHtmlToMarkdown(html, { singleLine = false } = {}) {
  let out = String(html ?? '')
  out = out.replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
    const label = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).trim()
    const url = decodeHtmlEntities(href).trim()
    if (!url) return label
    return !label || label === url ? url : `[${label}](${url})`
  })
  out = out.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**')
  out = out.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*')
  out = out.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, '`$1`')
  out = out.replace(/<br\s*\/?>/gi, singleLine ? ' ' : '\n')
  out = out.replace(/<[^>]+>/g, '')
  out = decodeHtmlEntities(out)
  if (singleLine) return out.replace(/\s+/g, ' ').trim()
  return out
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .trim()
}

function cellAlignment(attrs) {
  const match = /text-align\s*:\s*(left|center|right)/i.exec(String(attrs ?? ''))
  return match ? match[1].toLowerCase() : null
}

function alignRule(align) {
  if (align === 'center') return ':---:'
  if (align === 'right') return '---:'
  if (align === 'left') return ':---'
  return '---'
}

function parseTableRow(rowHtml) {
  const cells = []
  const re = /<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi
  for (const match of rowHtml.matchAll(re)) {
    cells.push({
      text: inlineHtmlToMarkdown(match[3], { singleLine: true }).replace(/\|/g, '\\|'),
      align: cellAlignment(match[2]),
    })
  }
  return cells
}

function tableHtmlToMarkdown(tableHtml) {
  const rows = []
  for (const match of String(tableHtml).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = parseTableRow(match[1])
    if (cells.length) rows.push(cells)
  }
  if (!rows.length) return ''
  const colCount = Math.max(...rows.map((row) => row.length))
  const pad = (row) => Array.from({ length: colCount }, (_, i) => row[i]?.text ?? '')
  const aligns = Array.from({ length: colCount }, (_, i) => rows[0][i]?.align ?? rows[1]?.[i]?.align ?? null)
  const formatRow = (vals) => `| ${vals.join(' | ')} |`
  const out = [
    formatRow(pad(rows[0])),
    formatRow(aligns.map(alignRule)),
    ...rows.slice(1).map((row) => formatRow(pad(row))),
  ]
  return out.join('\n')
}

function listHtmlToMarkdown(listHtml, ordered) {
  const items = []
  let idx = 0
  for (const match of String(listHtml).matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    idx += 1
    const body = match[1].replace(/^\s*<p\b[^>]*>([\s\S]*?)<\/p>\s*$/i, '$1')
    const text = inlineHtmlToMarkdown(body, { singleLine: true })
    if (text) items.push(ordered ? `${idx}. ${text}` : `- ${text}`)
  }
  return items.join('\n')
}

function blockHtmlToMarkdown(block) {
  const trimmed = String(block ?? '').trim()
  if (!trimmed) return ''
  const heading = /^<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>$/i.exec(trimmed)
  if (heading) {
    const level = Math.min(3, Number(heading[1]))
    const text = inlineHtmlToMarkdown(heading[2], { singleLine: true })
    return text ? `${'#'.repeat(level)} ${text}` : ''
  }
  if (/^<table\b/i.test(trimmed)) return tableHtmlToMarkdown(trimmed)
  if (/^<ul\b/i.test(trimmed)) return listHtmlToMarkdown(trimmed, false)
  if (/^<ol\b/i.test(trimmed)) return listHtmlToMarkdown(trimmed, true)
  if (/^<blockquote\b/i.test(trimmed)) {
    const inner = trimmed.replace(/^<blockquote\b[^>]*>|<\/blockquote>$/gi, '')
    const text = inlineHtmlToMarkdown(inner)
    return text ? text.split('\n').map((line) => `> ${line}`).join('\n') : ''
  }
  return inlineHtmlToMarkdown(trimmed)
}

/** Convert rich card HTML into clean Markdown preserving headings, tables, lists and marks. */
export function richHtmlToMarkdown(html) {
  if (typeof html !== 'string' || !html.trim()) return ''
  return splitTopLevelBlocks(html)
    .map(blockHtmlToMarkdown)
    .filter(Boolean)
    .join('\n\n')
}

/** Markdown text for a rich note card (`variant !== 'sticky'`) holding headings or a table, else null. */
export function richCardMarkdownForShape(shape) {
  if (shape?.type !== 'note') return null
  if (defaultNoteVariant(shape.props) === 'sticky') return null
  const html = shape.props?.htmlContent
  if (!hasRichCardStructure(html)) return null
  return richHtmlToMarkdown(html) || null
}
