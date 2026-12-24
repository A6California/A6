/**
 * A dropped or picked .md file becomes a document that reads like the file,
 * not one run-on block of "#" signs and "<!-- -->" notes.
 *
 * Documents hold HTML. The file's text went in as is, so the editor saw no
 * tags: line breaks vanished, headings stayed "# Title", and HTML comments
 * (invisible in any Markdown viewer) showed up as text once escaped.
 */
import { markdownToWrittenHtml } from './writtenShapes.js'

// Strip both balanced literal <!-- ... --> comments and HTML-entity-escaped
// &lt;!-- ... --&gt; blocks outside fenced code blocks so unclosed markers
// never erase the rest of an imported document.
const BALANCED_HTML_COMMENT_RE = /<!--[\s\S]*?-->|&lt;!--[\s\S]*?--&gt;/g
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/

function parseOpeningFence(line) {
  const match = FENCE_OPEN_RE.exec(line)
  if (!match) return null
  const [, marker, info] = match
  if (marker[0] === '`' && info.includes('`')) return null
  return { char: marker[0], len: marker.length }
}

function isClosingFence(line, fence) {
  const match = FENCE_OPEN_RE.exec(line)
  if (!match) return false
  const [, marker, rest] = match
  return marker[0] === fence.char && marker.length >= fence.len && /^[ \t]*$/.test(rest)
}

function stripHtmlCommentsOutsideFences(markdown) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n')
  const out = []
  let prose = []
  let activeFence = null

  const flushProse = () => {
    if (!prose.length) return
    out.push(prose.join('\n').replace(BALANCED_HTML_COMMENT_RE, ''))
    prose = []
  }

  for (const line of lines) {
    if (activeFence) {
      out.push(line)
      if (isClosingFence(line, activeFence)) activeFence = null
      continue
    }
    const opened = parseOpeningFence(line)
    if (opened) {
      flushProse()
      activeFence = opened
      out.push(line)
      continue
    }
    prose.push(line)
  }

  flushProse()
  return out.join('\n')
}

/** True for a file read as Markdown. */
export function isMarkdownImport(result) {
  return result?.format === 'md' || result?.format === 'markdown'
}

/**
 * The document body for a dropped file: Markdown as HTML, anything else as before.
 *
 * Apostrophes are stored as plain "'", the way the document editor writes them.
 * The Markdown converter escapes them as "&#39;" for safety; that is only
 * needed inside single-quoted attributes, and it writes none. Before the editor
 * loaded only on edit (#707) every document passed through the editor on open,
 * which undid the escape; now the import has to store the editor's form itself,
 * or "A6's" reaches the board (and Em) as "A6&#39;s".
 */
export function importedDocumentContent(result) {
  if (!isMarkdownImport(result)) return result.text
  return markdownToWrittenHtml(stripHtmlCommentsOutsideFences(result.text)).replaceAll('&#39;', "'")
}

/** "Notes.md" -> "Notes". Other files keep their name. */
export function importedDocumentTitle(result) {
  const name = String(result?.fileName || '')
  return isMarkdownImport(result) ? name.replace(/\.(md|markdown)$/i, '') || name : name
}
