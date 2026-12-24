/**
 * Citation support — does the text a source actually supplied back the claim it is cited on?
 *
 * The writer model places `[[n]]` tokens. Before this check, any in-range number was accepted,
 * so a reviewer's opinion could be footnoted to the vendor's press release and a date could be
 * cited to a page that gives a different date. This runs between the writer and
 * `renderCitationMarkers` and is fully deterministic:
 *
 * - A citation stays when the cited source's text carries the claim's distinctive words and
 *   every number in the claim.
 * - When it does not, the citation moves to the source whose text does, if one exists.
 * - Otherwise the citation is dropped. A dated claim whose cited source gives a different day
 *   for the same month is recorded as a conflict.
 * - A source with no fetched text cannot be checked. Its citations are kept and counted as
 *   unchecked, so a provider that returns no snippets degrades to the old behaviour instead of
 *   stripping every reference.
 *
 * Lexical, not semantic: it catches "this source never said that", not subtle paraphrase drift.
 */

const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
]
const MONTH_ALIASES = new Map(
  MONTHS.flatMap((m, i) => [[m, i], [m.slice(0, 3), i], ...(m === 'september' ? [['sept', i]] : [])])
)

const STOPWORDS = new Set(`
  the and for are but not you all any can had her was one our out has have his how its may new now
  old see two who did get let put say she too use that with this from they will would there their
  what when which while where about after again also been before being both could does doing down
  each even every into just more most much must only other over same should some such than then
  these those through under very were your yours them very itself than said says like many make
  made per via upon among within without across around because between during further here once
  why whom whose onto toward towards yet nor off own few whereas however although though
`.split(/\s+/).filter(Boolean))

/** Share of the claim's words another source must carry beyond the cited one to take the citation. */
const CLEARLY_BETTER = 0.25

const CITE_TOKEN_RE = /\[\[\s*([\d\s,]+?)\s*\]\]/g
const BLOCK_TAG_RE = /<\/?(?:p|li|h[1-6]|blockquote|ul|ol|br|hr)\b[^>]*>/gi

function stem(word) {
  let w = word
  for (const suffix of ['ing', 'ed', 'es', 'ly', 's']) {
    if (w.length > suffix.length + 3 && w.endsWith(suffix)) {
      w = w.slice(0, -suffix.length)
      break
    }
  }
  return w
}

function normalize(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .toLowerCase()
}

function contentWords(text) {
  const out = new Set()
  for (const raw of normalize(text).match(/[a-z][a-z'’-]{2,}/g) || []) {
    const w = raw.replace(/['’]s$/, '').replace(/['’-]/g, '')
    if (w.length < 3 || STOPWORDS.has(w) || MONTH_ALIASES.has(w)) continue
    out.add(stem(w))
  }
  return out
}

function numbers(text) {
  return new Set((normalize(text).match(/\d+(?:[.,]\d+)*/g) || []).map((n) => n.replace(/,/g, '')))
}

/** `{ month, day }` pairs like "May 8", "8 May", "Sept. 12th". */
function monthDays(text) {
  const s = normalize(text)
  const out = []
  const monthWord = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\\.?'
  for (const m of s.matchAll(new RegExp(`\\b${monthWord}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'g'))) {
    out.push({ month: MONTH_ALIASES.get(m[1]), day: Number(m[2]) })
  }
  for (const m of s.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${monthWord}`, 'g'))) {
    out.push({ month: MONTH_ALIASES.get(m[2]), day: Number(m[1]) })
  }
  return out.filter((d) => Number.isInteger(d.month) && d.day >= 1 && d.day <= 31)
}

const MONTH_LABEL = (d) => `${MONTHS[d.month][0].toUpperCase()}${MONTHS[d.month].slice(1)} ${d.day}`

/** Text a source supplied: fetched snippet(s), never its title alone. */
export function sourceEvidenceText(source) {
  return String(source?.text || source?.content || '').trim()
}

/**
 * Score one claim against one source's text.
 *
 * @returns {{ supported: boolean, score: number, conflict: null | { claimed: string, source: string } }}
 */
export function scoreClaimAgainstSource(claim, text) {
  const evidence = String(text || '')
  const claimWords = contentWords(claim)
  const evidenceWords = contentWords(evidence)
  let shared = 0
  for (const w of claimWords) if (evidenceWords.has(w)) shared++
  const score = claimWords.size ? shared / claimWords.size : 0

  const claimDates = monthDays(claim)
  const evidenceDates = monthDays(evidence)
  for (const d of claimDates) {
    const sameMonth = evidenceDates.filter((e) => e.month === d.month)
    if (sameMonth.length && !sameMonth.some((e) => e.day === d.day)) {
      return { supported: false, score: 0, conflict: { claimed: MONTH_LABEL(d), source: MONTH_LABEL(sameMonth[0]) } }
    }
  }

  const evidenceNumbers = numbers(evidence)
  const numbersOk = [...numbers(claim)].every((n) => evidenceNumbers.has(n))
  const enoughWords = claimWords.size <= 2 ? shared === claimWords.size && shared > 0 : shared >= 2 && score >= 0.4
  return { supported: numbersOk && enoughWords, score, conflict: null }
}

/** Plain text of the clause a citation token closes: back to the previous token or sentence end. */
function claimBefore(html, tokenStart, floor) {
  const slice = html.slice(floor, tokenStart).replace(BLOCK_TAG_RE, '\n')
  const text = slice.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/[ \t]*\n[ \t]*/g, '\n')
  const parts = text.split(/(?<=[.!?])\s+|\n+/).map((p) => p.trim()).filter(Boolean)
  return parts.length ? parts[parts.length - 1] : ''
}

/**
 * Rewrite `[[n]]` tokens so each number points at a source whose text supports its claim.
 *
 * @param {string} html writer output with `[[n]]` tokens
 * @param {Array<{n: number, title?: string, text?: string, content?: string}>} sources
 * @returns {{ html: string, attribution: {
 *   checked: number, kept: number, reassigned: number, dropped: number, unchecked: number,
 *   conflicts: Array<{ claim: string, n: number, claimed: string, source: string }>,
 *   changes: Array<{ claim: string, from: number, to: number | null, reason: string }>,
 * } }}
 */
export function checkCitationSupport(html, sources = []) {
  const attribution = { checked: 0, kept: 0, reassigned: 0, dropped: 0, unchecked: 0, conflicts: [], changes: [] }
  if (typeof html !== 'string' || !html) return { html: html || '', attribution }

  const byNumber = new Map(sources.map((s) => [s.n, s]))
  const withText = sources.filter((s) => sourceEvidenceText(s))
  let floor = 0
  let out = ''
  let cursor = 0

  for (const m of html.matchAll(CITE_TOKEN_RE)) {
    const claim = claimBefore(html, m.index, floor)
    floor = m.index + m[0].length
    const cited = String(m[1]).split(',').map((x) => parseInt(x.trim(), 10)).filter(Number.isInteger)
    const keep = []
    const add = (n) => { if (!keep.includes(n)) keep.push(n) }

    for (const n of cited) {
      const source = byNumber.get(n)
      // Out-of-range numbers are renderCitationMarkers' job to drop and count.
      if (!source) { add(n); continue }
      const text = sourceEvidenceText(source)
      if (!text) { attribution.unchecked++; add(n); continue }

      attribution.checked++
      const own = scoreClaimAgainstSource(claim, text)
      if (own.conflict) attribution.conflicts.push({ claim: claim.slice(0, 160), n, ...own.conflict })

      let best = null
      for (const other of withText) {
        if (other.n === n) continue
        const s = scoreClaimAgainstSource(claim, sourceEvidenceText(other))
        if (s.supported && (!best || s.score > best.score)) best = { n: other.n, score: s.score }
      }
      // A vendor page shares the product's name with every review of it, so passing the bar is
      // not enough when another source carries clearly more of the claim.
      if (own.supported && !(best && best.score >= own.score + CLEARLY_BETTER)) {
        attribution.kept++
        add(n)
        continue
      }
      if (best) {
        attribution.reassigned++
        attribution.changes.push({ claim: claim.slice(0, 160), from: n, to: best.n, reason: 'text supports a different source' })
        add(best.n)
      } else {
        attribution.dropped++
        attribution.changes.push({
          claim: claim.slice(0, 160),
          from: n,
          to: null,
          reason: own.conflict ? `source says ${own.conflict.source}` : 'no source text supports the claim',
        })
      }
    }

    out += html.slice(cursor, m.index) + (keep.length ? `[[${keep.join(',')}]]` : '')
    cursor = m.index + m[0].length
  }
  out += html.slice(cursor)
  return { html: out, attribution }
}
