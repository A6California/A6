/**
 * Sectioned research composition — plan once, write sections in parallel.
 *
 * **Why this exists.** A live workflow trace showed a 2m54s research job spending 2m27s (84%)
 * in a single synthesis call generating ~2000 words sequentially. Gather was already
 * parallelised down to 23s for six queries; synthesis had become the whole cost. Splitting the
 * document into independently-written `h2` sections makes total time track the *longest*
 * section rather than the sum of all of them.
 *
 * **Why it should also read better.** The planning pass has to name a thesis and say what each
 * section argues before any prose exists. That is a different job from writing, and doing it
 * explicitly is how a report gets a spine instead of discovering its argument while producing
 * paragraph nineteen.
 *
 * **Scope: `deep_dive` only.** Executive summaries (400–600 words) and annotated
 * bibliographies are already fast enough single-pass, and splitting them would cost more in
 * coherence than it saves in latency.
 *
 * Fails soft: any error here throws, and `emJobStepLogic` falls back to the single-pass
 * `synthesizeResearchReportHtml`. Set `MUSE_V2_RESEARCH_COMPOSER=off` to skip it entirely.
 */

import {
  assembleResearchReportHtml,
  buildSourceList,
  formatSourcesForPrompt,
  SOURCE_ATTRIBUTION_RULES,
  resolveOpenRouterEmModel,
  PROSE_DISCIPLINE,
} from './research.js'
import { formatUserGroundingForPrompt } from '../jobs/researchUserGrounding.js'
import { resolveA6Model } from '../../agent/shared/a6ModelRegistry.js'

const OPENROUTER_RESPONSES_URL = 'https://openrouter.ai/api/v1/responses'

/** Sections written at once. Above ~3 the provider queues them anyway and errors get noisier. */
const SECTION_CONCURRENCY = 3

/** Per-call ceilings. A section is a fraction of a document, so it needs far less than the monolith. */
const PLAN_TIMEOUT_MS = 45_000
const SECTION_TIMEOUT_MS = 90_000

/** Each section sees the corpus; capped lower than the single-pass 32k since we send it N times. */
const SECTION_EXCERPT_CHARS = 20_000
const PLAN_EXCERPT_CHARS = 24_000

/** Below this many words of surviving body text the result is not a deep dive — fail to fallback. */
const MIN_BODY_WORDS = 600

/** Planner: cheap and fast — it produces an outline, not prose. */
const PLAN_MODEL = resolveOpenRouterEmModel(
  ['MUSE_V2_RESEARCH_PLAN_MODEL', 'MUSE_V2_RESEARCH_EXTRACT_MODEL'],
  resolveA6Model('researchExtract'),
)

/** Section writer: the voice model. Same role as the single-pass writer. */
const WRITE_MODEL = resolveOpenRouterEmModel(
  ['MUSE_V2_RESEARCH_WRITE_MODEL', 'MUSE_V2_RESEARCH_SYNTH_MODEL'],
  resolveA6Model('researchWrite'),
)

export function isComposerEnabled() {
  return String(process.env.MUSE_V2_RESEARCH_COMPOSER || '').trim().toLowerCase() !== 'off'
}

// ── OpenRouter helper ─────────────────────────────────────────────────────────

async function callResponsesJson({ model, input, maxOutputTokens, timeoutMs, apiKey, label }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(OPENROUTER_RESPONSES_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, input, max_output_tokens: maxOutputTokens }),
      signal: controller.signal,
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(`${label} HTTP ${res.status}: ${err?.error?.message || res.statusText}`)
    }
    const data = await res.json()
    const text =
      data.output?.find((o) => o.type === 'message')?.content?.find((c) => c.type === 'output_text')?.text || ''
    return parseJsonObject(text, label)
  } finally {
    clearTimeout(timer)
  }
}

/** Tolerate code fences and leading prose around the JSON object. */
export function parseJsonObject(text, label = 'response') {
  let trimmed = String(text || '').trim()
  if (trimmed.startsWith('```')) {
    trimmed = trimmed.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim()
  }
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error(`No JSON object in ${label} response`)
  try {
    return JSON.parse(trimmed.slice(start, end + 1))
  } catch {
    throw new Error(`Invalid ${label} JSON`)
  }
}

// ── Plan ──────────────────────────────────────────────────────────────────────

const ANNOTATION_KINDS = new Set(['callout', 'margin-note', 'pullquote'])

/**
 * Normalize whatever the planner returned into a shape the writers can rely on.
 * Defensive because a malformed plan should fall back cleanly, not half-build a document.
 */
export function normalizePlan(raw, { title }) {
  const sections = (Array.isArray(raw?.sections) ? raw.sections : [])
    .map((s) => ({
      heading: String(s?.heading || '').trim().slice(0, 140),
      brief: String(s?.brief || '').trim().slice(0, 600),
      targetWords: Math.min(600, Math.max(180, Number(s?.targetWords) || 350)),
      annotation: ANNOTATION_KINDS.has(String(s?.annotation)) ? String(s.annotation) : null,
    }))
    .filter((s) => s.heading && s.brief)
    .slice(0, 6)

  if (sections.length < 2) throw new Error('Plan produced fewer than 2 usable sections')

  return {
    title: String(raw?.title || title || '').trim() || title,
    thesis: String(raw?.thesis || '').trim().slice(0, 600),
    opening: String(raw?.opening || '').trim(),
    sections,
  }
}

export async function planResearchReport({ title, query, rawText, sources, apiKey, userGrounding = null }) {
  const sourceBlock = sources.length
    ? formatSourcesForPrompt(sources, { withUrl: false, textChars: 400 })
    : '(no sources retrieved)'

  const groundingBlock = formatUserGroundingForPrompt(userGrounding)
  const groundingSection = groundingBlock
    ? `\nUSER MATERIAL (authoritative for the user's own terms and systems):\n${groundingBlock}\n`
    : ''

  const input = `You are the editor planning a long-form research report for A6. You do not write the body — you decide what the piece argues and how it is broken up. Other writers will each be given one section to write.

Return ONLY valid JSON (no markdown fences):
{
  "title": "noun-phrase headline",
  "thesis": "one sentence: the argument the whole report makes",
  "opening": "<p>…</p><p>…</p>",
  "sections": [
    { "heading": "…", "brief": "what this section argues and what evidence carries it, 1-2 sentences", "targetWords": 350, "annotation": "callout" | "margin-note" | "pullquote" | null }
  ]
}

PLANNING RULES:
- 4–6 sections, targetWords 180–600 each, summing to roughly 1400–2200 words.
- The thesis is a claim, not a topic. "Pragmatic competence tracks familiarity with linguistic patterns, and fails where situated social inference begins" is a thesis. "An overview of pragmatics in LLMs" is not.
- Each section must advance a distinct part of the argument. If two sections would say the same thing, merge them.
- Headings an analyst would choose for this specific material — not "Analysis", "Implications", "Background".
- The last section translates findings into practice: what a reader would actually do differently.
- Where the sources disagree, give the disagreement its own section or make it a named part of one. Do not plan around it.
- Assign annotations sparingly: across the whole report, at most one "callout", one "margin-note", one "pullquote". Most sections get null. Put each on the section where it earns its place.
- "opening" is 1–2 short paragraphs of real HTML that state the thesis and tell the reader what they are about to be walked through. Do NOT include the h1 — that is added separately. Do not use citation tokens in the opening.
- When USER MATERIAL is present: the thesis MUST follow the user's definition of their own terms/systems. If web sources redefine a user-named concept, plan to name the conflict explicitly — do not quietly adopt the public meaning.

${PROSE_DISCIPLINE}

Report title: ${JSON.stringify(title)}
Research question: ${JSON.stringify(query)}
${groundingSection}
Sources available (numbered):
${sourceBlock}

Research excerpt:
${String(rawText || '').slice(0, PLAN_EXCERPT_CHARS)}`

  const raw = await callResponsesJson({
    model: PLAN_MODEL,
    input,
    maxOutputTokens: 3_000,
    timeoutMs: PLAN_TIMEOUT_MS,
    apiKey,
    label: 'plan',
  })
  return normalizePlan(raw, { title })
}

// ── Section ───────────────────────────────────────────────────────────────────

const ANNOTATION_INSTRUCTION = {
  callout:
    'Include exactly one <p class="a6-callout"> in this section, holding the single finding a reader should stop on.',
  'margin-note':
    'Include exactly one <p class="a6-margin-note"> in this section, carrying your own reading of what this means for the reader\'s work — distinct from what the sources say.',
  pullquote:
    'Include exactly one <blockquote class="a6-pullquote"> in this section, surfacing a quotation or formulation worth lifting out.',
}

export async function writeReportSection({ section, plan, sources, rawText, apiKey, index, userGrounding = null }) {
  const sourceBlock = sources.length
    ? formatSourcesForPrompt(sources, { withUrl: false })
    : '(no sources retrieved — do not cite)'

  const outline = plan.sections
    .map((s, i) => `${i + 1}. ${s.heading}${i === index ? '  ← YOURS' : ''} — ${s.brief}`)
    .join('\n')

  const groundingBlock = formatUserGroundingForPrompt(userGrounding)
  const groundingSection = groundingBlock
    ? `\nUSER MATERIAL (authoritative for the user's own terms and systems):\n${groundingBlock}\n`
    : ''

  const input = `You are writing ONE section of a long-form research report for A6. Other writers are writing the other sections at the same time.

Return ONLY valid JSON (no markdown fences): {"html":"..."}

The report's thesis: ${JSON.stringify(plan.thesis)}

Full outline (so you know what your neighbours cover — do not write their sections):
${outline}

YOUR SECTION: ${JSON.stringify(section.heading)}
What it argues: ${section.brief}
Target length: about ${section.targetWords} words of body text.

STRUCTURE:
- Begin with exactly one <h2> containing your heading verbatim. Then the body.
- Add 1–3 <h3> subsections only if the material genuinely divides. Do not force them.
- Substantive paragraphs. Use a <ul> only where the content is genuinely a list.
- Do NOT write an h1, an introduction to the whole report, or a conclusion for the whole report. You are one section in the middle of a piece. Do not re-introduce the topic — the reader has already read the opening.
- Do not repeat what a neighbouring section covers. If your argument depends on theirs, refer to it in a clause and move on.
${section.annotation ? `- ${ANNOTATION_INSTRUCTION[section.annotation]}` : '- Do not add callout, margin-note, or pullquote blocks in this section.'}
- When USER MATERIAL defines a term or system used in this section, keep that definition. If web sources conflict, name the conflict rather than substituting the public meaning.

TAGS: only h2, h3, p, ul, ol, li, strong, em, blockquote, br. No <a> tags, no id or style attributes. The only permitted classes are a6-callout, a6-margin-note, a6-pullquote. Never Markdown — use real HTML tags.
In body text use a literal ampersand & (e.g. "R&D"); do not write entity spellings in prose.

CITATIONS:
- Cite with a token like [[3]] or [[2,5]] placed immediately after the clause it supports. Only use numbers from the list below.
- Every non-obvious factual claim, statistic, or attributed position needs one.
${SOURCE_ATTRIBUTION_RULES}
- Do not write author-date citations like "(Smith, 2019)" unless that exact attribution is in the excerpt AND you also attach the [[n]] token.
- Do not invent statistics, findings, or sources.

${PROSE_DISCIPLINE}

Numbered sources you may cite, each with the text it supplied:
${sourceBlock}
${groundingSection}
Research excerpt:
${String(rawText || '').slice(0, SECTION_EXCERPT_CHARS)}`

  const parsed = await callResponsesJson({
    model: WRITE_MODEL,
    input,
    maxOutputTokens: 6_000,
    timeoutMs: SECTION_TIMEOUT_MS,
    apiKey,
    label: `section "${section.heading.slice(0, 40)}"`,
  })
  const html = typeof parsed?.html === 'string' ? parsed.html.trim() : ''
  if (!html) throw new Error(`Section "${section.heading.slice(0, 40)}" returned no html`)
  return html
}

// ── Orchestration ─────────────────────────────────────────────────────────────

/** Run tasks with a concurrency cap, preserving input order in the results. */
export async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = cursor++
      if (i >= items.length) return
      try {
        results[i] = { status: 'fulfilled', value: await fn(items[i], i) }
      } catch (reason) {
        results[i] = { status: 'rejected', reason }
      }
    }
  })
  await Promise.all(workers)
  return results
}

const countWords = (html) => String(html || '').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length

/**
 * Plan → write sections in parallel → assemble.
 *
 * @returns {Promise<{html: string, sources: Array, citations: object, style: object, composition: object}>}
 */
export async function composeResearchReport({
  title,
  query,
  rawText,
  apiKey,
  structuredSources = [],
  timestamp,
  outputStyle = 'deep_dive',
  userGrounding = null,
}) {
  const startedAt = Date.now()
  const sources = buildSourceList({ structured: structuredSources, text: rawText, max: 28 })

  const plan = await planResearchReport({ title, query, rawText, sources, apiKey, userGrounding })
  const plannedAt = Date.now()

  const settled = await mapWithConcurrency(plan.sections, SECTION_CONCURRENCY, (section, index) =>
    writeReportSection({ section, plan, sources, rawText, apiKey, index, userGrounding })
  )

  const failures = []
  const parts = []
  settled.forEach((outcome, i) => {
    if (outcome.status === 'fulfilled') {
      parts.push(outcome.value)
    } else {
      failures.push({
        heading: plan.sections[i].heading,
        error: outcome.reason?.message || String(outcome.reason),
      })
    }
  })

  if (!parts.length) throw new Error('All sections failed to write')

  const body = [plan.opening, ...parts].filter(Boolean).join('\n')
  const words = countWords(body)

  // A report missing half its sections is not a deep dive. Throwing hands it to the
  // single-pass writer rather than placing a visibly truncated document.
  if (words < MIN_BODY_WORDS) {
    throw new Error(`Composed body too thin (${words} words, ${failures.length} section failures)`)
  }

  const assembled = assembleResearchReportHtml({
    html: `<h1>${plan.title}</h1>\n${body}`,
    sources,
    topic: query,
    outputStyle,
    timestamp,
  })

  return {
    ...assembled,
    composition: {
      mode: 'sectioned',
      thesis: plan.thesis,
      sectionsPlanned: plan.sections.length,
      sectionsWritten: parts.length,
      sectionFailures: failures,
      words,
      planMs: plannedAt - startedAt,
      writeMs: Date.now() - plannedAt,
    },
  }
}
