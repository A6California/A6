/**
 * A6 Canvas Engine — minimal, XSS-safe Markdown → HTML for note/card content.
 *
 * Em authors note/card text in Markdown (**bold**, lists, headings, links…),
 * but native notes render `htmlContent` via dangerouslySetInnerHTML. To stay safe
 * we HTML-escape the input FIRST, then apply a small Markdown subset — so no
 * author-supplied HTML can ever survive into the output.
 *
 * Supported subset: **bold** / __bold__, *italic* / _italic_, ~~strike~~,
 * `# ## ### ####` headings, `- * +` and `1.` lists, `- [ ]` / `- [x]` to-do
 * lists, [text](url) links (http/https/mailto only), `inline code`, fenced code blocks (```),
 * horizontal rules (`---` / `***` / `___`), pipe tables (`| a | b |` over a
 * `|---|---|` rule), paragraphs (blank-line separated) and single-line breaks.
 */

const ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ESCAPE_MAP[c])
}

/**
 * Models frequently emit literal escape sequences (the two characters `\` + `n`)
 * instead of real control characters. Normalize the common ones so the text
 * wraps and parses as intended.
 */
export function normalizeRawText(value) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '  ')
    .replace(/\\r/g, '')
}

const FENCE_OPEN_RE = /^\s*```[^`]*$/
const FENCE_CLOSE_RE = /^\s*```\s*$/
const HR_RE = /^(?:(?:- *){3,}|(?:\* *){3,}|(?:_ *){3,})$/
const BULLET_RE = /^[-*+]\s+/
// A box needs a space or the line end after it: "- [x](url)" is a link.
const TASK_RE = /^[-*+]\s+\[([ xX])\](?:\s+|$)/

const MARKDOWN_PATTERNS = [
  /\*\*[^*\n]+\*\*/,                                    // **bold**
  /__[^_\n]+__/,                                        // __bold__
  /(^|[^*])\*[^*\s][^*\n]*\*/,                          // *italic*
  /(^|[^_])_[^_\s][^_\n]*_/,                            // _italic_
  /~~[^~\n]+~~/,                                        // ~~strike~~
  /^\s*#{1,4}\s+\S/m,                                   // # .. #### heading
  /^\s*[-*+]\s+\S/m,                                    // - list
  /^\s*\d+\.\s+\S/m,                                    // 1. list
  /\[[^\]]+\]\((?:https?:\/\/|mailto:)[^)\s]+\)/,       // [text](url)
  /`[^`\n]+`/,                                          // `code`
  /^\s*```[^`]*$/m,                                     // ``` fenced code block
  /^\s*(?:(?:- *){3,}|(?:\* *){3,}|(?:_ *){3,})\s*$/m,  // --- / *** / ___ rule
  /(^|\s)https?:\/\/[^\s<]+/,                           // a bare address
]

/** Heuristic: does this text contain any of the Markdown tokens we support? */
export function hasMarkdown(value) {
  const s = String(value ?? '')
  return MARKDOWN_PATTERNS.some((re) => re.test(s)) || hasMarkdownTable(s)
}

const TABLE_RULE_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/
const TABLE_ROW_RE = /^\s*\|.*\|\s*$/

/** True when the text holds a pipe table: a header row over a `---|---` rule. */
export function hasMarkdownTable(value) {
  const lines = String(value ?? '').split('\n')
  return lines.some((line, i) => i > 0 && TABLE_RULE_RE.test(line) && TABLE_ROW_RE.test(lines[i - 1]))
}

function tableCells(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
}

/** Column alignments from the rule row: 'left' | 'center' | 'right' | null. */
function tableAligns(rule) {
  return tableCells(rule).map((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    return right ? 'right' : left ? 'left' : null
  })
}

/** The table at lines[i] (header, rule, rows) as HTML, and the index after it. */
function readTable(lines, i) {
  const head = tableCells(lines[i])
  const aligns = tableAligns(lines[i + 1])
  const cell = (tag, text, col) => `<${tag}${aligns[col] ? ` style="text-align:${aligns[col]}"` : ''}>${applyInline(text)}</${tag}>`
  const rows = []
  let next = i + 2
  while (next < lines.length && TABLE_ROW_RE.test(lines[next])) {
    const cells = tableCells(lines[next])
    rows.push(`<tr>${head.map((_, col) => cell('td', cells[col] ?? '', col)).join('')}</tr>`)
    next += 1
  }
  const header = `<thead><tr>${head.map((text, col) => cell('th', text, col)).join('')}</tr></thead>`
  return { html: `<table>${header}<tbody>${rows.join('')}</tbody></table>`, next }
}

/** Inline formatting on already-escaped text. Code spans and link tags are protected from emphasis. */
function applyInline(escaped) {
  const codes = []
  const links = []
  const stashLink = (html) => {
    links.push(html)
    return `\u0000a${links.length - 1}\u0000`
  }

  let s = escaped.replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(code)
    return `\u0000c${codes.length - 1}\u0000`
  })

  // Links — stash generated <a> tags behind sentinels so _italic_ never matches target="_blank" or URL underscores.
  s = s.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+|mailto:[^)\s]+)\)/g,
    (_, text, url) => stashLink(`<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`)
  )

  // A bare address becomes a link; one already inside a link or href is left alone.
  s = s.replace(
    /(^|[^\w"'>=/])(https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?])/g,
    (_, lead, url) => `${lead}${stashLink(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)}`
  )

  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
  s = s.replace(/~~([^~\n]+)~~/g, '<s>$1</s>')
  s = s.replace(/(^|[^*])\*([^*\s][^*\n]*?)\*/g, '$1<em>$2</em>')
  s = s.replace(/(^|[^_])_([^_\s][^_\n]*?)_/g, '$1<em>$2</em>')

  // NUL sentinels protect code spans and links; control-char class is intentional.
  // eslint-disable-next-line no-control-regex -- placeholder delimiters use U+0000
  s = s.replace(/\u0000a(\d+)\u0000/g, (_, i) => links[Number(i)])
  // eslint-disable-next-line no-control-regex -- placeholder delimiters use U+0000
  s = s.replace(/\u0000c(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`)
  return s
}

function readCodeBlock(lines, start) {
  const codeLines = []
  let next = start + 1
  while (next < lines.length && !FENCE_CLOSE_RE.test(lines[next])) {
    codeLines.push(lines[next])
    next += 1
  }
  if (next < lines.length && FENCE_CLOSE_RE.test(lines[next])) next += 1
  return { html: `<pre><code>${codeLines.join('\n')}</code></pre>`, next }
}

function readList(lines, start, itemRe, tag) {
  const items = []
  let next = start
  while (next < lines.length && itemRe.test(lines[next].trim())) {
    items.push(`<li>${applyInline(lines[next].trim().replace(itemRe, ''))}</li>`)
    next += 1
  }
  return { html: `<${tag}>${items.join('')}</${tag}>`, next }
}

/** An item's words as block HTML: already paragraphs, or one paragraph. */
export const asParagraphs = (inner) => (/^\s*<p\b/i.test(inner) ? inner : `<p>${inner}</p>`)

/** One to-do item as the editor writes it, so the face and the editor agree. */
function taskItemHtml(checked, inner) {
  const box = checked ? '<input type="checkbox" checked="checked">' : '<input type="checkbox">'
  return `<li data-type="taskItem" data-checked="${checked}" class="task-item"><label>${box}<span></span></label><div>${asParagraphs(inner)}</div></li>`
}

/** To-do items ({ checked, inner }) as the editor's task list. */
export function taskListHtml(items) {
  return `<ul data-type="taskList" class="task-list">${items.map((item) => taskItemHtml(item.checked, item.inner)).join('')}</ul>`
}

function readTaskItem(line) {
  const [box, mark] = TASK_RE.exec(line)
  return { checked: mark !== ' ', inner: applyInline(line.slice(box.length)) }
}

/**
 * The bullet run at lines[start], and the index after it. To-dos and plain
 * bullets are two different lists, so a run ends where the kind changes.
 */
function readBulletList(lines, start, taskLists) {
  const isTask = (line) => taskLists && TASK_RE.test(line)
  const tasks = isTask(lines[start].trim())
  const run = []
  let next = start
  while (next < lines.length && BULLET_RE.test(lines[next].trim()) && isTask(lines[next].trim()) === tasks) {
    run.push(lines[next].trim())
    next += 1
  }
  if (tasks) return { html: taskListHtml(run.map(readTaskItem)), next }
  return { html: readList(run, 0, BULLET_RE, 'ul').html, next }
}

/**
 * Convert a Markdown string to a safe HTML string suitable for `htmlContent`.
 * @param {string} raw
 * @param {{ taskLists?: boolean }} [options] false leaves "[ ]" as typed, for
 *   stickies (marks only) and callers with their own to-do rule.
 * @returns {string}
 */
export function markdownToSafeHtml(raw, { taskLists = true } = {}) {
  const lines = escapeHtml(normalizeRawText(raw)).split('\n')
  const blocks = []
  let paragraph = []

  const flushParagraph = () => {
    if (paragraph.length) {
      // Self-close voids so the same HTML stays valid when embedded in SVG
      // foreignObject (review_layout / PNG export via svg-serializer).
      blocks.push(`<p>${paragraph.map(applyInline).join('<br/>')}</p>`)
      paragraph = []
    }
  }

  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (trimmed === '') {
      flushParagraph()
      i += 1
      continue
    }

    if (FENCE_OPEN_RE.test(line)) {
      flushParagraph()
      const code = readCodeBlock(lines, i)
      blocks.push(code.html)
      i = code.next
      continue
    }

    if (TABLE_ROW_RE.test(trimmed) && i + 1 < lines.length && TABLE_RULE_RE.test(lines[i + 1])) {
      flushParagraph()
      const table = readTable(lines, i)
      blocks.push(table.html)
      i = table.next
      continue
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed)
    if (heading) {
      flushParagraph()
      const level = heading[1].length
      blocks.push(`<h${level}>${applyInline(heading[2].trim())}</h${level}>`)
      i += 1
      continue
    }

    if (HR_RE.test(trimmed)) {
      flushParagraph()
      blocks.push('<hr>')
      i += 1
      continue
    }

    if (BULLET_RE.test(trimmed)) {
      flushParagraph()
      const list = readBulletList(lines, i, taskLists)
      blocks.push(list.html)
      i = list.next
      continue
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      flushParagraph()
      const list = readList(lines, i, /^\d+\.\s+/, 'ol')
      blocks.push(list.html)
      i = list.next
      continue
    }

    paragraph.push(trimmed)
    i += 1
  }
  flushParagraph()

  return blocks.join('')
}
