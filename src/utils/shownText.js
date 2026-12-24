/**
 * One view of a text body for Em: the words a person sees, as lines, with a
 * map back to where each character sits in the stored source.
 *
 * Em reads bodies through this view (canvas_bash's board files, observe_canvas in lean)
 * and edits through it (change_board search/replace, canvas_bash_apply), so a
 * search means exactly the characters Em was shown. There is no fuzzy
 * matching: `<`, `>`, `&` and quotes are themselves, and inside a code block
 * every space and line break counts. Outside code, a run of spaces is one
 * space, as the page draws it.
 */

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', ndash: '–', mdash: '—',
  hellip: '…', middot: '·', bull: '•', copy: '©', reg: '®', trade: '™', deg: '°', times: '×', divide: '÷',
}
const ENTITY_AT = /^&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,6});/i
const HAS_TAG = /<[a-z!/][^>]*>/i
/** Tags that end a line where they close, as the page shows them. */
const LINE_END = /^<(?:br\b[^>]*|\/(?:p|div|li|h[1-6]|blockquote|pre|tr)\s*)>$/i
const CELL_END = /^<\/(?:td|th)\s*>$/i
const PRE_OPEN = /^<pre\b/i
const PRE_CLOSE = /^<\/pre\s*>$/i

export const isHtmlBody = (body) => HAS_TAG.test(String(body || ''))

function decodeEntity(name) {
  if (name[0] !== '#') return NAMED[name.toLowerCase()] ?? null
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
  try { return String.fromCodePoint(code) } catch { return null }
}

function readChar(body, at) {
  if (body[at] !== '&') return { ch: body[at], end: at + 1 }
  const entity = body.slice(at, at + 12).match(ENTITY_AT)
  const ch = entity && decodeEntity(entity[1])
  return ch == null ? { ch: '&', end: at + 1 } : { ch, end: at + entity[0].length }
}

function tagUnit(tag, start, end) {
  if (LINE_END.test(tag)) return { kind: 'gap', ch: '\n', start, end, tag: true }
  if (CELL_END.test(tag)) return { kind: 'gap', ch: ' ', start, end, tag: true }
  return { kind: 'tag', start, end, tag: true }
}

/**
 * The body as units: `char` (shown exactly; inside a code block this includes
 * spaces and line breaks), `gap` (a space or line break outside code, or a tag
 * that ends a line), `tag` (shows nothing). Each keeps its source range.
 */
export function shownUnits(body) {
  const source = String(body || '')
  const html = isHtmlBody(source)
  const units = []
  let pre = 0
  for (let at = 0; at < source.length;) {
    if (html && source[at] === '<') {
      const close = source.indexOf('>', at + 1)
      if (close > at) {
        const tag = source.slice(at, close + 1)
        if (PRE_OPEN.test(tag)) pre += 1
        if (PRE_CLOSE.test(tag)) pre = Math.max(0, pre - 1)
        units.push(tagUnit(tag, at, close + 1))
        at = close + 1
        continue
      }
    }
    const { ch, end } = html ? readChar(source, at) : { ch: source[at], end: at + 1 }
    // Outside code a page draws any run of whitespace as one space; only a
    // closing block tag or <br> breaks the line.
    const prose = html && pre === 0 && /\s/.test(ch)
    units.push(prose
      ? { kind: 'gap', ch: ' ', start: at, end }
      : { kind: 'char', ch, start: at, end, code: pre > 0 })
    at = end
  }
  return units
}

/**
 * The body as the lines Em reads: one per paragraph, list item, heading or
 * code line. Outside code a line's spaces are evened out; a code line keeps
 * its indent.
 */
export function shownLines(body) {
  const lines = []
  let line = ''
  let code = false
  const flush = () => {
    const text = code ? line.replace(/\s+$/, '') : line.replace(/\s+/g, ' ').trim()
    if (text.trim()) lines.push(text)
    line = ''
    code = false
  }
  for (const unit of shownUnits(body)) {
    if (unit.kind === 'tag') continue
    if (unit.ch === '\n' || unit.ch === '\r') { flush(); continue }
    if (unit.code) code = true
    line += unit.kind === 'gap' ? ' ' : unit.ch
  }
  flush()
  return lines
}

/** A search as pieces: exact characters, and runs of whitespace. */
function searchPieces(search) {
  return String(search).match(/\s+|\S/g) || []
}

const skipTags = (units, u) => {
  while (u < units.length && units[u].kind === 'tag') u += 1
  return u
}

/** Whitespace in a code block: the same characters, a line break also matching a tag that ends a line. */
function matchCodeSpace(units, at, piece) {
  let v = at
  for (const c of piece) {
    v = skipTags(units, v)
    if (units[v]?.ch !== c && !(c === '\n' && units[v]?.kind === 'gap')) return null
    v += 1
  }
  return v
}

/** Whitespace outside code: a space matches spaces, a line break a line break (a paragraph end, <br>), never one for the other. */
function matchProseSpace(units, u, piece) {
  let v = u
  let breaks = 0
  let spaces = 0
  for (; v < units.length && units[v].kind !== 'char'; v += 1) {
    if (units[v].kind !== 'gap') continue
    if (units[v].ch === '\n') breaks += 1
    else spaces += 1
  }
  const ok = piece.includes('\n') ? breaks > 0 : spaces > 0 && breaks === 0
  return ok ? v : null
}

/** Whitespace in a search, inside code or out. */
function matchSpace(units, u, piece) {
  const at = skipTags(units, u)
  if (units[at]?.code && units[at].kind === 'char') return matchCodeSpace(units, at, piece)
  return matchProseSpace(units, u, piece)
}

/** True when unit `at` starts a line: nothing shown before it on its line. */
function atLineStart(units, at) {
  for (let v = at - 1; v >= 0; v -= 1) {
    if (units[v].kind === 'tag') continue
    return units[v].ch === '\n'
  }
  return true
}

/** A search that starts with whitespace: a code line's indent, matched exactly. */
function matchIndent(units, u, piece, pieces) {
  const at = skipTags(units, u)
  if (!atLineStart(units, at)) return null
  for (let k = 0; k < piece.length; k += 1) {
    const unit = units[at + k]
    if (!unit?.code || unit.kind !== 'char' || unit.ch !== piece[k]) return null
  }
  const rest = matchAt(units, at + piece.length, pieces.slice(1))
  return rest && { ...rest, start: units[at].start }
}

function matchAt(units, first, pieces) {
  let u = first
  let start = null
  let end = null
  for (const piece of pieces) {
    if (/^\s/.test(piece)) {
      if (start === null) return matchIndent(units, u, piece, pieces)
      u = matchSpace(units, u, piece)
      if (u === null) return null
      continue
    }
    u = skipTags(units, u)
    if (units[u]?.kind !== 'char' || units[u].ch !== piece) return null
    start ??= units[u].start
    end = units[u].end
    u += 1
  }
  return start === null ? null : { start, end, next: u }
}

/**
 * Where a search, written as shown, sits in the stored source: every match
 * from `from` on, as source ranges `{ start, end, text }`.
 */
export function findShown(body, search, { from = 0, first = false } = {}) {
  const source = String(body || '')
  const needle = String(search || '').replace(/\s+$/, '')
  const indented = /^[ \t]/.test(needle) && /\S/.test(needle)
  if (!indented) return scan(source, searchPieces(needle.trim()), from, first)
  // Leading spaces are a code line's indent, matched exactly; in prose they
  // show as nothing, so there the trimmed words are the search.
  const ranges = scan(source, searchPieces(needle), from, first)
  if (ranges.length) return ranges
  return scan(source, searchPieces(needle.trim()), from, first).filter((range) => !range.code)
}

function scan(source, pieces, from, first) {
  if (!pieces.length) return []
  const units = shownUnits(source)
  const ranges = []
  const lead = pieces[0][0]
  for (let u = 0; u < units.length; u += 1) {
    if (units[u].kind !== 'char' || units[u].start < from || units[u].ch !== lead) continue
    const m = matchAt(units, u, pieces)
    if (!m) continue
    ranges.push({ start: m.start, end: m.end, text: source.slice(m.start, m.end), code: Boolean(units[u].code) })
    if (first) break
    u = m.next - 1
  }
  return ranges
}

export const escapeShown = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const EMPTY_PAIR = /<([a-z][a-z0-9]*)\b[^>]*>(?:\s|&nbsp;)*<\/\1\s*>/gi

/** Removes elements an edit left empty, at or around where it happened. */
function dropEmptied(body, lo, hi) {
  let out = body
  for (let again = true; again;) {
    again = false
    EMPTY_PAIR.lastIndex = 0
    for (let m = EMPTY_PAIR.exec(out); m; m = EMPTY_PAIR.exec(out)) {
      const start = m.index
      const end = start + m[0].length
      if (start > hi || end < lo) continue
      out = out.slice(0, start) + out.slice(end)
      lo = Math.min(lo, start)
      hi = Math.max(lo, hi - m[0].length)
      again = true
      break
    }
  }
  return out
}

/**
 * Writes `replacement` (shown text, escaped for HTML) where each range
 * starts, removes the rest of the range's words and keeps every tag inside
 * it, so the HTML stays whole. A block the edit empties goes with it.
 */
export function replaceShown(body, ranges, replacement = '') {
  let out = String(body || '')
  const html = isHtmlBody(out)
  const text = html ? escapeShown(replacement) : String(replacement)
  for (const { start, end } of [...ranges].sort((a, b) => b.start - a.start)) {
    const tags = html ? out.slice(start, end).match(/<[^>]*>/g) || [] : []
    const middle = `${text}${tags.join('')}`
    out = out.slice(0, start) + middle + out.slice(end)
    if (html) out = dropEmptied(out, start, start + middle.length)
  }
  return out
}
