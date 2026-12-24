/**
 * transform_content — Apply deterministic formatting transforms to shape text.
 *
 * The model sends an intent (e.g. "convert markdown to HTML", "bold all
 * instances of X"); the server executes the transform without an LLM call
 * and writes back via clientBridge.
 *
 * Document writes reuse buildContentUpdateProps (A6-290 / A6-339) so research
 * HTML stays in props.content instead of being flattened to note-style mirrors.
 */

import { assessEmptyOverwrite, buildContentUpdateProps } from './editShapeContent.js'
import { writeItemProps } from './boardStep.js'
import { highlightInkColor, resolveTextHighlightColor } from '../../../src/canvas-engine/utils/textHighlightPalette.js'

export const schema = {
  type: 'function',
  function: {
    name: 'transform_content',
    description: `Apply a formatting transformation to a shape's text content. The server performs the transform — you only specify intent, not the output.

Transforms:
- markdown_to_html: Convert markdown (headings, bold, italic, lists, links) to clean HTML.
- strip_markdown: Remove markdown syntax, keep plain text.
- bold_instances: Wrap occurrences of params.pattern in <strong> tags. Optionally set params.color for colored bold (e.g. "red").
- highlight_instances: Wrap occurrences of params.pattern in <mark> tags with optional params.color ("yellow", "blue", "pink", "green", "orange", "purple", "gray", or hex).
- underline_instances: Wrap occurrences of params.pattern in <u> tags with optional params.color.
- clear_marks: Remove existing <mark> highlights and/or <u> underlines (params.kind: "highlight" | "underline" | "all", default "highlight").

Use this instead of manually rewriting content when the user asks to "format", "clean up markdown", "make X bold", "highlight X", "underline X", or clear old highlights.`,
    parameters: {
      type: 'object',
      properties: {
        shapeId: {
          type: 'string',
          description: 'Internal ID of the shape to transform.',
        },
        transform: {
          type: 'string',
          enum: ['markdown_to_html', 'strip_markdown', 'bold_instances', 'highlight_instances', 'underline_instances', 'clear_marks'],
          description: 'Which transformation to apply.',
        },
        params: {
          type: 'object',
          description: 'Transform-specific parameters. *_instances require { pattern: "text to match" }. Optional: { color: "blue", occurrence: 1 } (0 = all matches).',
        },
      },
      required: ['shapeId', 'transform'],
    },
  },
}

export async function handler(args, ctx) {
  const { shapeId, transform, params = {} } = args
  if (!shapeId) return { error: 'shapeId is required' }
  if (!transform) return { error: 'transform is required' }

  const state = ctx.getStoreState?.()
  if (!state?.shapes) return { error: 'No canvas state available' }

  const shape = state.shapes[shapeId]
  if (!shape) return { error: `Shape ${shapeId} not found on the canvas` }
  if (!['document', 'note', 'text', 'text-document'].includes(shape.type)) {
    return { error: `Shape ${shapeId} is type "${shape.type}" — transform_content only works on document/note/text.` }
  }

  const props = shape.props || {}
  // Prefer rich htmlContent when present (heals corrupt document mirrors), else content.
  const hadHtmlContent = Boolean(props.htmlContent)
  const content = props.htmlContent || props.content || ''

  if (!content.trim()) {
    return { error: 'Shape has no text content to transform.' }
  }

  const applied = applyTransform(transform, content, params)
  if (applied.error) return { error: applied.error }
  const result = applied.result

  const emptyOverwrite = assessEmptyOverwrite(content, result)
  if (!emptyOverwrite.ok) {
    return {
      error: emptyOverwrite.message,
      code: 'empty_overwrite_refused',
      reason: emptyOverwrite.reason,
      shapeId,
      contentLength: content.length,
      nextLength: String(result || '').length,
    }
  }

  // Notes keep htmlContent + plain content; documents keep rich HTML in content (A6-339).
  const updateProps = buildContentUpdateProps(shape.type, result, { hadHtmlContent })

  console.log(`[Tool:transform_content] ${shapeId}: ${transform}, ${content.length} → ${result.length} chars`)
  const bridged = await writeItemProps(ctx, shapeId, updateProps)
  // The board refused it or never answered: say so, and keep the old body in the mirror.
  if (bridged?.error || bridged?.confirmed === false) {
    const reason = bridged.error || 'the board did not confirm it'
    return { ok: false, landed: false, reason, shapeId, transform, confirmed: false, error: reason, locked: bridged.locked }
  }

  // Keep request-scoped mirror in sync so a follow-up read/transform sees the new body.
  if (state.shapes[shapeId]) {
    state.shapes[shapeId].props = {
      ...state.shapes[shapeId].props,
      ...updateProps,
    }
  }

  return {
    transformed: shapeId,
    transform,
    contentLength: result.length,
    preview: result.slice(0, 300),
    ...(bridged?.confirmed === true ? { confirmed: true } : {}),
  }
}

// ── Transform implementations ────────────────────────────────────────────────

function markdownToHtml(md) {
  let html = md
  html = html.replace(/^#### (.+)$/gm, '<h4>$1</h4>')
  html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>')
  html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>')
  html = html.replace(/^# (.+)$/gm, '<h1>$1</h1>')

  html = html.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>')
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>')
  html = html.replace(/__(.+?)__/g, '<strong>$1</strong>')
  html = html.replace(/_(.+?)_/g, '<em>$1</em>')
  html = html.replace(/~~(.+?)~~/g, '<s>$1</s>')
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>')

  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')

  const lines = html.split('\n')
  const output = []
  let inList = false

  for (const line of lines) {
    const trimmed = line.trim()
    if (/^[-*+] /.test(trimmed)) {
      if (!inList) { output.push('<ul>'); inList = true }
      output.push(`<li>${trimmed.replace(/^[-*+] /, '')}</li>`)
    } else if (/^\d+\. /.test(trimmed)) {
      if (!inList) { output.push('<ol>'); inList = true }
      output.push(`<li>${trimmed.replace(/^\d+\. /, '')}</li>`)
    } else {
      if (inList) {
        output.push(output[output.length - 1]?.startsWith('<li>') && output.some(l => l === '<ol>') ? '</ol>' : '</ul>')
        inList = false
      }
      if (trimmed === '') {
        output.push('')
      } else if (!trimmed.startsWith('<h')) {
        output.push(`<p>${trimmed}</p>`)
      } else {
        output.push(trimmed)
      }
    }
  }
  if (inList) output.push('</ul>')

  return output.join('\n')
}

function stripMarkdown(md) {
  let text = md
  text = text.replace(/^#{1,6}\s+/gm, '')
  text = text.replace(/\*\*\*(.+?)\*\*\*/g, '$1')
  text = text.replace(/\*\*(.+?)\*\*/g, '$1')
  text = text.replace(/\*(.+?)\*/g, '$1')
  text = text.replace(/__(.+?)__/g, '$1')
  text = text.replace(/_(.+?)_/g, '$1')
  text = text.replace(/~~(.+?)~~/g, '$1')
  text = text.replace(/`([^`]+)`/g, '$1')
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
  text = text.replace(/^[-*+] /gm, '- ')
  text = text.replace(/^\d+\. /gm, '')
  return text.trim()
}

const WRAP_TAGS = Object.freeze({
  bold_instances: 'strong',
  highlight_instances: 'mark',
  underline_instances: 'u',
})

/** Remove existing `<mark>` and/or `<u>` wrapper tags while preserving inner text. */
export function clearMarks(html, kind = 'highlight') {
  let out = String(html || '')
  if (kind === 'highlight' || kind === 'all') {
    out = out.replace(/<\/?mark\b[^>]*>/gi, '')
  }
  if (kind === 'underline' || kind === 'all') {
    out = out.replace(/<\/?u\b[^>]*>/gi, '')
  }
  return out
}

function applyTransform(transform, content, params = {}) {
  try {
    if (transform === 'markdown_to_html') return { result: markdownToHtml(content) }
    if (transform === 'strip_markdown') return { result: stripMarkdown(content) }
    if (transform === 'clear_marks') return { result: clearMarks(content, params.kind || 'highlight') }
    const tag = WRAP_TAGS[transform]
    if (!tag) return { error: `Unknown transform: ${transform}` }
    if (!params.pattern) return { error: `params.pattern is required for ${transform}` }
    const occurrence = Number.isInteger(params.occurrence) && params.occurrence >= 0 ? params.occurrence : 0
    return { result: wrapInstances(content, params.pattern, tag, params.color, { occurrence }) }
  } catch (err) {
    return { error: `Transform failed: ${err.message}` }
  }
}

function buildWrapTagAttrs(tag, color) {
  if (!color) return ''
  if (tag === 'mark') {
    const hex = resolveTextHighlightColor(color)
    if (!hex) return ''
    const ink = highlightInkColor(hex)
    return ` data-color="${hex}" style="background-color: ${hex}; color: ${ink};"`
  }
  // TipTap's Underline mark stores no inline color; keep clean <u> styled by CSS.
  if (tag === 'u') return ''
  return ` style="color: ${color};"`
}

const STRAGGLER_MARK_TEXT_RE = /^(?:[\s,.;:!?()–—-]+|[\s,.;:!?]*(?:and|or)[\s,.;:!?]*)$/i
const BLOCK_BOUNDARY_RE = /^<\/?(?:p|div|li|h[1-6]|blockquote|tr|td|th|br)\b/i

/**
 * Unwrap empty marks and punctuation/conjunction stragglers (e.g. `, `, `, and `, `.`)
 * left behind when an enclosing `<mark>` is split by a newly colored inner `<mark>`.
 */
function pruneStragglerMarks(html) {
  return html.replace(/<mark\b[^>]*>([^<]*)<\/mark>/gi, (full, inner) => {
    if (!inner || STRAGGLER_MARK_TEXT_RE.test(inner)) return inner
    return full
  })
}

function buildTextMap(parts) {
  let plain = ''
  const map = []
  for (let segIdx = 0; segIdx < parts.length; segIdx += 1) {
    const seg = parts[segIdx]
    if (segIdx % 2 === 1) {
      if (BLOCK_BOUNDARY_RE.test(seg)) {
        plain += '\n'
        map.push(null)
      }
      continue
    }
    for (let i = 0; i < seg.length; i += 1) {
      plain += seg[i]
      map.push({ segIdx, offset: i })
    }
  }
  return { plain, map }
}

function findMatchSpans(plain, pattern, occurrence) {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const regex = new RegExp(escaped, 'gi')
  const spans = []
  let idx = 0
  let m
  while ((m = regex.exec(plain)) !== null) {
    idx += 1
    if (occurrence === 0 || idx === occurrence) {
      spans.push({ start: m.index, end: m.index + m[0].length })
    }
    if (m[0].length === 0) regex.lastIndex += 1
  }
  return spans
}

function rangesBySegment(spans, map) {
  const bySeg = new Map()
  for (const span of spans) {
    let curSeg = -1
    let segStart = -1
    let segEnd = -1
    const flush = () => {
      if (curSeg < 0) return
      const list = bySeg.get(curSeg) || []
      list.push({ start: segStart, end: segEnd })
      bySeg.set(curSeg, list)
    }
    for (let p = span.start; p < span.end; p += 1) {
      const cell = map[p]
      if (!cell) continue
      if (cell.segIdx !== curSeg) {
        flush()
        curSeg = cell.segIdx
        segStart = cell.offset
        segEnd = cell.offset + 1
      } else {
        segEnd = cell.offset + 1
      }
    }
    flush()
  }
  return bySeg
}

function wrapSegmentSlices(segment, ranges, tag, attrs, activeMarkOpen) {
  let out = ''
  let pos = 0
  for (const r of ranges) {
    if (r.start > pos) out += segment.slice(pos, r.start)
    const slice = segment.slice(r.start, r.end)
    const wrapped = `<${tag}${attrs}>${slice}</${tag}>`
    out += tag === 'mark' && activeMarkOpen ? `</mark>${wrapped}${activeMarkOpen}` : wrapped
    pos = r.end
  }
  if (pos < segment.length) out += segment.slice(pos)
  return out
}

/**
 * Wrap matches of `pattern` in `<tag>` while skipping HTML tags/attributes and
 * matching cleanly across inline formatting tags (`<u>`, `<strong>`, `<em>`,
 * `<mark>`). For `<mark>`, enclosing marks are split instead of nested, and
 * empty/punctuation stragglers are pruned cleanly.
 */
export function wrapInstances(content, pattern, tag, color, { occurrence = 0 } = {}) {
  const parts = String(content).split(/(<[^>]+>)/g)
  const { plain, map } = buildTextMap(parts)
  const spans = findMatchSpans(plain, pattern, occurrence)
  if (!spans.length) return String(content)

  const bySeg = rangesBySegment(spans, map)
  const attrs = buildWrapTagAttrs(tag, color)
  let activeMarkOpen = null
  const rendered = parts.map((segment, segIdx) => {
    if (segIdx % 2 === 1) {
      if (tag === 'mark') {
        if (/^<mark\b/i.test(segment)) activeMarkOpen = segment
        else if (/^<\/mark>/i.test(segment)) activeMarkOpen = null
      }
      return segment
    }
    const ranges = bySeg.get(segIdx)
    return ranges ? wrapSegmentSlices(segment, ranges, tag, attrs, activeMarkOpen) : segment
  }).join('')
  return tag === 'mark' ? pruneStragglerMarks(rendered) : rendered
}

/**
 * Apply a sequence of inline mark transforms (`clear_marks`, `bold_instances`,
 * `highlight_instances`, `underline_instances`) to one shape's body in memory,
 * returning `{ html, missed }` so callers can commit in a single updateShape.
 */
export function applyMarkTransformBatch(body, ops = []) {
  let html = String(body || '')
  const missed = []
  for (const op of ops) {
    if (op.transform === 'clear_marks') {
      html = clearMarks(html, op.params?.kind || 'highlight')
      continue
    }
    const tag = WRAP_TAGS[op.transform]
    if (!tag || !op.params?.pattern) continue
    const occurrence = Number.isInteger(op.params.occurrence) && op.params.occurrence >= 0 ? op.params.occurrence : 0
    const next = wrapInstances(html, op.params.pattern, tag, op.params.color, { occurrence })
    if (next === html) missed.push(op.params.pattern)
    html = next
  }
  return { html, missed }
}
