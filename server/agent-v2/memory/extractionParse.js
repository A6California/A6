/**
 * Tolerant parser for memory model replies (the per-turn extraction shape, and
 * any other JSON shape through `parseJsonReply`).
 *
 * JSON mode is requested, but models still wrap the object in a ```json fence,
 * add a sentence before or after it, use curly quotes as delimiters, or stop
 * mid-object when they hit the token cap. This takes the first balanced JSON
 * object, validates the shape, and on failure returns a short, safe reason
 * (never model text):
 *
 *   'truncated'  the reply stopped before the object closed (or finish_reason 'length')
 *   'no-json'    no JSON object in the reply
 *   'bad-shape'  JSON parsed, but it is not the extraction shape
 */

export const PARSE_WHY = Object.freeze(['truncated', 'no-json', 'bad-shape'])

const FENCE_RE = /```(?:json|JSON)?\s*([\s\S]*?)(?:```|$)/

/** First balanced `{…}` in text. `{ text }` when closed, `{ open: true }` when it never closes. */
export function firstJsonObject(text) {
  const s = String(text || '')
  const start = s.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < s.length; i += 1) {
    const ch = s[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return { text: s.slice(start, i + 1) }
    }
  }
  return { open: true }
}

function tryParse(text) {
  try { return { value: JSON.parse(text) } } catch { return null }
}

/** Curly double quotes used as JSON delimiters. Fallback only: it may touch quotes inside values. */
function straightenQuotes(text) {
  return text.replace(/[“”„‟″]/g, '"')
}

function candidates(raw) {
  const out = [raw]
  const fenced = raw.match(FENCE_RE)
  if (fenced && fenced[1].trim()) out.push(fenced[1].trim())
  return out
}

/**
 * Validate and normalize. Unknown or wrongly typed fields are dropped, not fatal;
 * an object with none of the extraction fields is 'bad-shape'.
 */
export function normalizeExtraction(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const hasAny = ['episodeSummary', 'newFacts', 'shouldRemember', 'signalLevel', 'surfaceTags']
    .some((key) => key in value)
  if (!hasAny) return null
  const summary = typeof value.episodeSummary === 'string' ? value.episodeSummary.trim() : ''
  const facts = Array.isArray(value.newFacts)
    ? value.newFacts
      .map((f) => (typeof f === 'string' ? { content: f } : f))
      .filter((f) => f && typeof f.content === 'string' && f.content.trim())
      .map((f) => ({ content: f.content.trim(), type: typeof f.type === 'string' ? f.type : undefined }))
    : []
  const tags = Array.isArray(value.surfaceTags)
    ? value.surfaceTags.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim())
    : []
  const shouldRemember = typeof value.shouldRemember === 'boolean'
    ? value.shouldRemember
    : value.shouldRemember === 'true' ? true : value.shouldRemember === 'false' ? false : undefined
  return {
    episodeSummary: summary || undefined,
    signalLevel: ['high', 'medium', 'low'].includes(value.signalLevel) ? value.signalLevel : undefined,
    newFacts: facts,
    surfaceTags: tags,
    shouldRemember,
  }
}

/**
 * Shape-agnostic core: the first balanced JSON object in a model reply, run
 * through `normalize` (return null for the wrong shape). Used by the per-turn
 * extraction below and by the daily/weekly dream notes.
 *
 * @param {string} raw model content
 * @param {{ finishReason?: string, normalize?: (value: any) => object | null }} [opts]
 * @returns {{ ok: true, value: object } | { ok: false, why: 'truncated'|'no-json'|'bad-shape' }}
 */
export function parseJsonReply(raw, { finishReason, normalize = (v) => v } = {}) {
  const text = String(raw || '').trim()
  let sawOpen = false
  let sawObject = false
  for (const candidate of candidates(text)) {
    for (const variant of [candidate, straightenQuotes(candidate)]) {
      const found = firstJsonObject(variant)
      if (!found) continue
      if (found.open) { sawOpen = true; continue }
      const parsed = tryParse(found.text)
      if (!parsed) continue
      sawObject = true
      const value = normalize(parsed.value)
      if (value) return { ok: true, value }
    }
  }
  if (finishReason === 'length' || sawOpen) return { ok: false, why: 'truncated' }
  if (sawObject) return { ok: false, why: 'bad-shape' }
  return { ok: false, why: text.includes('{') ? 'bad-shape' : 'no-json' }
}

/**
 * @param {string} raw model content
 * @param {{ finishReason?: string }} [opts]
 * @returns {{ ok: true, extraction: object } | { ok: false, why: 'truncated'|'no-json'|'bad-shape' }}
 */
export function parseExtraction(raw, { finishReason } = {}) {
  const out = parseJsonReply(raw, { finishReason, normalize: normalizeExtraction })
  return out.ok ? { ok: true, extraction: out.value } : out
}
