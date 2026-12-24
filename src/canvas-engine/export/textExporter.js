/**
 * A6 Canvas Engine — Text Exporter
 *
 * Extracts text content from selected shapes and exports as plain text
 * or lightweight Markdown. This is A6's unique differentiator as a thinking
 * space: brainstorm on canvas, then copy clean text into Slack/Notion/docs.
 *
 * Supports:
 *  - note, text shapes → plain text or basic HTML content
 *  - document shapes → rich HTML converted to Markdown
 *  - frame shapes → frame label as heading, children as content
 *  - arrow shapes → label text if present
 *  - portal shapes → label + href
 *  - primitive shapes → label text if present
 *
 * Text-less shapes (image, unlabeled primitive, draw) are silently skipped.
 */
import { useCanvasStore } from '../core/store'
import { expandFrameSelection, writeTextToClipboard, showExportToast } from './exportUtils'
import { isMindNode, mm, exportOutline } from '../mindmap'
import { inertHtmlBody } from '../utils/inertHtml'

// ── HTML → Markdown conversion (lightweight, no dependencies) ───────────────

/**
 * Convert TipTap HTML to Markdown. Handles the subset TipTap produces:
 * headings, bold, italic, underline, lists, task lists, links, paragraphs.
 */
function htmlToMarkdown(html) {
  if (!html) return ''

  const div = inertHtmlBody(html)

  return nodeToMarkdown(div).trim()
}

/** Tags that wrap their children in fixed text before and after. */
const WRAPS = new Map([
  ['h1', ['# ', '\n\n']],
  ['h2', ['## ', '\n\n']],
  ['h3', ['### ', '\n\n']],
  ['h4', ['#### ', '\n\n']],
  ['h5', ['##### ', '\n\n']],
  ['h6', ['###### ', '\n\n']],
  ['p', ['', '\n\n']],
  ['strong', ['**', '**']],
  ['b', ['**', '**']],
  ['em', ['*', '*']],
  ['i', ['*', '*']],
  ['s', ['~~', '~~']],
  ['strike', ['~~', '~~']],
  ['del', ['~~', '~~']],
  ['code', ['`', '`']],
  ['div', ['', '\n']],
])

function linkToMarkdown(node, children) {
  const href = node.getAttribute('href')
  return href ? `[${children()}](${href})` : children()
}

function collectTableRows(tableNode) {
  const rows = []
  for (const child of Array.from(tableNode.children)) {
    const tag = child.tagName.toLowerCase()
    if (tag === 'tr') rows.push(child)
    else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
      for (const inner of Array.from(child.children)) {
        if (inner.tagName.toLowerCase() === 'tr') rows.push(inner)
      }
    }
  }
  return rows
}

function tableCellAlign(cell) {
  const raw = String(cell.style?.textAlign || cell.getAttribute('align') || '').trim().toLowerCase()
  return raw === 'center' || raw === 'right' || raw === 'left' ? raw : null
}

function alignDivider(align) {
  if (align === 'center') return ':---:'
  if (align === 'right') return '---:'
  if (align === 'left') return ':---'
  return '---'
}

function readTableRowCells(tr) {
  const cells = []
  for (const cell of Array.from(tr.children)) {
    const tag = cell.tagName.toLowerCase()
    if (tag !== 'th' && tag !== 'td') continue
    const raw = Array.from(cell.childNodes).map((c) => nodeToMarkdown(c, 0)).join('')
    const text = raw.trim().replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|')
    cells.push({ text, align: tableCellAlign(cell) })
  }
  return cells
}

function formatTableRow(cells, colCount) {
  return `| ${Array.from({ length: colCount }, (_, i) => cells[i]?.text ?? '').join(' | ')} |`
}

function tableToMarkdown(node) {
  const rows = collectTableRows(node).map(readTableRowCells).filter((r) => r.length > 0)
  if (!rows.length) return ''
  const colCount = Math.max(...rows.map((r) => r.length))
  const aligns = Array.from({ length: colCount }, (_, i) => rows[0][i]?.align ?? rows[1]?.[i]?.align ?? null)
  const lines = [
    formatTableRow(rows[0], colCount),
    `| ${aligns.map(alignDivider).join(' | ')} |`,
    ...rows.slice(1).map((row) => formatTableRow(row, colCount)),
  ]
  return `${lines.join('\n')}\n\n`
}

function collectListItemParts(container, depth, bodyParts, nestedLists) {
  for (const child of Array.from(container.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const tag = child.tagName.toLowerCase()
      if (tag === 'ul' || tag === 'ol') {
        nestedLists.push(formatList(child, tag === 'ol', depth + 1))
        continue
      }
      if (tag === 'div' && child.querySelector('ul, ol')) {
        collectListItemParts(child, depth, bodyParts, nestedLists)
        continue
      }
    }
    bodyParts.push(nodeToMarkdown(child, depth))
  }
}

function listItemToMarkdown(node, _children, depth = 0) {
  const bodyParts = []
  const nestedLists = []
  collectListItemParts(node, depth, bodyParts, nestedLists)
  const body = bodyParts.join('').trim()
  // Task list items have data-checked attribute
  const head = node.hasAttribute('data-checked')
    ? `${node.getAttribute('data-checked') === 'true' ? '[x]' : '[ ]'} ${body}`
    : body
  if (!nestedLists.length) return head
  return `${head}\n${nestedLists.join('').replace(/\n+$/, '')}`
}

function quoteToMarkdown(_node, children) {
  const lines = children().trim().split('\n')
  return lines.map(l => `> ${l}`).join('\n') + '\n\n'
}

/** Tags with a rule of their own. Any other tag (u included: Markdown has no underline) keeps only its children. */
const ELEMENT_RULES = new Map([
  ['br', () => '\n'],
  ['a', linkToMarkdown],
  ['ul', (node, _children, depth) => formatList(node, false, depth)],
  ['ol', (node, _children, depth) => formatList(node, true, depth)],
  ['li', listItemToMarkdown],
  ['table', tableToMarkdown],
  ['blockquote', quoteToMarkdown],
  ['pre', (node) => `\`\`\`\n${node.textContent}\n\`\`\`\n\n`],
  ['hr', () => '---\n\n'],
])

function elementToMarkdown(node, listDepth = 0) {
  const tag = node.tagName.toLowerCase()
  const children = () => Array.from(node.childNodes).map((c) => nodeToMarkdown(c, listDepth)).join('')
  const wrap = WRAPS.get(tag)
  if (wrap) return `${wrap[0]}${children()}${wrap[1]}`
  const rule = ELEMENT_RULES.get(tag)
  return rule ? rule(node, children, listDepth) : children()
}

function nodeToMarkdown(node, listDepth = 0) {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent
  }

  if (node.nodeType !== Node.ELEMENT_NODE) return ''

  return elementToMarkdown(node, listDepth)
}

function formatList(listNode, ordered, depth = 0) {
  const items = Array.from(listNode.children)
  const indent = '  '.repeat(depth)
  let result = ''
  items.forEach((li, i) => {
    const prefix = ordered ? `${i + 1}. ` : '- '
    const content = nodeToMarkdown(li, depth)
    result += `${indent}${prefix}${content}\n`
  })
  return depth === 0 ? result + '\n' : result
}

const PLAIN_BLOCK_TAGS = new Set([
  'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'li', 'blockquote', 'ul', 'ol', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'pre', 'hr',
])

function isPlainBlock(node) {
  return node?.nodeType === Node.ELEMENT_NODE && PLAIN_BLOCK_TAGS.has(node.tagName.toLowerCase())
}

function tableRowToPlain(tr) {
  const cells = []
  for (const cell of Array.from(tr.children)) {
    const tag = cell.tagName.toLowerCase()
    if (tag !== 'th' && tag !== 'td') continue
    cells.push(joinChildrenPlain(cell).replace(/\s*\n+\s*/g, ' ').trim())
  }
  return cells.join('\t')
}

function elementToPlain(node) {
  const tag = node.tagName.toLowerCase()
  if (tag === 'br') return '\n'
  if (tag === 'hr') return ''
  if (tag === 'pre') return node.textContent
  if (tag === 'tr') return tableRowToPlain(node)
  return joinChildrenPlain(node)
}

function joinChildrenPlain(parent) {
  let out = ''
  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      if (/^\s*$/.test(child.textContent) && (isPlainBlock(child.previousSibling) || isPlainBlock(child.nextSibling))) {
        continue
      }
      out += child.textContent
      continue
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue
    const chunk = elementToPlain(child)
    if (!chunk) continue
    if (isPlainBlock(child)) {
      if (out && !out.endsWith('\n')) out += '\n'
      out += chunk
      if (!out.endsWith('\n')) out += '\n'
    } else {
      out += chunk
    }
  }
  return out
}

/**
 * Strip HTML tags and return block-aware plain text (tab-separated table rows).
 */
function htmlToPlain(html) {
  if (!html) return ''
  return joinChildrenPlain(inertHtmlBody(html)).trim()
}

// ── Shape text extraction ───────────────────────────────────────────────────

function noteText(shape) {
  const html = shape.props.htmlContent
  const plain = shape.props.content || ''
  if (html) {
    return { text: htmlToPlain(html) || plain, markdown: htmlToMarkdown(html) || plain }
  }
  return { text: plain, markdown: plain }
}

function documentText(shape) {
  // Prefer htmlContent if a legacy/corrupt mirror still holds rich HTML; else content (A6-339).
  const html = shape.props.htmlContent || shape.props.content || ''
  const title = shape.props.title
  const md = htmlToMarkdown(html)
  const plain = htmlToPlain(html)
  const titlePrefix = title && title !== 'Untitled' ? `${title}\n\n` : ''
  const titleMdPrefix = title && title !== 'Untitled' ? `# ${title}\n\n` : ''
  return { text: titlePrefix + plain, markdown: titleMdPrefix + md }
}

function arrowText(shape) {
  const label = shape.props.label || ''
  return label ? { text: label, markdown: label } : null
}

function portalText(shape) {
  const label = shape.props.label || ''
  const href = shape.props.href || ''
  if (!label && !href) return null
  return {
    text: href ? `${label} (${href})` : label,
    markdown: href ? `[${label}](${href})` : label,
  }
}

function frameText(shape) {
  const label = shape.props.label || ''
  return label ? { text: label, markdown: `## ${label}` } : null
}

function primitiveText(shape) {
  const label = shape.props?.label?.trim() || ''
  return label ? { text: label, markdown: label } : null
}

/** Each text-bearing shape type's reader. Other types have no text. */
const SHAPE_TEXT = new Map([
  ['note', noteText],
  ['text', noteText],
  ['document', documentText],
  ['arrow', arrowText],
  ['portal', portalText],
  ['frame', frameText],
  ['primitive', primitiveText],
])

/**
 * Extract text content from a single shape.
 * Returns { text, markdown } where text is plain and markdown has formatting.
 */
function extractShapeText(shape) {
  const read = SHAPE_TEXT.get(shape.type)
  return read ? read(shape) : null
}

// ── Public API ──────────────────────────────────────────────────────────────

/** Mind-maps export as an indented outline: any selected node of a map yields that whole map's outline, once. */
function mindMapOutlines(expandedIds, shapes) {
  const mapIds = []
  for (const id of expandedIds) {
    const s = shapes[id]
    if (isMindNode(s) && !mapIds.includes(mm(s).mapId)) mapIds.push(mm(s).mapId)
  }
  return mapIds.map(mapId => exportOutline(shapes, mapId))
}

/** The other shapes in reading order: top-to-bottom, then left-to-right. */
function readingOrder(expandedIds, shapes) {
  return expandedIds
    .map(id => shapes[id])
    .filter(s => s && !isMindNode(s))
    .sort((a, b) => {
      const dy = a.y - b.y
      if (Math.abs(dy) > 20) return dy
      return a.x - b.x
    })
}

/** A frame child's frame label, as a section header, the first time that frame comes up. */
function frameHeader(shape, shapes, seenFrameLabels, format) {
  if (!shape.parentId || shapes[shape.parentId]?.type !== 'frame') return null
  const frame = shapes[shape.parentId]
  const frameLabel = frame.props.label || ''
  if (!frameLabel || seenFrameLabels.has(frame.id)) return null
  seenFrameLabels.add(frame.id)
  return format === 'markdown' ? `## ${frameLabel}\n` : `${frameLabel}\n${'─'.repeat(frameLabel.length)}`
}

/**
 * Extract text from selected shapes. Shapes are sorted top-to-bottom, left-to-right
 * (reading order). Frames become section headings.
 *
 * @param {Set|Array} selectedIds
 * @param {'markdown'|'plain'} format
 * @returns {string}
 */
export function extractTextFromSelection(selectedIds, format = 'markdown') {
  const store = useCanvasStore.getState()
  const shapes = store.shapes
  const ids = selectedIds instanceof Set ? [...selectedIds] : selectedIds
  if (!ids.length) return ''

  const expandedIds = expandFrameSelection(ids, shapes)
  const parts = mindMapOutlines(expandedIds, shapes)
  const seenFrameLabels = new Set()

  for (const shape of readingOrder(expandedIds, shapes)) {
    const header = frameHeader(shape, shapes, seenFrameLabels, format)
    if (header !== null) parts.push(header)

    const extracted = extractShapeText(shape)
    if (!extracted) continue

    // Skip frame labels already emitted as section headers above, and record visited frames.
    if (shape.type === 'frame') {
      if (seenFrameLabels.has(shape.id)) continue
      seenFrameLabels.add(shape.id)
    }

    parts.push(format === 'markdown' ? extracted.markdown : extracted.text)
  }

  return parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Copy selected shapes' text content to clipboard.
 */
export async function copySelectionAsText(selectedIds) {
  const text = extractTextFromSelection(selectedIds, 'markdown')
  if (!text) {
    showExportToast('No text to copy')
    return false
  }
  const ok = await writeTextToClipboard(text)
  showExportToast(ok ? 'Copied as text' : 'Failed to copy text')
  return ok
}
