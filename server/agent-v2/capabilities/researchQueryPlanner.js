/**
 * Board-aware typed query planner for durable research jobs.
 *
 * Replaces blind static suffixes ("overview key facts and trends") with
 * domain-anchored, role-typed queries informed by the user's board context,
 * earlier board searches, and unvalidated assumptions worth stress-testing.
 *
 * Always fails soft (returns null on missing key, timeout, HTTP error, or
 * unusable output) so a planning hiccup never blocks or fails a research job.
 */

import { resolveOpenRouterEmModel } from './research.js'
import { parseJsonObject } from './researchComposer.js'
import { MAX_SEARCH_QUERY_CHARS, truncateQueryAtWord } from '../jobs/museJobStore.js'
import { resolveA6Model } from '../../agent/shared/a6ModelRegistry.js'

const OPENROUTER_RESPONSES_URL = 'https://openrouter.ai/api/v1/responses'
const PLAN_QUERY_TIMEOUT_MS = 15_000
const PLAN_GROUNDING_CHARS = 2_500
const MAX_BOARD_SOURCES_SUMMARY_CHARS = 800
const MAX_PLANNED_QUERIES = 6
const URL_RE = /https?:\/\//i

export const QUERY_ROLES = Object.freeze(['scout', 'gap', 'disconfirm', 'mechanism', 'benchmark'])
const ROLE_SET = new Set(QUERY_ROLES)

export const QUERY_PLAN_MODEL = resolveOpenRouterEmModel(
  ['MUSE_V2_RESEARCH_PLAN_MODEL', 'MUSE_V2_RESEARCH_EXTRACT_MODEL'],
  resolveA6Model('researchExtract'),
)

/** Number of planned queries to aim for based on the requested report style. */
export function targetQueryCount(outputStyle) {
  return outputStyle === 'executive_summary' ? 3 : MAX_PLANNED_QUERIES
}

function coerceQueryEntry(item) {
  if (typeof item === 'string') return { text: item, role: 'gap' }
  if (item && typeof item === 'object' && typeof item.query === 'string') {
    const rawRole = typeof item.role === 'string' ? item.role.trim().toLowerCase() : ''
    return { text: item.query, role: ROLE_SET.has(rawRole) ? rawRole : 'gap' }
  }
  return null
}

function cleanQueryText(text) {
  const collapsed = String(text || '').trim().replace(/\s+/g, ' ')
  if (!collapsed || URL_RE.test(collapsed)) return ''
  return truncateQueryAtWord(collapsed, MAX_SEARCH_QUERY_CHARS)
}

/**
 * Normalize strings or `{ query, role }` objects into unique, clamped search queries.
 * Rejects URLs and blanks, caps at `max`, and defaults unknown roles to `'gap'`.
 */
export function normalizePlannedQueries(rawQueries, { max = MAX_PLANNED_QUERIES } = {}) {
  if (!Array.isArray(rawQueries)) return { queries: [], entries: [] }
  const seen = new Set()
  const entries = []
  for (const item of rawQueries) {
    if (entries.length >= max) break
    const coerced = coerceQueryEntry(item)
    const query = coerced ? cleanQueryText(coerced.text) : ''
    const key = query.toLowerCase()
    if (!query || seen.has(key)) continue
    seen.add(key)
    entries.push({ query, role: coerced.role })
  }
  return { queries: entries.map((e) => e.query), entries }
}

function hostnameOf(url) {
  try {
    return new URL(String(url || '')).hostname.replace(/^www\./i, '')
  } catch {
    return ''
  }
}

function formatBoardSourcesSummary(boardSources = []) {
  if (!Array.isArray(boardSources) || !boardSources.length) return ''
  const lines = []
  for (const source of boardSources.slice(0, 8)) {
    const label = String(source?.title || source?.url || '').trim().replace(/\s+/g, ' ')
    if (!label) continue
    const host = hostnameOf(source?.url)
    lines.push(host && host !== label ? `- ${label} (${host})` : `- ${label}`)
  }
  return lines.join('\n').slice(0, MAX_BOARD_SOURCES_SUMMARY_CHARS)
}

function buildGroundingSection(userGrounding) {
  const text = typeof userGrounding?.text === 'string' ? userGrounding.text.trim() : ''
  if (!text) return ''
  return `\nBoard & memory context (what the user already has):\n${text.slice(0, PLAN_GROUNDING_CHARS)}\n`
}

function buildBoardSourcesSection(boardSources) {
  const summary = formatBoardSourcesSummary(boardSources)
  return summary ? `\nEarlier searches already on this board:\n${summary}\n` : ''
}

function buildHeaderLines(topic, title, focusAreas, outputStyle, targetCount) {
  const cleanTopic = String(topic || '').trim()
  const cleanTitle = String(title || '').trim()
  const areas = Array.isArray(focusAreas) ? focusAreas.map((a) => String(a || '').trim()).filter(Boolean) : []
  const lines = [`Research subject: ${cleanTopic}`]
  if (cleanTitle && cleanTitle !== cleanTopic) lines.push(`Report title: ${cleanTitle}`)
  if (areas.length) lines.push(`Requested focus angles: ${areas.join('; ')}`)
  lines.push(`Output style: ${outputStyle}`)
  lines.push(`Target query count: ${targetCount}`)
  return lines
}

/** Build the OpenRouter Responses prompt that plans typed, domain-anchored queries. */
export function buildQueryPlannerPrompt(options = {}) {
  const outputStyle = options.outputStyle || 'deep_dive'
  const targetCount = options.targetCount ?? targetQueryCount(outputStyle)
  const headerLines = buildHeaderLines(options.topic, options.title, options.focusAreas, outputStyle, targetCount)
  const groundingSection = buildGroundingSection(options.userGrounding)
  const boardSourcesSection = buildBoardSourcesSection(options.boardSources)

  return `You are Em's Research Planner inside A6, a local-first thinking canvas.
Your job is to plan ${targetCount} distinct web search queries that gather the most valuable new evidence for the report below.

${headerLines.join('\n')}
${groundingSection}${boardSourcesSection}
RULES:
1. Read the board first. Note what the board and prior searches already cover so queries build on what the user explored instead of re-fetching it. Treat the board as what they already have, not topics to avoid: the core of the ask usually still needs fresh sources. If the board defines a private project, product, or codename, search for the underlying public domain, mechanism, or comparable systems rather than querying the private codename verbatim.
2. Spot 0–2 unvalidated assumptions. Notice any cause-and-effect claim, sweeping "always" or "everyone", single approach treated as the obvious bet, premise taken as given, or tension with another board note. When there is one, include a \`disconfirm\` query written in the words a critic, failure report, or rival explanation would use — not the claim with "not" added. When there is no doubtful claim, spend that query on new ground.
3. Build queries that reach different places:
   - Split the ask across its distinct parts (tasks, objects, methods, named areas).
   - Name established approaches, standards, rules, tools, or theories specialists actually use.
   - Fill missing angles: rival approaches, why it works or fails, real-use evidence, measurable benchmarks, limits and risks, neighboring fields.
   - Keep 6–11 specific content words per query, anchoring the user's domain/setting alongside specialist terms so search engines rank exact-domain hits high instead of drowning in generic matches.
   - Vary vocabulary across queries. Paraphrase check: if two queries would likely return the same top results, replace one with a different part, mechanism, or named approach.
   - Zero filler such as "overview", "key trends", "implications", "comprehensive review", or "statistics recent". Zero URLs.
   - Tag each query with the role that honestly describes it: \`scout\`, \`gap\`, \`disconfirm\`, \`mechanism\`, or \`benchmark\`.

Return ONLY valid JSON (no markdown fences):
{
  "assumptions": ["short untested assumption if any"],
  "queries": [
    { "query": "6-11 specific content words anchored to domain", "role": "gap" }
  ]
}`
}

/** Validate a parsed planner JSON object; returns null when fewer than 2 usable queries exist. */
export function parseQueryPlanResponse(raw, { max = MAX_PLANNED_QUERIES } = {}) {
  if (!raw || typeof raw !== 'object') return null
  const { queries, entries } = normalizePlannedQueries(raw.queries, { max })
  if (queries.length < 2) return null
  const assumptions = Array.isArray(raw.assumptions)
    ? raw.assumptions
        .map((item) => (typeof item === 'string' ? item.trim().slice(0, 240) : ''))
        .filter(Boolean)
        .slice(0, 3)
    : []
  return { queries, entries, assumptions }
}

function extractResponseText(data) {
  return data?.output?.find((o) => o.type === 'message')?.content?.find((c) => c.type === 'output_text')?.text || ''
}

function requestBodyForPlan(options, count) {
  return JSON.stringify({
    model: options.model || QUERY_PLAN_MODEL,
    input: buildQueryPlannerPrompt({ ...options, targetCount: count }),
    max_output_tokens: 900,
  })
}

/**
 * Ask the fast planner model for targeted research queries.
 * Returns `{ queries, entries, assumptions, model }`, or `null` on any failure.
 */
export async function planResearchQueries(options = {}) {
  const { apiKey, topic, outputStyle } = options
  if (!apiKey || !String(topic || '').trim()) return null
  const model = options.model || QUERY_PLAN_MODEL
  const fetchImpl = options.fetchImpl || fetch
  const timeoutMs = options.timeoutMs ?? PLAN_QUERY_TIMEOUT_MS
  const count = targetQueryCount(outputStyle)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(OPENROUTER_RESPONSES_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: requestBodyForPlan(options, count),
      signal: controller.signal,
    })
    if (!res.ok) return null
    const data = await res.json()
    const parsed = parseJsonObject(extractResponseText(data), 'research query planner')
    const plan = parseQueryPlanResponse(parsed, { max: count })
    return plan ? { ...plan, model } : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
