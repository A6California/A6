/**
 * A rewrite of a rich note or card that arrives as plain lines (or partial Markdown).
 *
 * Em often changes one phrase (a source link, a price), appends a field
 * (e.g. "Owner: Luca"), or updates numbers in a table by sending the text back
 * without full markup. Stored as is, that flattens headings, tables, bold
 * labels, bullets and links. This module preserves that structure when the
 * incoming text clearly edits the existing card, while returning null on a
 * genuinely different plain-text rewrite so stale HTML still clears cleanly.
 */
import { hasMarkdown, hasMarkdownTable, normalizeRawText } from './markdownToSafeHtml.js'
import { normalizeRichHtml } from './normalizeRichHtml.js'
import { markdownToRichHtml, markdownWithRealLists } from './realLists.js'

const ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ESCAPE_MAP[c])
const decodeEntities = (value) =>
  String(value).replace(/&(amp|lt|gt|quot|#39|nbsp);/gi, (_, name) => (
    { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' }[name.toLowerCase()]
  ))

const BARE_URL_RE = /https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/g
const HTML_TAG_RE = /<[a-z][\s\S]*?>/i
const LEADING_HEADING_RE = /^\s*(<(h[1-3])\b([^>]*)>([\s\S]*?)<\/\2>)/i
const TABLE_BLOCK_RE = /<table\b[^>]*>[\s\S]*?<\/table>/i
const TASK_LIST_RE = /\bdata-type\s*=\s*["'](?:taskList|taskItem)["']/i
const TABLE_DIVIDER_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

/** Bare http(s) addresses in plain text, as the text of safe links. Input is escaped here. */
export function linkifyPlain(text) {
  const raw = String(text ?? '')
  let out = ''
  let last = 0
  for (const match of raw.matchAll(BARE_URL_RE)) {
    out += escapeHtml(raw.slice(last, match.index))
    const url = escapeHtml(match[0])
    out += `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`
    last = match.index + match[0].length
  }
  return out + escapeHtml(raw.slice(last))
}

const plainOf = (html) => decodeEntities(String(html).replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()

function hasNestedList(html) {
  const re = /<(\/?)(ul|ol|li)\b[^>]*>/gi
  let liDepth = 0
  let listDepth = 0
  for (const match of html.matchAll(re)) {
    const closing = match[1] === '/'
    const tag = match[2].toLowerCase()
    if (tag === 'li') {
      liDepth = closing ? Math.max(0, liDepth - 1) : liDepth + 1
    } else if (!closing) {
      if (liDepth > 0 || listDepth > 0) return true
      listDepth += 1
    } else {
      listDepth = Math.max(0, listDepth - 1)
    }
  }
  return false
}

/** The text blocks of rich HTML in reading order: headings, paragraphs and list items. */
function blocksOf(html) {
  const source = String(html)
  if (TABLE_BLOCK_RE.test(source) || TASK_LIST_RE.test(source) || hasNestedList(source)) return null
  const flat = source.replace(/<li([^>]*)>\s*<p>([\s\S]*?)<\/p>\s*<\/li>/gi, '<li$1>$2</li>')
  const blocks = []
  const re = /<(\/?)(ul|ol)\b[^>]*>|<(h[1-6]|p|li)\b([^>]*)>([\s\S]*?)<\/\3>/gi
  let currentList = null
  for (const match of flat.matchAll(re)) {
    if (match[2]) {
      currentList = match[1] === '/' ? null : match[2].toLowerCase()
      continue
    }
    // A paragraph holding line breaks carries several lines; this rewrite does not map those.
    if (/<br\s*\/?>/i.test(match[5])) return null
    const tag = match[3].toLowerCase()
    blocks.push({
      tag,
      attrs: match[4],
      inner: match[5],
      plain: plainOf(match[5]),
      ...(tag === 'li' ? { listTag: currentList || 'ul' } : {}),
    })
  }
  return blocks
}

/** The leading bold label of a block's inner HTML, as { html, plain }, or null. */
function boldLead(inner) {
  const lead = /^\s*<(strong|b)>([\s\S]*?)<\/\1>/i.exec(inner)
  return lead ? { html: lead[0], plain: plainOf(lead[2]) } : null
}

/** One new line inside an old block: unchanged, keeping its bold label, bold throughout, or plain. */
function innerFor(block, line) {
  if (plainOf(line) === block.plain) return block.inner
  const lead = boldLead(block.inner)
  if (lead && lead.plain && line.startsWith(lead.plain)) {
    const rest = line.slice(lead.plain.length)
    return `${lead.html}${linkifyPlain(rest)}`
  }
  if (lead && lead.plain === block.plain) return `<strong>${linkifyPlain(line)}</strong>`
  return linkifyPlain(line)
}

/**
 * The rich HTML for `newText` in the shape of `oldHtml`, or null when the new
 * text is not plain lines that match the old blocks one for one.
 */
export function rewriteKeepingBlocks(oldHtml, newText) {
  if (typeof oldHtml !== 'string' || !/<(strong|b|em|a|ul|ol|li|h[1-6])\b/i.test(oldHtml)) return null
  const lines = String(newText ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const blocks = blocksOf(oldHtml)
  if (!blocks || !blocks.length || blocks.length !== lines.length) return null

  const rebuilt = blocks.map((block, i) => ({ ...block, html: `<${block.tag}${block.attrs}>${innerFor(block, lines[i])}</${block.tag}>` }))
  // Rejoin list items into their owning list kind (ol vs ul), preserving mixed lists.
  const out = []
  let items = []
  let openListTag = null
  const closeList = () => {
    if (items.length) out.push(`<${openListTag}>${items.join('')}</${openListTag}>`)
    items = []
    openListTag = null
  }
  for (const block of rebuilt) {
    if (block.tag === 'li') {
      const tag = block.listTag || 'ul'
      if (openListTag && openListTag !== tag) closeList()
      openListTag = tag
      items.push(block.html)
    } else {
      closeList()
      out.push(block.html)
    }
  }
  closeList()
  return out.join('')
}

function leadingHeadingOf(html) {
  const match = LEADING_HEADING_RE.exec(String(html ?? ''))
  if (!match) return null
  return {
    html: match[1],
    tag: match[2].toLowerCase(),
    plain: plainOf(match[4]),
    end: match[0].length,
  }
}

function splitFirstNonEmptyLine(text) {
  const lines = String(text ?? '').split('\n')
  const firstIdx = lines.findIndex((line) => line.trim() !== '')
  if (firstIdx === -1) return null
  return {
    firstLine: lines[firstIdx].trim(),
    rest: lines.slice(firstIdx + 1).join('\n').trim(),
  }
}

function formatBodyAfterHeading(oldRestHtml, restText) {
  if (!restText) return ''
  const hasMd = hasMarkdown(restText.replace(BARE_URL_RE, ''))
  if (!hasMd && oldRestHtml) {
    const exact = rewriteKeepingBlocks(oldRestHtml, restText)
    if (exact) return exact
    const restLines = restText.split('\n').map((line) => line.trim()).filter(Boolean)
    const oldBlocks = blocksOf(oldRestHtml)
    if (oldBlocks && oldBlocks.length && restLines.length > oldBlocks.length) {
      const prefix = restLines.slice(0, oldBlocks.length)
      const overlap = prefix.filter((line, i) => {
        if (plainOf(line) === oldBlocks[i].plain) return true
        const lead = boldLead(oldBlocks[i].inner)
        return Boolean(lead?.plain && line.startsWith(lead.plain))
      }).length
      if (overlap >= Math.ceil(oldBlocks.length / 2)) {
        const kept = rewriteKeepingBlocks(oldRestHtml, prefix.join('\n'))
        const extra = markdownToRichHtml(restLines.slice(oldBlocks.length).join('\n\n'))
        if (kept) return `${kept}${extra}`
      }
    }
  }
  return markdownToRichHtml(restText)
}

function rewriteWithLeadingHeading(oldHtml, raw) {
  const heading = leadingHeadingOf(oldHtml)
  if (!heading || !heading.plain) return null
  const split = splitFirstNonEmptyLine(raw)
  if (!split || /^#{1,3}\s+/.test(split.firstLine)) return null
  if (plainOf(split.firstLine) !== heading.plain) return null
  const oldRestHtml = oldHtml.slice(heading.end).trim()
  return `${heading.html}${formatBodyAfterHeading(oldRestHtml, split.rest)}`
}

function alignAttrOf(attrs) {
  const match = /text-align\s*:\s*(left|center|right)/i.exec(String(attrs ?? ''))
  return match ? ` style="text-align:${match[1].toLowerCase()}"` : ''
}

function extractHtmlCells(rowHtml) {
  const cells = []
  for (const match of String(rowHtml).matchAll(/<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const inner = match[3].trim()
    cells.push({
      tag: match[1].toLowerCase(),
      alignAttr: alignAttrOf(match[2]),
      plain: plainOf(inner),
      bold: /^<(strong|b)\b[^>]*>[\s\S]*<\/\1>$/i.test(inner),
    })
  }
  return cells
}

function isNumericToken(value) {
  const trimmed = String(value ?? '').trim()
  if (!trimmed) return false
  return /\d/.test(trimmed) || /^[-—–]$|^N\/A$/i.test(trimmed)
}

function detectTableShape(dataRows, colCount) {
  const numericCols = []
  for (let col = 0; col < colCount; col += 1) {
    const values = dataRows.map((row) => row.cells[col]).filter(Boolean)
    if (values.length && values.every(isNumericToken)) numericCols.push(col)
  }
  const lastMulti = dataRows.some((row) => (row.cells[colCount - 1] || '').includes(' '))
  const leadSingle = dataRows.every((row) => row.cells.slice(0, colCount - 1).every((cell) => !cell.includes(' ')))
  return { numericCols, multiWordCol: lastMulti && leadSingle ? 'last' : 'first' }
}

function parseOldTable(html) {
  const tableMatch = TABLE_BLOCK_RE.exec(String(html ?? ''))
  if (!tableMatch) return null
  const rows = []
  for (const tr of tableMatch[0].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = extractHtmlCells(tr[1])
    if (cells.length) rows.push({ raw: tr[0], cells })
  }
  if (!rows.length) return null
  const headerCells = rows[0].cells
  const colCount = headerCells.length
  const headers = headerCells.map((cell) => cell.plain)
  const aligns = headerCells.map((cell, i) => cell.alignAttr || rows[1]?.cells[i]?.alignAttr || '')
  const headerRowHtml = `<tr>${headerCells.map((cell, i) => `<th${aligns[i]}>${escapeHtml(cell.plain)}</th>`).join('')}</tr>`
  const oldRows = rows.slice(1).map((row) => ({
    cells: Array.from({ length: colCount }, (_, i) => row.cells[i]?.plain ?? ''),
    bold: row.cells.length > 0 && row.cells.every((cell) => cell.bold),
  }))
  const { numericCols, multiWordCol } = detectTableShape(oldRows, colCount)
  return { headers, colCount, aligns, headerRowHtml, oldRows, numericCols, multiWordCol }
}

function normalizeHeaderCandidate(line) {
  return String(line ?? '')
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .replace(/[|\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function matchesTableHeader(line, headers) {
  const expected = headers.join(' ').replace(/\s+/g, ' ').trim().toLowerCase()
  return Boolean(expected) && normalizeHeaderCandidate(line) === expected
}

function matchesNumericCols(cells, numericCols) {
  if (!numericCols.length) return true
  return numericCols.every((col) => isNumericToken(cells[col]))
}

function matchKnownFirstColumn(trimmed, table) {
  const known = [...new Set(table.oldRows.map((row) => row.cells[0]).filter((name) => name && name.includes(' ')))]
    .sort((a, b) => b.length - a.length)
  for (const label of known) {
    if (!trimmed.startsWith(`${label} `)) continue
    const rest = trimmed.slice(label.length).trim().split(/\s+/)
    if (rest.length === table.colCount - 1) return [label, ...rest]
  }
  return null
}

function splitSpaceTableRow(trimmed, table) {
  const tokens = trimmed.split(/\s+/)
  const { colCount, numericCols, multiWordCol } = table
  if (tokens.length < colCount) return null
  if (tokens.length === colCount) return matchesNumericCols(tokens, numericCols) ? tokens : null
  const byKnown = matchKnownFirstColumn(trimmed, table)
  if (byKnown) return byKnown
  if (multiWordCol === 'last') {
    const candidate = [...tokens.slice(0, colCount - 1), tokens.slice(colCount - 1).join(' ')]
    return matchesNumericCols(candidate, numericCols) ? candidate : null
  }
  if (!numericCols.length) return null
  const splitAt = tokens.length - (colCount - 1)
  const candidate = [tokens.slice(0, splitAt).join(' '), ...tokens.slice(splitAt)]
  return matchesNumericCols(candidate, numericCols) ? candidate : null
}

function parsePlainTableRow(line, table) {
  const trimmed = String(line ?? '').trim()
  if (!trimmed) return null
  if (trimmed.includes('\t')) {
    const cells = trimmed.split('\t').map((cell) => cell.trim())
    return cells.length === table.colCount ? cells : null
  }
  if (trimmed.includes('|')) {
    const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
    return cells.length === table.colCount ? cells : null
  }
  if (/ {2,}/.test(trimmed)) {
    const cells = trimmed.split(/ {2,}/).map((cell) => cell.trim())
    if (cells.length === table.colCount) return cells
  }
  return splitSpaceTableRow(trimmed, table)
}

function renderPlainTableHtml(table, parsedRows) {
  const boldFirstCells = new Set(table.oldRows.filter((row) => row.bold).map((row) => row.cells[0].toLowerCase()))
  const bodyHtml = parsedRows.map((cells) => {
    const isBold = boldFirstCells.has(String(cells[0] ?? '').toLowerCase())
    const tds = cells.map((cell, col) => {
      const content = isBold ? `<strong>${linkifyPlain(cell)}</strong>` : linkifyPlain(cell)
      return `<td${table.aligns[col] || ''}>${content}</td>`
    })
    return `<tr>${tds.join('')}</tr>`
  }).join('')
  return `<table><thead>${table.headerRowHtml}</thead><tbody>${bodyHtml}</tbody></table>`
}

function formatBeforeTable(oldHtml, beforeText) {
  if (!beforeText.trim()) return ''
  return rewriteWithLeadingHeading(oldHtml, beforeText) || markdownToRichHtml(beforeText)
}

function rewriteKeepingTable(oldHtml, raw) {
  const table = parseOldTable(oldHtml)
  if (!table) return null
  const lines = raw.split('\n')
  const headerIdx = lines.findIndex((line) => matchesTableHeader(line, table.headers))
  if (headerIdx === -1) return null

  let cursor = headerIdx + 1
  if (cursor < lines.length && TABLE_DIVIDER_RE.test(lines[cursor])) cursor += 1
  const parsedRows = []
  while (cursor < lines.length) {
    if (!lines[cursor].trim()) break
    const row = parsePlainTableRow(lines[cursor], table)
    if (!row) break
    parsedRows.push(row)
    cursor += 1
  }
  if (!parsedRows.length) return null

  const beforeHtml = formatBeforeTable(oldHtml, lines.slice(0, headerIdx).join('\n'))
  const tableHtml = renderPlainTableHtml(table, parsedRows)
  const afterText = lines.slice(cursor).join('\n').trim()
  const afterHtml = afterText ? markdownToRichHtml(afterText) : ''
  return `${beforeHtml}${tableHtml}${afterHtml}`
}

/**
 * Preserve rich card HTML (tables, leading headings, bold labels, lists) when
 * an update arrives as plain text or partial Markdown. Returns normalized HTML,
 * or null when the update is a genuinely different plain-text rewrite.
 */
export function preserveRichCardHtml(oldHtml, newText) {
  if (typeof oldHtml !== 'string' || !oldHtml.trim()) return null
  // A line that opens with a typed list mark is a list line, not words to keep in an old block.
  const raw = markdownWithRealLists(normalizeRawText(newText))
  if (!raw.trim() || HTML_TAG_RE.test(raw)) return null

  if (TABLE_BLOCK_RE.test(oldHtml)) {
    if (hasMarkdownTable(raw)) {
      const withHeading = rewriteWithLeadingHeading(oldHtml, raw)
      return normalizeRichHtml(withHeading || markdownToRichHtml(raw))
    }
    const keptTable = rewriteKeepingTable(oldHtml, raw)
    if (keptTable) return normalizeRichHtml(keptTable)
  }

  const keptHeading = rewriteWithLeadingHeading(oldHtml, raw)
  if (keptHeading) return normalizeRichHtml(keptHeading)

  if (hasMarkdown(raw.replace(BARE_URL_RE, ''))) {
    return normalizeRichHtml(markdownToRichHtml(raw))
  }

  const keptBlocks = rewriteKeepingBlocks(oldHtml, raw)
  return keptBlocks ? normalizeRichHtml(keptBlocks) : null
}
