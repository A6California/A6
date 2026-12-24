/**
 * canvas_bash phase 2 (A6-594): from an edited board file to canvas edits.
 *
 * Em edits /canvases/<open board>.md with sed, awk or a heredoc. Each line is
 * `[<shape id> <type>] <one paragraph>`. This module compares the edited file
 * with the board as it was read, and turns each changed shape into a new
 * body for that shape. A change lands in place in the shape's real text, so
 * untouched paragraphs, blank lines and formatting stay as they were.
 *
 * What it does not do, and says so per line: add or remove shapes, change
 * labels or captions, edit a paragraph that has inline formatting, or add
 * paragraphs to formatted text. Those stay with the canvas tools.
 */
import { assessEmptyOverwrite, buildContentUpdateProps } from '../../server/agent-v2/tools/editShapeContent.js'
import { escapeShown, findShown, isHtmlBody, replaceShown } from '../utils/shownText.js'

/** Shapes whose body this can change: the same set the batch update writes text for. */
export const EDITABLE_TYPES = new Set(['note', 'text', 'document', 'text-document'])
const MAX_LINES_PER_SHAPE = 400

const TAG = /^\[([^\s\],]+) ([a-z][a-z0-9-]*)(, label)?\] ?(.*)$/

/** A board file → per-shape body lines, label lines, and the other lines (header, notes). */
export function parseBoardText(text) {
  const shapes = new Map()
  const labels = new Map()
  const other = []
  for (const line of String(text || '').split('\n')) {
    const tag = line.match(TAG)
    if (!tag) {
      if (line.trim()) other.push(line)
      continue
    }
    const [, id, type, isLabel, rest] = tag
    const into = isLabel ? labels : shapes
    if (!into.has(id)) into.set(id, { id, type, lines: [] })
    into.get(id).lines.push(rest)
  }
  return { shapes, labels, other }
}

/** Line diff (LCS) → equal / delete / insert / change ops, deletes paired with inserts as changes. */
export function lineDiff(a, b) {
  const n = a.length
  const m = b.length
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  const raw = []
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { raw.push({ op: 'equal', old: a[i] }); i += 1; j += 1 } else if (j < m && (i === n || table[i][j + 1] >= table[i + 1][j])) { raw.push({ op: 'insert', new: b[j] }); j += 1 } else { raw.push({ op: 'delete', old: a[i] }); i += 1 }
  }
  // A run of deletes and inserts between equal lines: pair them in order as changes.
  const ops = []
  for (let k = 0; k < raw.length;) {
    if (raw[k].op === 'equal') { ops.push(raw[k]); k += 1; continue }
    const dels = []
    const ins = []
    while (k < raw.length && raw[k].op !== 'equal') {
      if (raw[k].op === 'delete') dels.push(raw[k].old)
      else ins.push(raw[k].new)
      k += 1
    }
    const pairs = Math.min(dels.length, ins.length)
    for (let p = 0; p < pairs; p += 1) ops.push({ op: 'change', old: dels[p], new: ins[p] })
    for (const old of dels.slice(pairs)) ops.push({ op: 'delete', old })
    for (const line of ins.slice(pairs)) ops.push({ op: 'insert', new: line })
  }
  return ops
}

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A pattern for one rendered line inside a plain-text body. */
function linePattern(line) {
  const tokens = String(line).split(' ').filter(Boolean)
  if (!tokens.length) return null
  return new RegExp(tokens.map(escapeRegex).join('[ \\t]+'), 'g')
}

function find(body, line, from, html) {
  if (html) return findShown(body, line, { from, first: true })[0] || null
  const pattern = linePattern(line)
  if (!pattern) return null
  pattern.lastIndex = from
  const m = pattern.exec(body)
  return m ? { start: m.index, end: m.index + m[0].length, text: m[0] } : null
}


/** The whole block element around a match (`<p>…</p>`, `<li>…</li>`, a heading), or null. */
function wholeBlock(body, match) {
  const before = body.slice(0, match.start).match(/<(p|li|h[1-6]|blockquote|div)(?:\s[^>]*)?>\s*$/i)
  const after = before && body.slice(match.end).match(new RegExp(`^\\s*</${before[1]}>`, 'i'))
  if (!before || !after) return null
  return { start: match.start - before[0].length, end: match.end + after[0].length }
}

/**
 * Removes one matched line from an HTML body: its whole block when the line is
 * the block, else its words with the tags kept, so a line inside a bigger
 * block (a code block, a styled run) can go too.
 */
function deleteInHtml(out, m) {
  const block = wholeBlock(out, m)
  if (block) return { out: out.slice(0, block.start) + out.slice(block.end), pos: block.start }
  const end = out[m.end] === '\n' ? m.end + 1 : m.end
  const next = replaceShown(out, [{ start: m.start, end }], '')
  let same = 0
  while (same < m.start && out[same] === next[same]) same += 1
  return { out: next, pos: same }
}

/**
 * Applies line ops to one shape's real body. Returns `{ body }`, or
 * `{ error }` naming the first line that could not be placed or changed.
 */
export function editBody(body, ops, { html }) {
  let out = String(body || '')
  let pos = 0
  for (const op of ops) {
    if (op.op === 'equal') {
      const m = find(out, op.old, pos, html)
      if (!m) return { error: `could not find "${op.old}" in the shape's text` }
      pos = m.end
      continue
    }
    if (op.op === 'change') {
      const m = find(out, op.old, pos, html)
      if (!m) return { error: `could not find "${op.old}" in the shape's text` }
      if (html && /<[^>]+>/.test(m.text)) return { error: `"${op.old}" has formatting inside it; change it with change_board` }
      const next = html ? escapeShown(op.new) : op.new
      out = out.slice(0, m.start) + next + out.slice(m.end)
      pos = m.start + next.length
      continue
    }
    if (op.op === 'delete') {
      const m = find(out, op.old, pos, html)
      if (!m) return { error: `could not find "${op.old}" in the shape's text` }
      if (html) {
        const removed = deleteInHtml(out, m)
        out = removed.out
        pos = removed.pos
      } else {
        const lineEnd = out.indexOf('\n', m.end)
        const lineStart = out.lastIndexOf('\n', m.start - 1) + 1
        const end = lineEnd === -1 ? out.length : lineEnd + 1
        const start = lineEnd === -1 && lineStart > 0 ? lineStart - 1 : lineStart
        out = out.slice(0, start) + out.slice(end)
        pos = start
      }
      continue
    }
    if (op.op === 'insert') {
      if (html) return { error: `adding "${op.new}" to formatted text is not supported here; add it with change_board` }
      if (pos === 0) {
        out = `${op.new}${out ? '\n' : ''}${out}`
        pos = op.new.length
      } else {
        out = `${out.slice(0, pos)}\n${op.new}${out.slice(pos)}`
        pos += 1 + op.new.length
      }
    }
  }
  return { body: out }
}

/** One shape that cannot be edited is refused with the reason; it does not end Em's turn (A6-629). */
function editBodySafely(body, ops, options) {
  try {
    return editBody(body, ops, options)
  } catch (error) {
    return { error: `could not edit this text (${String(error?.message || error).slice(0, 120)}); use change_board` }
  }
}

function shapeBody(shape) {
  const props = shape?.props || {}
  if (props.htmlContent) return { body: props.htmlContent, hadHtmlContent: true }
  return { body: String(props.content ?? props.text ?? ''), hadHtmlContent: false }
}

const sameLines = (a = [], b = []) => a.length === b.length && a.every((line, i) => line === b[i])

/**
 * The plan for an edited board file. `base` is the file as Em first read it,
 * `text` is the file now, `live` is the board's text now (to catch a shape
 * someone changed since), and `shapes` is the board's shape map.
 */
export function planBoardEdits({ base, text, live, shapes }) {
  const before = parseBoardText(base)
  const after = parseBoardText(text)
  const now = parseBoardText(live)
  const changes = []
  const refused = []

  for (const [id, entry] of after.shapes) {
    if (!before.shapes.has(id)) refused.push({ id, reason: `[${id}] is not a shape on this board; add new shapes with change_board` })
  }
  for (const [id, entry] of after.labels) {
    if (!sameLines(entry.lines, before.labels.get(id)?.lines)) refused.push({ id, reason: `labels and captions of [${id}] change with change_board, not here` })
  }
  for (const [id] of before.labels) {
    if (!after.labels.has(id)) refused.push({ id, reason: `labels and captions of [${id}] change with change_board, not here` })
  }
  if (!sameLines(after.other, before.other)) refused.push({ reason: 'lines without a [shape] tag (the header and notes) are not part of any shape and were left as they were' })

  for (const [id, was] of before.shapes) {
    const next = after.shapes.get(id)?.lines || []
    if (sameLines(next, was.lines)) continue
    const shape = shapes?.[id]
    if (!shape) { refused.push({ id, reason: `[${id}] is no longer on the board` }); continue }
    if (!EDITABLE_TYPES.has(shape.type)) { refused.push({ id, reason: `[${id}] is a ${shape.type}; change it with change_board` }); continue }
    if (!sameLines(now.shapes.get(id)?.lines, was.lines)) { refused.push({ id, reason: `[${id}] changed on the board since you read it; read the file again and redo the edit` }); continue }
    if (was.lines.length > MAX_LINES_PER_SHAPE || next.length > MAX_LINES_PER_SHAPE) { refused.push({ id, reason: `[${id}] is too long to edit line by line; use change_board` }); continue }
    if (!next.length) { refused.push({ id, reason: `removing every line of [${id}] would empty it; remove the shape with change_board` }); continue }

    const { body, hadHtmlContent } = shapeBody(shape)
    const html = isHtmlBody(body)
    const ops = lineDiff(was.lines, next)
    const edited = editBodySafely(body, ops, { html })
    if (edited.error) { refused.push({ id, reason: `[${id}]: ${edited.error}` }); continue }
    const empty = assessEmptyOverwrite(body, edited.body)
    if (!empty.ok) { refused.push({ id, reason: `[${id}] would end up empty; remove the shape with change_board` }); continue }
    changes.push({
      id,
      type: shape.type,
      config: buildContentUpdateProps(shape.type, edited.body, { hadHtmlContent }),
      removed: ops.filter((op) => op.op === 'delete' || op.op === 'change').map((op) => op.old),
      added: ops.filter((op) => op.op === 'insert' || op.op === 'change').map((op) => op.new),
    })
  }
  return { changes, refused }
}

/** A short readable diff of a plan, for a6-diff and the pending note. */
export function describePlan(plan, { maxLines = 40 } = {}) {
  const out = []
  for (const change of plan.changes) {
    out.push(`[${change.id} ${change.type}]`)
    for (const line of change.removed) out.push(`- ${line}`)
    for (const line of change.added) out.push(`+ ${line}`)
  }
  for (const item of plan.refused) out.push(`! ${item.reason}`)
  if (out.length > maxLines) return `${out.slice(0, maxLines).join('\n')}\n… ${out.length - maxLines} more lines`
  return out.join('\n')
}
