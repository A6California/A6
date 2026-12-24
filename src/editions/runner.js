import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { canvasFile } from '../lib/paths.js'
import { saveEdition } from '../vault/editions.js'
import { recordSearchResults } from '../vault/research-record.js'
import { buildLocalMemoryPrompt } from '../runtime/local-memory.js'
import { loadModelKeys } from '../runtime/keys.js'
import { resolveLocalLlmTarget } from '../runtime/openaiCompatible.js'
import { chatFetchForTarget } from '../runtime/byok/chatgpt-responses.js'
import { parseJsonReply } from '../../server/agent-v2/memory/extractionParse.js'
import { searchWeb } from '../../server/agent-v2/fetchers/index.js'
import { buildEditionStampOps, stripHtml } from './specimen.js'
import { applyLearnedSpecimen, diffDeliveredEdition } from './learn.js'

/**
 * Clone-first Edition runner: Learn → Gather → Fill → Stamp.
 *
 * 1. Learn: diff the last delivered edition on disk against what Em stamped.
 *    Auto-learn look and structure changes (with 1-step revert history); ignore
 *    body scratch notes; record full deletion as `dismissed`.
 * 2. Gather: pull local vault memory (dreams + explicit facts) and, when the
 *    intent calls for outside info, bounded web search (recorded to research/).
 * 3. Fill: one focused synthesis call writes fresh content into the specimen's
 *    dynamic slots, guided by each slot's exact dimensions and original example.
 * 4. Stamp: clone every specimen shape verbatim (or update dynamic slots in
 *    place on same-day re-runs) and record `lastDelivered` for the next diff.
 */

const WEB_INTENT_RE = /\b(arxiv|paper|papers|news|article|articles|monocle|dezeen|blog|research|web|latest|headlines|signals?|links?|trends?|weather|competitor|release|releases|digest|site:|https?:\/\/|[a-z0-9-]+\.(com|org|io|net|ai|co)\b)/i
const FILL_MAX_TOKENS = 2_400
const FILL_TIMEOUT_MS = 90_000

/** Read a board's saved shapes map directly from the vault (read-only). */
export async function readVaultBoardShapes(vaultRoot, surfaceId) {
  const file = boardFilePath(vaultRoot, surfaceId)
  if (!file || !existsSync(file)) return {}
  try {
    const doc = JSON.parse(await readFile(file, 'utf8'))
    return doc?.shapes && typeof doc.shapes === 'object' ? doc.shapes : {}
  } catch {
    return {}
  }
}

function boardFilePath(vaultRoot, surfaceId) {
  const id = String(surfaceId || '').trim()
  if (!id) return null
  if (id === 'home') return canvasFile(vaultRoot, 'home', 'home')
  if (id.startsWith('daily-')) return canvasFile(vaultRoot, 'daily', id.slice('daily-'.length))
  if (id.startsWith('project-')) return canvasFile(vaultRoot, 'project', id.slice('project-'.length))
  return null
}

/** Format today's date to match the example text's style when possible. */
export function formatDateForSlot(exampleText, now = new Date(), timeZone = 'UTC') {
  const sample = String(exampleText || '').trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(sample)) {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  }
  const hasWeekday = /\b(mon|tue|wed|thu|fri|sat|sun)/i.test(sample)
  const hasYear = /\b20\d{2}\b/.test(sample)
  const longMonth = /\b(january|february|march|april|june|july|august|september|october|november|december)\b/i.test(sample)
  const options = {
    timeZone,
    ...(hasWeekday ? { weekday: 'long' } : {}),
    month: longMonth ? 'long' : 'short',
    day: 'numeric',
    ...(hasYear ? { year: 'numeric' } : {}),
  }
  return new Intl.DateTimeFormat('en-US', options).format(now)
}

/** Step 1: diff last delivered edition on disk and auto-learn look/structure edits. */
export async function learnFromLastDelivered(edition, vaultRoot, now = new Date()) {
  if (!edition?.lastDelivered || edition.lastDelivered.learnedApplied) {
    return { edition, outcome: 'none', learnedNote: null }
  }
  const boardShapes = await readVaultBoardShapes(vaultRoot, edition.lastDelivered.surfaceId)
  const diff = diffDeliveredEdition(edition, boardShapes)
  const markedLast = { ...edition.lastDelivered, learnedApplied: true }
  const metrics = { ...edition.metrics }

  if (diff.outcome === 'dismissed') {
    metrics.dismissed += 1
    const updated = { ...edition, lastDelivered: markedLast, metrics }
    const saved = await saveEdition(vaultRoot, updated)
    return { edition: saved.edition, outcome: 'dismissed', learnedNote: null }
  }

  if (diff.outcome === 'kept') {
    metrics.kept += 1
    const updated = { ...edition, lastDelivered: markedLast, metrics }
    const saved = await saveEdition(vaultRoot, updated)
    return { edition: saved.edition, outcome: 'kept', learnedNote: null }
  }

  if (diff.outcome === 'edited' && diff.nextSpecimen) {
    metrics.edited += 1
    const promoted = applyLearnedSpecimen(
      { ...edition, lastDelivered: markedLast, metrics },
      diff.nextSpecimen,
      diff.summaryLine,
      now,
    )
    const saved = await saveEdition(vaultRoot, promoted)
    return { edition: saved.edition, outcome: 'edited', learnedNote: diff.summaryLine }
  }

  return { edition, outcome: 'none', learnedNote: null }
}

/** Decide whether the intent calls for fresh web search. */
export function intentNeedsWebSearch(intent) {
  return WEB_INTENT_RE.test(String(intent || ''))
}

export function buildSearchQuery(edition, todayLabel) {
  const intent = String(edition.intent || '').trim()
  const base = intent || String(edition.name || '').trim()
  const suffix = todayLabel ? ` ${todayLabel}` : ''
  const maxBase = Math.max(40, 320 - suffix.length)
  return `${base.slice(0, maxBase).trim()}${suffix}`.trim()
}

async function gatherWebResults({ edition, vaultRoot, surfaceId, apiKey, todayLabel, now, timeZone, searchImpl }) {
  if (!intentNeedsWebSearch(edition.intent) || (!searchImpl && !apiKey)) return null
  const query = buildSearchQuery(edition, todayLabel)
  const runSearch = searchImpl || searchWeb
  const webResults = await runSearch(query, {
    apiKey,
    maxResults: 5,
    includeImages: false,
    extractPoints: false,
    intent: { now, timeZone },
  }).catch(() => null)
  if (webResults?.results?.length) {
    await recordSearchResults(vaultRoot, surfaceId, {
      query,
      provider: webResults.provider || 'web',
      engine: webResults.engine || 'search',
      results: webResults.results,
    }, { now: now.getTime() }).catch(() => {})
  }
  return webResults
}

function extractSourceUrls(webResults) {
  const fromField = Array.isArray(webResults?.sourceUrls) ? webResults.sourceUrls : []
  const fromItems = Array.isArray(webResults?.results) ? webResults.results.map((r) => r.url) : []
  const list = fromField.length ? fromField : fromItems
  return list.filter(Boolean).slice(0, 6)
}

async function gatherContext({ edition, vaultRoot, surfaceId, surfaceStore, apiKey, now, timeZone, searchImpl }) {
  const memoryPrompt = await buildLocalMemoryPrompt({
    vaultRoot,
    surfaceStore,
    userId: 'local',
    now,
    timeZone,
  }).catch(() => ({ text: '' }))

  const todayLabel = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(now)

  const webResults = await gatherWebResults({ edition, vaultRoot, surfaceId, apiKey, todayLabel, now, timeZone, searchImpl })
  return {
    todayLabel,
    memoryText: memoryPrompt?.text || '',
    webResults,
    sourceUrls: extractSourceUrls(webResults),
  }
}

function slotExampleContent(slot) {
  const props = slot.props || {}
  const example = slot.example || {}
  return slot.type === 'document'
    ? (props.content || example.text || '')
    : (example.text || props.content || '')
}

function slotPromptSpec(slot) {
  const props = slot.props || {}
  const example = slot.example || {}
  return {
    slotId: slot.slotId,
    type: slot.type,
    size: `${slot.w}x${slot.h}`,
    title: props.title || null,
    headings: example.headings || [],
    targetWords: Math.max(15, example.wordCount || 60),
    exampleContent: slotExampleContent(slot),
  }
}

function formatWebSources(webResults) {
  const results = Array.isArray(webResults?.results) ? webResults.results : []
  const excerpt = stripHtml(webResults?.rawExcerpt || '').slice(0, 4_000)
  if (!results.length && !excerpt) return '(no web search run)'
  const list = results
    .slice(0, 6)
    .map((item, i) => {
      const body = stripHtml(item.snippet || item.content || '').slice(0, 400)
      return `${i + 1}. ${item.title || 'Source'} (${item.url || ''})${body ? `: ${body}` : ''}`
    })
    .join('\n')
  if (!excerpt) return list
  return list ? `${list}\n\nSearch notes:\n${excerpt}` : excerpt
}

function buildFillPrompt({ edition, rewriteSlots, context }) {
  const slotSpecs = rewriteSlots.map(slotPromptSpec)
  const webText = formatWebSources(context.webResults)

  return [
    {
      role: 'system',
      content: [
        'You write fresh content for an A6 Edition by filling the dynamic slots of a cloned canvas example.',
        'Follow the intent first for depth, tone, and format (for example, write full prose paragraphs if asked for less bullet style).',
        'Match the example’s visual proportions and heading outline so content fits the box cleanly.',
        'Synthesize — never repeat the same article, finding, or URL under two headings, and never dump raw search snippets verbatim.',
        'For document slots, return clean HTML using semantic tags (<h2>, <p>, <ul><li>, <a href="...">label</a>) with concise linked sources.',
        'For note or text slots, return plain concise text sized to the slot.',
        'Only cite facts and URLs present in the provided memory or web sources. Never invent URLs or papers.',
        'Do not add a "Recipe by A6" or "Prepared by A6" footer unless the example itself includes one.',
        'Reply with JSON only, no markdown fence: {"slots": {"<slotId>": {"title": "...", "content": "..."}}, "summary": "one short line"}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: JSON.stringify({
        today: context.todayLabel,
        editionName: edition.name,
        intent: edition.intent,
        memory: context.memoryText.slice(0, 1800) || '(none)',
        webSources: webText,
        slotsToFill: slotSpecs,
      }, null, 2),
    },
  ]
}

function buildEditionRequestHeaders(target) {
  const headers = { 'content-type': 'application/json' }
  if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`
  if (target.kind === 'openrouter') {
    headers['HTTP-Referer'] = 'https://a6.inc'
    headers['X-Title'] = 'A6 Editions'
  }
  return headers
}

function buildEditionRequestBody(target, messages, withJsonFormat) {
  return JSON.stringify({
    model: target.model,
    messages,
    max_tokens: FILL_MAX_TOKENS,
    temperature: 0.4,
    stream: false,
    ...(withJsonFormat ? { response_format: { type: 'json_object' } } : {}),
  })
}

async function editionHttpError(response) {
  const errBody = await response?.json?.().catch(() => null)
  const detail = errBody?.error?.message || errBody?.message || ''
  if (detail) return detail
  return response?.status ? `HTTP ${response.status}` : ''
}

async function callEditionModel({ messages, keys, env, fetchImpl, customLlm }) {
  if (typeof customLlm === 'function') {
    return customLlm({ messages })
  }
  const target = resolveLocalLlmTarget(keys, env)
  if (target.kind === 'none') {
    throw new Error('Add a model key in Settings → Em before running this Edition.')
  }
  const send = chatFetchForTarget(target, fetchImpl || globalThis.fetch)
  const headers = buildEditionRequestHeaders(target)
  const post = (withJsonFormat) => send(target.url, {
    method: 'POST',
    headers,
    body: buildEditionRequestBody(target, messages, withJsonFormat),
    signal: AbortSignal.timeout(FILL_TIMEOUT_MS),
  })
  let response = await post(true)
  if (target.kind !== 'chatgpt' && response?.status === 400) {
    response = await post(false)
  }
  if (!response?.ok) {
    const detail = await editionHttpError(response)
    throw new Error(detail ? `Edition model call failed: ${detail}` : 'Could not reach the configured model for this Edition.')
  }
  const body = await response.json().catch(() => null)
  const content = body?.choices?.[0]?.message?.content
  return typeof content === 'string' ? content : ''
}

function extractSlotValues(parsed, rewriteSlots) {
  const out = {}
  const rawSlots = parsed?.slots && typeof parsed.slots === 'object' ? parsed.slots : {}
  for (const slot of rewriteSlots) {
    const value = rawSlots[slot.slotId]
    if (!value) continue
    if (typeof value === 'string') {
      out[slot.slotId] = value
    } else if (typeof value === 'object') {
      out[slot.slotId] = {
        ...(value.title !== undefined ? { title: String(value.title) } : {}),
        ...(value.content !== undefined ? { content: String(value.content) } : {}),
      }
    }
  }
  return out
}

function fillDateSlots(shapes, now, timeZone) {
  const values = {}
  for (const slot of shapes) {
    if (slot.role === 'date') {
      values[slot.slotId] = formatDateForSlot(slot.example?.text || slot.props?.content, now, timeZone)
    }
  }
  return values
}

function parseFilledSlots(rawReply, edition, rewriteSlots) {
  const parsed = parseJsonReply(rawReply)
  if (!parsed?.ok || !parsed.value || typeof parsed.value !== 'object') {
    throw new Error(`Edition model reply was not valid JSON (${parsed?.why || 'invalid'}).`)
  }
  const payload = parsed.value
  const summary = typeof payload.summary === 'string' && payload.summary.trim()
    ? payload.summary.trim().slice(0, 180)
    : `${edition.name} ready`
  const values = extractSlotValues(payload, rewriteSlots)
  if (!Object.keys(values).length) {
    throw new Error('Edition model reply did not fill any content slots.')
  }
  return { values, summary }
}

async function fillRewriteSlots({ edition, rewriteSlots, vaultRoot, surfaceId, surfaceStore, ctx, now, timeZone, fetchImpl, searchImpl, customLlm }) {
  if (!rewriteSlots.length) return { values: {}, summary: `${edition.name} ready`, sourceUrls: [] }
  const keys = await loadModelKeys(vaultRoot, ctx).catch(() => ({}))
  const context = await gatherContext({
    edition,
    vaultRoot,
    surfaceId,
    surfaceStore,
    apiKey: keys.helper || keys.openrouter || null,
    now,
    timeZone,
    searchImpl: searchImpl || ctx.editionSearch || ctx.search,
  })
  const messages = buildFillPrompt({ edition, rewriteSlots, context })
  const rawReply = await callEditionModel({
    messages,
    keys,
    env: ctx.env || process.env,
    fetchImpl: fetchImpl || ctx.editionFetch,
    customLlm: customLlm || ctx.editionLlm,
  })
  const { values, summary } = parseFilledSlots(rawReply, edition, rewriteSlots)
  return { values, summary, sourceUrls: context.sourceUrls }
}

/** Execute one Edition end-to-end: Learn → Gather → Fill → Stamp. */
export async function runEdition({
  edition: initialEdition,
  vaultRoot,
  surfaceId,
  surfaceStore = null,
  runDate = '',
  jobId = null,
  preview = false,
  ctx = {},
  now = new Date(),
  timeZone = 'UTC',
  fetchImpl = null,
  searchImpl = null,
  customLlm = null,
}) {
  const learned = await learnFromLastDelivered(initialEdition, vaultRoot, now)
  const edition = learned.edition
  const shapes = edition.specimen?.shapes || []
  const dateValues = fillDateSlots(shapes, now, timeZone)
  const rewriteSlots = shapes.filter((slot) => slot.role === 'rewrite')
  const filled = await fillRewriteSlots({
    edition,
    rewriteSlots,
    vaultRoot,
    surfaceId,
    surfaceStore,
    ctx,
    now,
    timeZone,
    fetchImpl,
    searchImpl,
    customLlm,
  })

  const existingShapes = await readVaultBoardShapes(vaultRoot, surfaceId)
  const stamped = buildEditionStampOps(edition, {
    slotValues: { ...dateValues, ...filled.values },
    existingShapes,
    runDate,
    updateInPlace: Boolean(preview),
  })

  const nextEdition = {
    ...edition,
    metrics: { ...edition.metrics, runs: edition.metrics.runs + 1 },
    lastDelivered: {
      surfaceId,
      runDate,
      deliveredAt: now.toISOString(),
      jobId,
      version: edition.version,
      learnedApplied: false,
      shapes: stamped.deliveredShapes,
    },
  }
  await saveEdition(vaultRoot, nextEdition)

  return {
    ops: stamped.ops,
    summary: filled.summary,
    learnedNote: learned.learnedNote,
    sourceUrls: filled.sourceUrls,
    editionVersion: nextEdition.version,
    updatedInPlace: stamped.updatedInPlace,
  }
}
