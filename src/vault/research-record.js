import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { atomicWriteFile } from '../lib/atomic-write.js'
import { vaultPaths } from '../lib/paths.js'
import { isCommentBoardId } from './comments.js'

/**
 * What Em found on the web, per board, so later turns and reports can use it:
 *
 *   research/<boardId>.jsonl   one row per quote:
 *   { v: 1, at, query, provider, engine, url, title, publisher, quote }
 *
 * A vault file because reports on the board footnote these quotes; a deleted app-data folder
 * must not leave a footnote with nothing behind it. Nothing indexes it — a board's file is
 * capped small enough to read whole.
 *
 * Trimming: there is no time limit. When a board's file passes RECORD_CAP_BYTES, the oldest
 * rows whose url is cited nowhere else in the vault go first. A row whose url appears in any
 * other vault file (a report on any board, a note, a thread) is never trimmed, even if the
 * report that first cited it is gone. Cited rows alone may keep a file above the cap.
 */

export const RECORD_VERSION = 1
export const RECORD_CAP_BYTES = 256 * 1024
const QUOTE_CHARS = 600
const QUOTES_PER_SOURCE = 3
const MIN_QUOTE_CHARS = 40
const SCAN_MAX_FILE_BYTES = 4 * 1024 * 1024
const SCAN_MAX_TOTAL_BYTES = 64 * 1024 * 1024
const SKIP_DIRS = new Set(['assets', 'research', '.git', 'node_modules'])

export function researchRecordDir(vaultRoot) {
  return join(vaultPaths(vaultRoot).root, 'research')
}

export function researchRecordFile(vaultRoot, boardId) {
  if (!isCommentBoardId(boardId)) throw new Error(`Unknown board id ${boardId}`)
  return join(researchRecordDir(vaultRoot), `${boardId}.jsonl`)
}

function cutAtWord(text, max) {
  const s = String(text || '').trim()
  if (s.length <= max) return s
  const cut = s.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.—-]+$/, '')}…`
}

function publisherOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '')
  } catch {
    return ''
  }
}

/**
 * Split a source's text into short quotes. Exa separates excerpts from different parts of a
 * page with `...` / `[...]` lines; markdown headings are page chrome, not something it said.
 */
export function quotesFromContent(content) {
  const out = []
  for (const piece of String(content || '').split(/\n\s*\[?(?:\.\.\.|…)\]?\s*\n|\n{2,}/)) {
    const clean = piece.replace(/^#+\s.*$/gm, '').replace(/\s+/g, ' ').trim()
    if (clean.length < MIN_QUOTE_CHARS) continue
    const quote = cutAtWord(clean, QUOTE_CHARS)
    if (!out.includes(quote)) out.push(quote)
    if (out.length >= QUOTES_PER_SOURCE) break
  }
  return out
}

function rowKey(row) {
  return `${row.url}\n${row.quote}`
}

function parseRows(text) {
  const rows = []
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue
    try {
      const row = JSON.parse(line)
      if (row && typeof row.url === 'string' && typeof row.quote === 'string') rows.push(row)
    } catch { /* a torn line is skipped, never fatal */ }
  }
  return rows
}

/** The board's record, oldest first. A missing or unreadable file is an empty record. */
export async function readResearchRecord(vaultRoot, boardId) {
  if (!isCommentBoardId(boardId)) return []
  const file = researchRecordFile(vaultRoot, boardId)
  if (!existsSync(file)) return []
  return parseRows(await readFile(file, 'utf8').catch(() => ''))
}

const serialize = (rows) => rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : '')

const locks = new Map()
function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve()
  const next = prev.then(fn, fn)
  locks.set(key, next.catch(() => {}))
  return next
}

/**
 * Urls from `candidates` that appear in any vault file other than the research record itself.
 * Reports store their Sources as html, so `&` in a url may be written `&amp;`.
 */
export async function citedUrlsInVault(vaultRoot, candidates) {
  const pending = new Map()
  for (const url of new Set(candidates)) {
    pending.set(url, [url, url.replace(/&/g, '&amp;'), JSON.stringify(url).slice(1, -1)])
  }
  const cited = new Set()
  const root = vaultPaths(vaultRoot).root
  let budget = SCAN_MAX_TOTAL_BYTES

  async function walk(dir) {
    if (!pending.size || budget <= 0) return
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!pending.size || budget <= 0) return
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) || relative(root, dir) !== '') await walk(path)
        continue
      }
      if (!/\.(json|jsonl|md)$/i.test(entry.name)) continue
      const info = await stat(path).catch(() => null)
      if (!info || info.size > SCAN_MAX_FILE_BYTES) continue
      budget -= info.size
      const text = await readFile(path, 'utf8').catch(() => '')
      for (const [url, forms] of pending) {
        if (forms.some((form) => text.includes(form))) {
          cited.add(url)
          pending.delete(url)
        }
      }
    }
  }
  await walk(root)
  return cited
}

/**
 * Drop the oldest uncited rows until the record fits `capBytes`. Cited rows always stay.
 * @returns {Promise<{ rows: Array, trimmed: number }>}
 */
export async function trimResearchRows(vaultRoot, rows, capBytes = RECORD_CAP_BYTES) {
  let size = Buffer.byteLength(serialize(rows))
  if (size <= capBytes) return { rows, trimmed: 0 }
  const cited = await citedUrlsInVault(vaultRoot, rows.map((row) => row.url))
  const drop = new Set()
  for (let i = 0; i < rows.length && size > capBytes; i++) {
    if (cited.has(rows[i].url)) continue
    drop.add(i)
    size -= Buffer.byteLength(JSON.stringify(rows[i])) + 1
  }
  return { rows: rows.filter((_, i) => !drop.has(i)), trimmed: drop.size }
}

/**
 * Add one search's sources to the board's record. Sources with no text add nothing: the record
 * is for what a source said, and a bare url is already in the report's Sources list.
 *
 * @param {{ query: string, provider?: string, engine?: string,
 *   results: Array<{ url?: string, title?: string, content?: string }> }} search
 * @returns {Promise<{ added: number, trimmed: number }>}
 */
export async function recordSearchResults(vaultRoot, boardId, search, { now = Date.now(), capBytes = RECORD_CAP_BYTES } = {}) {
  if (!isCommentBoardId(boardId)) return { added: 0, trimmed: 0 }
  const fresh = []
  for (const result of search?.results || []) {
    if (!result?.url || !/^https?:\/\//i.test(result.url)) continue
    for (const quote of quotesFromContent(result.content)) {
      fresh.push({
        v: RECORD_VERSION,
        at: new Date(now).toISOString(),
        query: cutAtWord(search.query || '', 200),
        provider: search.provider || '',
        engine: search.engine || '',
        url: result.url,
        title: cutAtWord(result.title || '', 200),
        publisher: publisherOf(result.url),
        quote,
      })
    }
  }
  if (!fresh.length) return { added: 0, trimmed: 0 }

  const file = researchRecordFile(vaultRoot, boardId)
  return withLock(file, async () => {
    const rows = await readResearchRecord(vaultRoot, boardId)
    const seen = new Set(rows.map(rowKey))
    const added = fresh.filter((row) => !seen.has(rowKey(row)) && seen.add(rowKey(row)))
    if (!added.length) return { added: 0, trimmed: 0 }
    const { rows: kept, trimmed } = await trimResearchRows(vaultRoot, [...rows, ...added], capBytes)
    await atomicWriteFile(file, serialize(kept), { keepBak: false })
    return { added: added.length, trimmed }
  })
}

// ── Reading it back ───────────────────────────────────────────────────────────

const STOP = new Set('the and for with from that this what when how why are was were about into over than then them they their your you its has have had not but all any can will would which who'.split(' '))

function stem(word) {
  for (const suffix of ['ing', 'ed', 'es', 's']) {
    if (word.length > suffix.length + 3 && word.endsWith(suffix)) return word.slice(0, -suffix.length)
  }
  return word
}

function words(text) {
  return new Set((String(text || '').toLowerCase().match(/[a-z0-9][a-z0-9'-]{2,}/g) || []).filter((w) => !STOP.has(w)).map(stem))
}

const newestFirst = (a, b) => (a.at === b.at ? 0 : a.at < b.at ? 1 : -1)

/** Rows grouped by url, newest first, each with its quotes and the searches that found it. */
function bySource(rows) {
  const map = new Map()
  for (const row of rows) {
    const entry = map.get(row.url) || { url: row.url, title: row.title, publisher: row.publisher, quotes: [], queries: [], at: row.at }
    if (!entry.quotes.includes(row.quote)) entry.quotes.push(row.quote)
    if (row.query && !entry.queries.includes(row.query)) entry.queries.push(row.query)
    if (row.at > entry.at) entry.at = row.at
    if (!entry.title && row.title) entry.title = row.title
    map.set(row.url, entry)
  }
  return [...map.values()].sort(newestFirst)
}

/** What a source says counts fully; the query that happened to find it counts half. */
function rank(sources, query) {
  const want = words(query)
  if (!want.size) return sources
  return sources
    .map((s, i) => {
      const said = words(`${s.title} ${s.quotes.join(' ')}`)
      const foundBy = words(s.queries.join(' '))
      let hits = 0
      for (const w of want) hits += said.has(w) ? 1 : foundBy.has(w) ? 0.5 : 0
      return { s, score: hits / want.size, i }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.s)
}

const shortDate = (iso) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export const TURN_LINE_CHARS = 300

/** One line before the user's words: which searches the record holds. Empty when it holds none. */
export function researchRecordLine(rows) {
  if (!rows.length) return ''
  const searches = new Map()
  for (const row of rows) {
    const key = row.query || '(untitled search)'
    const entry = searches.get(key) || { at: row.at, urls: new Set() }
    entry.urls.add(row.url)
    if (row.at > entry.at) entry.at = row.at
    searches.set(key, entry)
  }
  const head = '[Earlier web searches on this board — recall_research reads what each source said] '
  const parts = []
  let used = head.length
  for (const [query, entry] of [...searches].sort((a, b) => newestFirst(a[1], b[1]))) {
    const part = `"${cutAtWord(query, 60)}" (${shortDate(entry.at)}, ${entry.urls.size} source${entry.urls.size === 1 ? '' : 's'})`
    if (used + part.length + 2 > TURN_LINE_CHARS) break
    parts.push(part)
    used += part.length + 2
  }
  return parts.length ? `${head}${parts.join('; ')}` : ''
}

export const RECALL_MAX_SOURCES = 6
export const RECALL_MAX_CHARS = 4_000

/**
 * What `recall_research` returns: the sources that best match `query` (newest first when no
 * query), each with what it said, capped at RECALL_MAX_SOURCES and RECALL_MAX_CHARS of quotes.
 */
export function recallFromRecord(rows, query = '') {
  const ranked = rank(bySource(rows), query)
  const sources = []
  let chars = 0
  for (const s of ranked) {
    if (sources.length >= RECALL_MAX_SOURCES || chars >= RECALL_MAX_CHARS) break
    const quotes = []
    for (const q of s.quotes) {
      if (chars + q.length > RECALL_MAX_CHARS) break
      quotes.push(q)
      chars += q.length
    }
    if (!quotes.length) continue
    sources.push({ title: s.title || s.publisher, url: s.url, publisher: s.publisher, foundBy: s.queries.slice(0, 3), at: s.at, says: quotes })
  }
  return {
    sources,
    totalSources: bySource(rows).length,
    note: sources.length
      ? 'Quotes as fetched when the search ran. Credit a claim only to the source that says it.'
      : rows.length ? 'Nothing in this board\'s earlier searches matches that.' : 'No earlier web searches on this board.',
  }
}

export const WRITER_MAX_SOURCES = 8
export const WRITER_SOURCE_CHARS = 900

/** Earlier sources for a report writer, shaped like search results ({ title, url, content }). */
export function writerSourcesFromRecord(rows, query) {
  return rank(bySource(rows), query)
    .slice(0, WRITER_MAX_SOURCES)
    .map((s) => ({ title: s.title || s.publisher, url: s.url, content: cutAtWord(s.quotes.join('\n'), WRITER_SOURCE_CHARS) }))
}
