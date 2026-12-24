/**
 * Real lists from list marks typed as characters.
 *
 * A text frame or card holds three list types: bullets, numbers and to-dos.
 * When Em writes a list it may spell the marks out ("• ", "☐ ", "- [ ] ")
 * instead of asking for the list. Kept as typed, those marks become static
 * characters: no hanging indent, no checkbox to tick, and a doubled bullet
 * when one lands inside a list that already has one.
 *
 * These helpers read a mark at the start of a line as the list it names, so
 * whatever Em writes lands as the real formatting. They run only where Em's
 * text reaches a rich frame (text, card): a sticky keeps marks only, and a
 * person's own typing is never rewritten.
 */
import { markdownToSafeHtml } from './markdownToSafeHtml.js'
import { splitTopLevelBlocks } from './normalizeRichHtml.js'

const BULLETS = '•●◦▪‣⁃'
const OPEN_BOXES = '☐□◻⬜❏'
const DONE_BOXES = '☑☒✅✓✔'

// A mark at the start of a Markdown line, after any "- " Em put before it.
const MD_OPEN = new RegExp(`^(\\s*)(?:[-*+]\\s+)?[${OPEN_BOXES}]\\uFE0F?\\s*`)
const MD_DONE = new RegExp(`^(\\s*)(?:[-*+]\\s+)?[${DONE_BOXES}]\\uFE0F?\\s*`)
const MD_BULLET = new RegExp(`^(\\s*)(?:[-*+]\\s+)?[${BULLETS}]\\s+`)
const MD_BRACKET = /^(\s*)(?:[-*+]\s+)?\[([ xX])\]\s+/

// The same marks at the start of a line's HTML (after any opening inline tags).
const LEAD_TAGS = '((?:<(?!/)[^>]+>)*)'
const HTML_MARK = new RegExp(`^${LEAD_TAGS}(?:\\s|&nbsp;)*(?:([${OPEN_BOXES}])|([${DONE_BOXES}])|\\[([ xX])\\]|([${BULLETS}]))\\uFE0F?(?:\\s|&nbsp;)*`)

/**
 * Markdown with typed marks read as Markdown lists: "• a" → "- a",
 * "☐ a" / "[ ] a" → "- [ ] a", "☑ a" / "[x] a" → "- [x] a".
 * @param {string} text
 * @returns {string}
 */
export function markdownWithRealLists(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => {
      if (MD_BRACKET.test(line)) return line.replace(MD_BRACKET, (_, pad, mark) => `${pad}- [${mark === ' ' ? ' ' : 'x'}] `)
      if (MD_OPEN.test(line)) return line.replace(MD_OPEN, '$1- [ ] ')
      if (MD_DONE.test(line)) return line.replace(MD_DONE, '$1- [x] ')
      if (MD_BULLET.test(line)) return line.replace(MD_BULLET, '$1- ')
      return line
    })
    .join('\n')
}

/** An item's words as block HTML: already paragraphs, or one paragraph. */
const asParagraphs = (inner) => (/^\s*<p\b/i.test(inner) ? inner : `<p>${inner}</p>`)

/** One to-do item as the editor writes it, so the face and the editor agree. */
export function taskItemHtml(checked, inner) {
  const box = checked ? '<input type="checkbox" checked="checked">' : '<input type="checkbox">'
  return `<li data-type="taskItem" data-checked="${checked}" class="task-item"><label>${box}<span></span></label><div>${asParagraphs(inner)}</div></li>`
}

export function taskListHtml(items) {
  return `<ul data-type="taskList" class="task-list">${items.map((item) => taskItemHtml(item.checked, item.inner)).join('')}</ul>`
}

/** The mark that opens a line of HTML, and the line without it. */
function readMark(inner) {
  const match = HTML_MARK.exec(inner)
  if (!match) return { kind: null, inner }
  const [whole, tags, open, done, bracket, bullet] = match
  const rest = `${tags}${inner.slice(whole.length)}`
  if (bullet) return { kind: 'bullet', inner: rest }
  if (open || bracket === ' ') return { kind: 'todo', checked: false, inner: rest }
  return { kind: 'todo', checked: Boolean(done || bracket), inner: rest }
}

const HTML_HAS_MARK = new RegExp(`[${BULLETS}${OPEN_BOXES}${DONE_BOXES}]|\\[[ xX]\\]`)
const LI_RE = /<li\b([^>]*)>([\s\S]*?)<\/li>/gi

/** A list item's words: the inside of its <p>, or of a to-do's <div><p>. */
function itemInner(body) {
  const trimmed = body.trim()
    .replace(/^<label\b[^>]*>[\s\S]*?<\/label>/i, '')
    .replace(/^<div\b[^>]*>([\s\S]*)<\/div>$/i, '$1')
    .trim()
  const para = /^<p\b[^>]*>([\s\S]*)<\/p>$/i.exec(trimmed)
  return para && !/<\/p>/i.test(para[1]) ? para[1] : trimmed
}

function plainList(tag, items) {
  return `<${tag}>${items.map((item) => `<li>${asParagraphs(item.inner)}</li>`).join('')}</${tag}>`
}

/** A list block whose items carry typed marks, as the list the marks name. */
function relistBlock(block) {
  const open = /^<(ul|ol)\b([^>]*)>/i.exec(block)
  // Nested lists keep their own structure; only flat lists are read here.
  if (!open || /<(ul|ol)\b/i.test(block.slice(open[0].length))) return block
  const tag = open[1].toLowerCase()
  const isTask = /data-type="taskList"/i.test(open[2])
  const items = []
  for (const li of block.matchAll(LI_RE)) {
    const checked = /data-checked="true"/i.test(li[1])
    const mark = readMark(itemInner(li[2]))
    items.push({ ...mark, checked: mark.kind === 'todo' ? mark.checked : checked })
  }
  if (!items.length || !items.some((item) => item.kind)) return block
  // The marks name the list: a box makes it a to-do list, a bullet makes it bullets.
  if (items.some((item) => item.kind === 'todo')) return taskListHtml(items)
  if (isTask) return plainList('ul', items)
  return plainList(tag, items)
}

/** A paragraph whose every line opens with a mark, as items; else null. */
function paragraphItems(block) {
  const para = /^<p\b[^>]*>([\s\S]*)<\/p>$/i.exec(block)
  if (!para) return null
  const lines = para[1].split(/<br\s*\/?>/i).filter((line) => line.trim())
  if (!lines.length) return null
  const items = lines.map(readMark)
  return items.every((item) => item.kind) ? items : null
}

function listOfItems(items) {
  return items.some((item) => item.kind === 'todo') ? taskListHtml(items) : plainList('ul', items)
}

/** The kind of a list block, for joining neighbours: 'task' | 'ul' | 'ol' | null. */
function listKind(block) {
  const open = /^<(ul|ol)\b([^>]*)>/i.exec(block)
  if (!open) return null
  if (/data-type="taskList"/i.test(open[2])) return 'task'
  return open[1].toLowerCase()
}

/** Two neighbouring lists of one kind as one list. */
function joinLists(a, b) {
  const tag = /^<(ul|ol)\b/i.exec(a)[1]
  const close = `</${tag}>`
  const inner = b.replace(/^<(ul|ol)\b[^>]*>/i, '').replace(/<\/(ul|ol)>\s*$/i, '')
  return `${a.slice(0, a.length - close.length)}${inner}${close}`
}

/**
 * HTML with typed list marks read as real lists. A list item that opens with
 * a mark loses the mark; a box in a list makes it a to-do list; a bullet in a
 * to-do list makes it bullets again; paragraphs that open with marks become a
 * list. Neighbouring lists of one kind join. HTML with no typed marks comes
 * back unchanged.
 * @param {string} html
 * @returns {string}
 */
export function htmlWithRealLists(html) {
  const source = String(html ?? '')
  if (!HTML_HAS_MARK.test(source)) return source
  const blocks = splitTopLevelBlocks(source)
  const out = []
  let run = []
  const flushRun = () => {
    if (run.length) out.push(listOfItems(run))
    run = []
  }
  for (const block of blocks) {
    const items = paragraphItems(block.trim())
    if (items) {
      run.push(...items)
      continue
    }
    flushRun()
    out.push(listKind(block) ? relistBlock(block.trim()) : block)
  }
  flushRun()
  const joined = []
  for (const block of out) {
    const prev = joined[joined.length - 1]
    const kind = listKind(block)
    if (prev && kind && listKind(prev) === kind) joined[joined.length - 1] = joinLists(prev, block)
    else joined.push(block)
  }
  return joined.join('')
}


/**
 * Markdown as rich-frame HTML with real lists: bullets, numbers, and to-dos
 * from "- [ ]" / "- [x]" or a typed box.
 * @param {string} text
 * @returns {string}
 */
export function markdownToRichHtml(text) {
  return htmlWithRealLists(markdownToSafeHtml(markdownWithRealLists(text)))
}
