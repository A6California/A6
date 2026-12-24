/**
 * Pure, zero-dependency HTML → clean Markdown extractor for `read_page`.
 *
 * Designed for articles, papers (including arXiv LaTeXML HTML), documentation,
 * and essays: preserves headings, tables, lists, blockquotes, and code blocks,
 * builds a Table of Contents, and surfaces document / full-text alternate links
 * (like arXiv `/html/` from `/abs/`) without page chrome noise.
 */

const NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  copy: '©',
  middot: '·',
  times: '×',
  minus: '−',
  le: '≤',
  ge: '≥',
  ne: '≠',
  plusmn: '±',
})

export function decodeHtmlEntities(text) {
  return String(text || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, body) => {
    const key = body.toLowerCase()
    if (key in NAMED_ENTITIES) return NAMED_ENTITIES[key]
    if (key.startsWith('#x')) {
      const code = Number.parseInt(key.slice(2), 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full
    }
    if (key.startsWith('#')) {
      const code = Number.parseInt(key.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full
    }
    return full
  })
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function extractTitle(html) {
  const metaMatch = html.match(/<meta\b[^>]*name=["']citation_title["'][^>]*content=["']([^"']+)["']/i)
    || html.match(/<meta\b[^>]*content=["']([^"']+)["'][^>]*name=["']citation_title["']/i)
    || html.match(/<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i)
  if (metaMatch?.[1]) return decodeHtmlEntities(metaMatch[1]).replace(/\s+/g, ' ').trim()
  const h1Match = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)
  const h1 = h1Match ? stripTags(h1Match[1]) : ''
  if (h1 && h1.length >= 4) return h1
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
  return titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : ''
}

function resolveHref(href, baseUrl) {
  const raw = String(href || '').trim()
  if (!raw || raw.startsWith('#') || /^(javascript|mailto|tel|data):/i.test(raw)) return ''
  try {
    const resolved = new URL(raw, baseUrl)
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return ''
    resolved.hash = ''
    return resolved.toString()
  } catch {
    return ''
  }
}

function isFullTextLink(href, text, rel = '') {
  if (/alternate/i.test(rel) && /(html|pdf|article|paper)/i.test(`${href} ${text}`)) return true
  if (/arxiv\.org\/(?:html|pdf)\//i.test(href)) return true
  if (/\/(html|pdf)\//i.test(href) && /\b(html|pdf|full\s*text|paper|article)\b/i.test(text)) return true
  return /^(?:html(?:\s*\(experimental\))?|view\s+html|full\s+text(?:\s+html)?|pdf|view\s+pdf|download\s+pdf)$/i.test(text)
}

function pushUniqueLink(list, seen, entry) {
  if (!entry.href || seen.has(entry.href)) return
  seen.add(entry.href)
  list.push(entry)
}

function collectLinkTagDocs(source, baseUrl, fullText, seen) {
  for (const m of source.matchAll(/<link\b([^>]+)>/gi)) {
    const attrs = m[1]
    const rel = attrs.match(/\brel=["']([^"']+)["']/i)?.[1] || ''
    const href = resolveHref(attrs.match(/\bhref=["']([^"']+)["']/i)?.[1], baseUrl)
    const title = decodeHtmlEntities(attrs.match(/\btitle=["']([^"']+)["']/i)?.[1] || rel)
    if (href && isFullTextLink(href, title, rel)) pushUniqueLink(fullText, seen, { text: title || 'Alternate', href })
  }
}

function collectAnchorDocs(source, baseUrl, fullText, seen) {
  for (const m of source.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = resolveHref(m[1], baseUrl)
    const text = stripTags(m[2]).slice(0, 120)
    if (href && text && isFullTextLink(href, text)) {
      pushUniqueLink(fullText, seen, { text, href })
      if (fullText.length >= 10) break
    }
  }
}

/** Extract full-text / alternate document links (like arXiv `/html/` from `/abs/`). */
export function extractDocumentLinks(html, baseUrl) {
  const fullText = []
  const seen = new Set()
  const source = String(html || '')
  collectLinkTagDocs(source, baseUrl, fullText, seen)
  collectAnchorDocs(source, baseUrl, fullText, seen)
  return fullText
}

/** Find an arXiv HTML full-text link on an arXiv `/abs/` page, or null. */
export function findArxivHtmlLink(baseUrl, documentLinks = []) {
  if (!/arxiv\.org\/abs\//i.test(String(baseUrl || ''))) return null
  const hit = documentLinks.find((link) => /arxiv\.org\/html\//i.test(link.href))
  return hit ? hit.href : null
}

function pickMainHtml(html) {
  const source = String(html || '')
  const bodyMatch = source.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)
  const body = bodyMatch ? bodyMatch[1] : source
  const mainMatch = body.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)
    || body.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)
  if (mainMatch && stripTags(mainMatch[1]).length >= 300) return mainMatch[1]
  return body
}

function stripNoiseBlocks(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|iframe|canvas|form)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(nav|footer|header)\b[^>]*>[\s\S]*?<\/\1>/gi, (block) => {
      // Keep <header> inside an article if it holds the paper's <h1> title.
      if (/^<header\b/i.test(block) && /<h1\b/i.test(block)) return block
      return ' '
    })
}

function renderTable(tableHtml) {
  const rows = []
  for (const rowMatch of tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = []
    for (const cellMatch of rowMatch[1].matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
      cells.push(stripTags(cellMatch[2]).replace(/\|/g, '\\|'))
    }
    if (cells.length) rows.push(cells)
  }
  if (!rows.length) return ''
  const cols = Math.max(...rows.map((r) => r.length))
  const pad = (row) => Array.from({ length: cols }, (_, i) => row[i] || '')
  const lines = [
    `| ${pad(rows[0]).join(' | ')} |`,
    `| ${Array(cols).fill('---').join(' | ')} |`,
    ...rows.slice(1).map((r) => `| ${pad(r).join(' | ')} |`),
  ]
  return `\n\n${lines.join('\n')}\n\n`
}

function convertBlocksToMarkdown(html) {
  let out = html
  out = out.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, inner) => renderTable(inner))
  out = out.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner) => {
    const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).trim()
    return code ? `\n\n\`\`\`\n${code}\n\`\`\`\n\n` : ''
  })
  out = out.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => {
    const text = stripTags(inner)
    return text ? `\n\n${'#'.repeat(Number(level))} ${text}\n\n` : ''
  })
  out = out.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
    const text = stripTags(inner)
    return text ? `\n\n> ${text}\n\n` : ''
  })
  out = out.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => {
    const text = stripTags(inner)
    return text ? `\n- ${text}` : ''
  })
  out = out.replace(/<br\s*\/?>/gi, '\n')
  out = out.replace(/<\/(p|div|section|article|figure|figcaption|ul|ol|dl|dt|dd|tr)>/gi, '\n\n')
  out = out.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
    const text = stripTags(inner)
    return text ? `\`${text}\`` : ''
  })
  out = out.replace(/<[^>]+>/g, ' ')
  return decodeHtmlEntities(out)
}

function normalizeMarkdown(raw) {
  const lines = String(raw || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => (line.startsWith('|') || line.startsWith('```') ? line.trimEnd() : line.replace(/[ \t]+/g, ' ').trim()))
  const compact = []
  let blankRun = 0
  for (const line of lines) {
    if (!line) {
      blankRun += 1
      if (blankRun <= 1 && compact.length > 0) compact.push('')
      continue
    }
    blankRun = 0
    compact.push(line)
  }
  return compact.join('\n').trim()
}

/** Extract markdown headings (`#`..`######`) with character offsets for section jumping. */
export function extractMarkdownSections(markdown) {
  const sections = []
  let offset = 0
  for (const line of String(markdown || '').split('\n')) {
    const m = line.match(/^(#{1,6})\s+(.+)$/)
    if (m) {
      sections.push({ level: m[1].length, title: m[2].trim().slice(0, 140), offset })
      if (sections.length >= 80) break
    }
    offset += line.length + 1
  }
  return sections
}

/** Convert an HTML page into clean Markdown, title, section TOC, and full-text links. */
export function htmlToMarkdown(html, baseUrl = '') {
  const source = String(html || '')
  const title = extractTitle(source)
  const documentLinks = extractDocumentLinks(source, baseUrl)
  const cleaned = stripNoiseBlocks(pickMainHtml(source))
  const markdown = normalizeMarkdown(convertBlocksToMarkdown(cleaned))
  const sections = extractMarkdownSections(markdown)
  return { title, markdown, sections, documentLinks }
}
