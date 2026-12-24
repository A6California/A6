/**
 * What goes out with a search, so a light ask ("today's news") still comes back at its best.
 *
 * Em's query is often a few words. The model that runs the search sees only that text: it
 * does not know today's date, how fresh the results must be, or whether the person wants
 * news or research. So the tool sends a short brief with the query: today's date, the
 * recency window, the kind of sources to prefer, and a request for each result's own
 * publication date. Tavily takes the same intent as its own filters instead (topic,
 * time_range), because it searches the query text literally.
 */

export const RECENCY = ['day', 'week', 'month', 'year']
export const KINDS = ['news', 'research', 'general']

const WINDOW_DAYS = { day: 2, week: 7, month: 31, year: 366 }
const WINDOW_WORDS = { day: 'the last day or two', week: 'the last 7 days', month: 'the last month', year: 'the last year' }

const KIND_LINES = {
  news: 'Prefer established news outlets and wire services. One result per story; skip roundup pages when the original article is available.',
  research: 'Prefer the papers themselves: arXiv, ACM Digital Library, IEEE, journal and lab pages. Link the paper\'s own page, not a blog about it.',
  general: '',
}

export function normalizeRecency(value) {
  const v = String(value || '').trim().toLowerCase()
  return RECENCY.includes(v) ? v : ''
}

export function normalizeKind(value) {
  const v = String(value || '').trim().toLowerCase()
  return KINDS.includes(v) ? v : ''
}

/** "Wednesday, November 18, 2026" in the person's time zone; UTC when it is unknown or bad. */
export function todayLine(now = new Date(), timeZone) {
  const opts = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }
  try {
    return new Intl.DateTimeFormat('en-US', { ...opts, ...(timeZone ? { timeZone } : {}) }).format(now)
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' }).format(now)
  }
}

/** YYYY-MM-DD: the oldest publication date that still counts as inside the window. */
export function windowStart(recency, now = new Date()) {
  const days = WINDOW_DAYS[normalizeRecency(recency)]
  if (!days) return ''
  return new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10)
}

/**
 * The text the search model receives in place of the bare query.
 * @param {string} query
 * @param {{ recency?: string, kind?: string, now?: Date, timeZone?: string }} [options]
 */
export function buildSearchBrief(query, { recency, kind, now = new Date(), timeZone, personContext = '' } = {}) {
  const r = normalizeRecency(recency)
  const k = normalizeKind(kind)
  const lines = [`Today is ${todayLine(now, timeZone)}.`, `Search the web for: ${String(query || '').trim()}`]
  if (r) lines.push(`Only results published in ${WINDOW_WORDS[r]} (on or after ${windowStart(r, now)}).`)
  if (k && KIND_LINES[k]) lines.push(KIND_LINES[k])
  // Who it is for (searchContext.js): ranks results inside the topic, never replaces it.
  if (personContext) lines.push(personContext)
  lines.push('For each result, state the publication date the page gives, and link the page itself.')
  return lines.join('\n')
}

/** Tavily's own filters for the same intent. */
export function tavilyFilters({ recency, kind } = {}) {
  const r = normalizeRecency(recency)
  const k = normalizeKind(kind)
  return {
    ...(k === 'news' ? { topic: 'news' } : {}),
    ...(r ? { time_range: r } : {}),
  }
}

/**
 * Mark sources whose own date is older than the window asked for. A source with no date is
 * left alone: unknown is not old.
 */
export function markOutsideWindow(sources, recency, now = new Date()) {
  const start = windowStart(recency, now)
  if (!start) return sources
  return sources.map((s) => {
    const published = String(s.published || '')
    if (!published) return s
    // A month-only date ("2026-11") is inside when its month reaches the window.
    const comparable = published.length === 7 ? `${published}-31` : published
    return comparable < start ? { ...s, outsideWindow: true } : s
  })
}

/**
 * A light ask often names its own intent ("today's news", "latest papers"). When Em leaves
 * recency or kind out, read them from the words of the query and the person's message.
 * An explicit argument always wins.
 */
export function inferIntent(text, { recency, kind } = {}) {
  const t = String(text || '').toLowerCase()
  let r = normalizeRecency(recency)
  let k = normalizeKind(kind)
  if (!r) {
    if (/\b(today|today's|tonight|this morning|breaking|right now|yesterday)\b/.test(t)) r = 'day'
    else if (/\b(this week|latest|recent|recently|newest|past week|anything new|what's new)\b/.test(t)) r = 'week'
    else if (/\b(this month|past month)\b/.test(t)) r = 'month'
    else if (/\b(this year|past year)\b/.test(t)) r = 'year'
  }
  if (!k) {
    if (/\b(papers?|research|study|studies|arxiv|preprints?|journal|academic)\b/.test(t)) k = 'research'
    else if (/\b(news|headlines?|stories|happening|current events)\b/.test(t)) k = 'news'
  }
  // Research moves slower than news: "recent papers" means the last month or so, not 7 days.
  if (k === 'research' && r === 'week' && !normalizeRecency(recency)) r = 'month'
  return { recency: r, kind: k }
}
