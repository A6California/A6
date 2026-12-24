/**
 * The head of a document: its first heading and the dateline under it.
 *
 * Em shortens or rewrites a document by sending the whole new body, and the
 * body it sends often starts at the first section. The title and byline are
 * part of the document, so a rewrite that brings no heading of its own keeps
 * the one the document had.
 */

const HEAD_RE = /^\s*(<h1\b[^>]*>[\s\S]*?<\/h1>)\s*(<p\b[^>]*class="[^"]*\ba6-doc-meta\b[^"]*"[^>]*>[\s\S]*?<\/p>)?\s*(<hr\b[^>]*\/?>)?/i

/** The document's opening heading with its dateline, or '' when it has none. */
export function documentHeadOf(html) {
  const match = HEAD_RE.exec(String(html ?? ''))
  return match ? match.slice(1).filter(Boolean).join('') : ''
}

/** `newBody` with the old document's head put back when the rewrite has no heading of its own. */
export function keepDocumentHead(oldBody, newBody) {
  const next = String(newBody ?? '')
  if (/<h1\b/i.test(next)) return next
  const head = documentHeadOf(oldBody)
  if (!head || !next.trim()) return next
  return `${head}${next}`
}
