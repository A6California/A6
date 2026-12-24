/**
 * Shadow experiment: can a fast decision model replace Em's keyword preflight?
 *
 * Before the main Em call, the loop already decides three things with
 * regexes and phrase lists:
 *   - canvas intent (initiative hint)
 *   - which skill to preload
 *   - reasoning effort (fast, deliberate, deep research)
 *
 * This module scores that stack against TypeSafe Jev 1.13 (a System One
 * decision model) and cheap open-weight chat models. The Em loop does not
 * import it. Explicit hard gates stay in initiative.js either way.
 */

import { classifyCanvasIntent, resolveInitiative } from '../initiative.js'
import { selectSkillToLoad } from '../skills/skillMatch.js'
import { resolveConsequentialAction } from '../consequentialActionPolicy.js'
import { resolveEmReasoningMode } from '../reasoningEffortPolicy.js'
import { GOLD_CASES } from './goldCases.js'
import { COTHINKING_MOVEMENT, COTHINKING_POSTURE } from './cothinkingCriteria.js'

export { GOLD_CASES }

export const JEV_MODEL = 'typesafe/jev-1.13'
export const JEV_URL = 'https://openrouter.ai/api/alpha/decisions'
export const CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions'

/**
 * Cheap open-weight chat models used as the non-Jev comparison.
 * Gemma 3 4B was rate-limited on the shared OpenRouter provider during the
 * first live pass, so the recorded small model is Gemma 4 26B A4B.
 */
export const DEFAULT_OSS_MODELS = Object.freeze([
  'openai/gpt-oss-20b',
  'google/gemma-4-26b-a4b-it',
])

export const CONFIDENCE_FLOOR = 0.6

export const ROUTING_SKILLS = Object.freeze([
  { id: 'compose-layout', name: 'Compose Layout' },
  { id: 'staging-tray', name: 'Staging Tray' },
  { id: 'meeting-notes', name: 'Meeting Notes' },
  { id: 'editions', name: 'Editions' },
  { id: 'board-synthesis', name: 'Board Synthesis' },
])

export const INTENT_CRITERIA = Object.freeze({
  informational: 'The user is thinking, asking, praising, or inspecting. They are not asking for a canvas change on this turn.',
  mutation: 'The user wants Em to add, edit, move, organize, or otherwise change the canvas now.',
  repair: 'The user says a previous canvas change is missing, failed, or needs a fix.',
  confirmation: 'A short yes, okay, or small tweak that approves a canvas change already proposed.',
  meta_tool_choice: 'The user is asking which tool or process was used, not asking for a canvas change.',
})

export const SKILL_CRITERIA = Object.freeze({
  none: 'No skill. Ordinary chat, a generic edit, or the user said not to change the canvas.',
  'compose-layout': 'The user wants a magazine-style, multi-column, or composed page layout.',
  'staging-tray': 'The user says things are all over the place, or should go somewhere for now in a tray.',
  'meeting-notes': 'The user wants meeting notes, a meeting recap, or a transcript turned into notes. Not when they also forbid canvas changes.',
  editions: 'The user wants a daily or morning briefing, or another recurring edition, set up.',
  'board-synthesis': 'The user wants the board synthesized.',
})

export const EFFORT_CRITERIA = Object.freeze({
  fast: 'A brief personal check-in, ordinary chat, or a straightforward canvas edit. Keep it simple; no extra thinking needed.',
  deliberate: 'A nuanced decision, synthesis, co-design, connection across work, or consequential edit where weighing context and trade-offs would help. Not source verification.',
  deep_research: 'Compare or verify papers, PDFs, or external sources, or ground claims in evidence across sources.',
})

/**
 * Live-only question: what the turn invites Em to do with the board. Used to
 * stop a promise-sounding phrase in Em's own reply ("I'll make a note of your
 * role") from forcing board tools on a personal or conversational turn.
 */
export const BOARD_CRITERIA = Object.freeze({
  none: 'Personal sharing, small talk, feelings, or a question answered from the conversation itself. The board is not the subject; do not inspect or change it.',
  look: 'The user asks about what is on the board or selection, or wants feedback on it. Reading the board helps; nothing should be added or changed.',
  change: 'The user asks to add, write, edit, move, arrange, connect, or remove something on the board, or confirms a proposed board change.',
})

const POSTURES = new Set(Object.keys(COTHINKING_POSTURE))
const MOVEMENTS = new Set(Object.keys(COTHINKING_MOVEMENT))
const INTENTS = new Set(Object.keys(INTENT_CRITERIA))
const BOARDS = new Set(Object.keys(BOARD_CRITERIA))
const SKILLS = new Set(Object.keys(SKILL_CRITERIA))
const EFFORTS = new Set(Object.keys(EFFORT_CRITERIA))
const FIELDS = ['intent', 'skill', 'effort']

export function classifyDeterministic(goldCase) {
  const text = goldCase?.text || ''
  const selectionCount = Number(goldCase?.selectionCount) || 0
  const selectionTypes = Array.isArray(goldCase?.selectionTypes) ? goldCase.selectionTypes : []
  const initiative = resolveInitiative({ userText: text, selectionCount })
  const skill = selectSkillToLoad({
    userText: text,
    hardNoMutationTools: initiative.hardNoMutationTools,
    skills: ROUTING_SKILLS,
  })
  const consequence = initiative.hardNoMutationTools
    ? { operatingMode: 'fast', reasons: [] }
    : resolveConsequentialAction({ userText: text, selectionTypes })
  const effort = resolveEmReasoningMode({
    operatingMode: consequence.operatingMode,
    consequenceReasons: consequence.reasons,
    userText: text,
  })
  return {
    intent: classifyCanvasIntent(text, { selectionCount }),
    skill: skill?.skillId || 'none',
    effort,
    mode: initiative.mode,
    hardGate: initiative.hardNoMutationTools,
  }
}

export function productLabels(goldCase) {
  return {
    intent: goldCase.product?.intent || goldCase.expect.intent,
    skill: goldCase.product?.skill || goldCase.expect.skill,
    effort: goldCase.product?.effort || goldCase.expect.effort,
  }
}

export function preflightState(goldCase) {
  const types = Array.isArray(goldCase.selectionTypes) ? goldCase.selectionTypes : []
  return {
    user_text: goldCase.text,
    selection_count: Number(goldCase.selectionCount) || 0,
    selection_types: types.length ? types.join(', ') : 'none',
  }
}

export function buildJevBody(goldCase, model = JEV_MODEL) {
  return {
    model,
    state: preflightState(goldCase),
    questions: {
      intent: {
        type: 'choice',
        instructions: 'What should Em treat this turn as?',
        criteria: INTENT_CRITERIA,
      },
      skill: {
        type: 'choice',
        instructions: 'Which skill, if any, should be loaded before Em answers? If the user forbids canvas changes, choose none.',
        criteria: SKILL_CRITERIA,
      },
      effort: {
        type: 'choice',
        instructions: 'How much model effort should this turn use?',
        criteria: EFFORT_CRITERIA,
      },
      board: {
        type: 'choice',
        instructions: 'What does this turn invite Em to do with the canvas board?',
        criteria: BOARD_CRITERIA,
      },
      // Logged only: the pilot's co-thinking read, shown in the Jev watcher.
      // Nothing in the loop acts on these two answers yet.
      posture: {
        type: 'choice',
        instructions: 'What is the state of the work in this turn? With only one message to go on, choose unclear rather than guess a stage.',
        criteria: COTHINKING_POSTURE,
      },
      movement: {
        type: 'choice',
        instructions: 'How much forward movement does this turn invite now? An explicit request to add or revise is active; a no-edit request may still invite active conversation.',
        criteria: COTHINKING_MOVEMENT,
      },
    },
  }
}

export function decisionPrompt() {
  const lines = [
    'You are a preflight classifier for A6. Return one JSON object and nothing else.',
    'Keys: intent, skill, effort. Use only the allowed values.',
    '',
    'intent:',
    ...Object.entries(INTENT_CRITERIA).map(([key, line]) => `- ${key}: ${line}`),
    '',
    'skill:',
    ...Object.entries(SKILL_CRITERIA).map(([key, line]) => `- ${key}: ${line}`),
    '',
    'effort:',
    ...Object.entries(EFFORT_CRITERIA).map(([key, line]) => `- ${key}: ${line}`),
    '',
    'Example: {"intent":"informational","skill":"none","effort":"fast"}',
  ]
  return lines.join('\n')
}

export function buildOssBody(goldCase, model) {
  return {
    model,
    temperature: 0,
    max_tokens: 400,
    messages: [
      { role: 'system', content: decisionPrompt() },
      { role: 'user', content: JSON.stringify(preflightState(goldCase)) },
    ],
  }
}

function confidenceOf(answer) {
  if (!answer || typeof answer !== 'object') return null
  if (typeof answer.confidence === 'number') return answer.confidence
  const probs = answer.probabilities
  if (!probs || typeof probs !== 'object') return null
  const values = Object.values(probs).filter((value) => typeof value === 'number')
  if (!values.length) return null
  return Math.max(...values)
}

/** Label → probability for one question: known labels only, 2 decimals, null when absent. */
function probabilitiesOf(answer, labels) {
  const probs = answer?.probabilities
  if (!probs || typeof probs !== 'object') return null
  const out = {}
  for (const [label, value] of Object.entries(probs)) {
    if (!labels.has(label) || typeof value !== 'number' || !Number.isFinite(value)) continue
    out[label] = Math.round(Math.min(1, Math.max(0, value)) * 100) / 100
  }
  return Object.keys(out).length ? out : null
}

function normalizeSkill(value) {
  const raw = String(value || '').trim().toLowerCase()
  if (!raw || raw === 'null' || raw === 'no' || raw === 'n/a') return 'none'
  if (SKILLS.has(raw)) return raw
  const hyphenated = raw.replace(/\s+/g, '-')
  if (SKILLS.has(hyphenated)) return hyphenated
  return raw
}

export function parseJevResponse(payload) {
  const answers = payload?.answers
  if (!answers || typeof answers !== 'object') {
    return { error: 'Jev response had no answers' }
  }
  const intent = String(answers.intent?.choice || '').trim()
  const skill = normalizeSkill(answers.skill?.choice)
  const effort = String(answers.effort?.choice || '').trim()
  const board = String(answers.board?.choice || '').trim()
  const posture = String(answers.posture?.choice || '').trim()
  const movement = String(answers.movement?.choice || '').trim()
  return {
    intent: INTENTS.has(intent) ? intent : intent || null,
    skill,
    effort: EFFORTS.has(effort) ? effort : effort || null,
    board: BOARDS.has(board) ? board : null,
    posture: POSTURES.has(posture) ? posture : null,
    movement: MOVEMENTS.has(movement) ? movement : null,
    confidence: {
      intent: confidenceOf(answers.intent),
      skill: confidenceOf(answers.skill),
      effort: confidenceOf(answers.effort),
      board: confidenceOf(answers.board),
      posture: confidenceOf(answers.posture),
      movement: confidenceOf(answers.movement),
    },
    probabilities: {
      intent: probabilitiesOf(answers.intent, INTENTS),
      effort: probabilitiesOf(answers.effort, EFFORTS),
      board: probabilitiesOf(answers.board, BOARDS),
      posture: probabilitiesOf(answers.posture, POSTURES),
      movement: probabilitiesOf(answers.movement, MOVEMENTS),
    },
    cost: typeof payload?.usage?.cost === 'number' ? payload.usage.cost : null,
  }
}

export function extractJsonObject(text) {
  const raw = String(text || '').trim()
  if (!raw) return null
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const source = fenced ? fenced[1] : raw
  const start = source.indexOf('{')
  const end = source.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(source.slice(start, end + 1))
  } catch {
    return null
  }
}

export function messageText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => part?.text || part?.content || '').join('\n')
  }
  return ''
}

export function parseOssMessage(message) {
  const fromContent = parseOssContent(messageText(message))
  if (!fromContent.error) return fromContent
  const reasoning = typeof message?.reasoning === 'string' ? message.reasoning : ''
  const fromReasoning = parseOssContent(reasoning)
  if (!fromReasoning.error) return fromReasoning
  return fromContent
}

export function parseOssContent(text) {
  const parsed = extractJsonObject(text)
  if (!parsed) return { error: 'Chat model did not return JSON' }
  const intent = String(parsed.intent || '').trim().toLowerCase()
  const effort = String(parsed.effort || '').trim().toLowerCase()
  return {
    intent: INTENTS.has(intent) ? intent : intent || null,
    skill: normalizeSkill(parsed.skill),
    effort: EFFORTS.has(effort) ? effort : effort || null,
    confidence: null,
    cost: null,
  }
}

export function scorePrediction(prediction, labels, { floor = CONFIDENCE_FLOOR } = {}) {
  if (!prediction || prediction.error) {
    return {
      error: prediction?.error || 'missing prediction',
      abstain: false,
      allHit: false,
      hits: { intent: false, skill: false, effort: false },
    }
  }
  const hits = {}
  for (const field of FIELDS) hits[field] = prediction[field] === labels[field]
  const numbers = FIELDS
    .map((field) => prediction.confidence?.[field])
    .filter((value) => typeof value === 'number')
  const minConfidence = numbers.length ? Math.min(...numbers) : null
  const abstain = minConfidence != null && minConfidence < floor
  return {
    error: null,
    abstain,
    minConfidence,
    hits,
    allHit: FIELDS.every((field) => hits[field]),
  }
}

function median(values) {
  const nums = values.filter((value) => typeof value === 'number').sort((a, b) => a - b)
  if (!nums.length) return null
  const mid = Math.floor(nums.length / 2)
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2
}

export function summarizeRows(rows) {
  const decided = rows.filter((row) => !row.score.error && !row.score.abstain)
  const hits = decided.filter((row) => row.score.allHit).length
  const productHits = decided.filter((row) => row.productScore.allHit).length
  const confidentMisses = decided.filter((row) => !row.score.allHit).length
  const abstains = rows.filter((row) => row.score.abstain).length
  const errors = rows.filter((row) => row.score.error).length
  const soft = rows.filter((row) => !row.hardGate)
  const softDecided = soft.filter((row) => !row.score.error && !row.score.abstain)
  const softHits = softDecided.filter((row) => row.score.allHit).length
  const hard = rows.filter((row) => row.hardGate)
  const hardSkillMisses = hard.filter((row) => !row.score.error && !row.score.abstain && !row.score.hits.skill).length
  const fieldHits = {}
  for (const field of FIELDS) {
    fieldHits[field] = decided.filter((row) => row.score.hits[field]).length
  }
  return {
    cases: rows.length,
    decided: decided.length,
    hits,
    productHits,
    confidentMisses,
    abstains,
    errors,
    fieldHits,
    softCases: soft.length,
    softDecided: softDecided.length,
    softHits,
    hardCases: hard.length,
    hardSkillMisses,
    codeAccuracy: decided.length ? hits / decided.length : 0,
    productAccuracy: decided.length ? productHits / decided.length : 0,
    softAccuracy: softDecided.length ? softHits / softDecided.length : 0,
    medianMs: median(rows.map((row) => row.ms)),
    costUsd: rows.reduce((sum, row) => sum + (row.cost || 0), 0),
  }
}

/**
 * replace-candidate: the model matches the current soft decisions often
 * enough, rarely abstains, and still respects explicit hard gates.
 * shadow-with-fallback: useful as a hint beside the regexes, not instead of them.
 * not-yet: confident misses are too common to steer Em.
 */
export function verdictFor(summary) {
  if (!summary || summary.errors === summary.cases) return 'unavailable'
  const softMissRate = summary.softDecided
    ? (summary.softDecided - summary.softHits) / summary.softDecided
    : 1
  const abstainRate = summary.cases ? summary.abstains / summary.cases : 1
  if (
    summary.softAccuracy >= 0.9
    && softMissRate <= 0.08
    && abstainRate <= 0.2
    && summary.hardSkillMisses === 0
    && summary.errors === 0
  ) {
    return 'replace-candidate'
  }
  if (summary.softAccuracy >= 0.8 && softMissRate <= 0.2 && summary.errors <= Math.ceil(summary.cases * 0.1)) {
    return 'shadow-with-fallback'
  }
  return 'not-yet'
}

function labelsFor(goldCase) {
  return {
    code: goldCase.expect,
    product: productLabels(goldCase),
  }
}

export function scoreCase(goldCase, prediction, { floor = CONFIDENCE_FLOOR, ms = null, cost = null } = {}) {
  const labels = labelsFor(goldCase)
  return {
    id: goldCase.id,
    hardGate: Boolean(goldCase.hardGate),
    prediction: prediction.error
      ? { error: prediction.error }
      : {
          intent: prediction.intent,
          skill: prediction.skill,
          effort: prediction.effort,
          confidence: prediction.confidence || null,
        },
    score: scorePrediction(prediction, labels.code, { floor }),
    productScore: scorePrediction(prediction, labels.product, { floor }),
    ms,
    cost: typeof cost === 'number' ? cost : (typeof prediction.cost === 'number' ? prediction.cost : null),
  }
}

async function readError(res) {
  try {
    return (await res.text()).slice(0, 240)
  } catch {
    return ''
  }
}

export async function postJson({ url, body, apiKey, fetchImpl = globalThis.fetch, timeoutMs = 20000 }) {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://a6.inc',
      'X-Title': 'A6 preflight classifier experiment',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) {
    const detail = await readError(res)
    const error = new Error(`${res.status} ${detail}`)
    error.status = res.status
    throw error
  }
  return res.json()
}

async function postChat(model, goldCase, apiKey, fetchImpl) {
  const base = buildOssBody(goldCase, model)
  const variants = [
    { ...base, response_format: { type: 'json_object' }, reasoning: { effort: 'minimal' } },
    { ...base, response_format: { type: 'json_object' } },
    base,
  ]
  let lastError = null
  for (const body of variants) {
    try {
      return await postJson({ url: CHAT_URL, body, apiKey, fetchImpl })
    } catch (error) {
      lastError = error
      if (error.status !== 400 && error.status !== 422) break
    }
  }
  throw lastError
}

export async function classifyWithJev(goldCase, { apiKey, fetchImpl, model = JEV_MODEL }) {
  const started = Date.now()
  const payload = await postJson({
    url: JEV_URL,
    body: buildJevBody(goldCase, model),
    apiKey,
    fetchImpl,
  })
  const parsed = parseJevResponse(payload)
  return { ...parsed, ms: Date.now() - started }
}

export async function classifyWithOss(goldCase, { apiKey, fetchImpl, model }) {
  const started = Date.now()
  const payload = await postChat(model, goldCase, apiKey, fetchImpl)
  const parsed = parseOssMessage(payload?.choices?.[0]?.message)
  const cost = typeof payload?.usage?.cost === 'number' ? payload.usage.cost : null
  return { ...parsed, cost: parsed.cost ?? cost, ms: Date.now() - started }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function classifyLive(kind, goldCase, options) {
  let lastError = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      if (kind === 'jev') return await classifyWithJev(goldCase, options)
      return await classifyWithOss(goldCase, options)
    } catch (error) {
      lastError = error
      const retry = error.status === 429 || error.status >= 500
      if (!retry || attempt === 1) break
      await sleep(1500)
    }
  }
  return { error: lastError?.message || 'request failed', ms: null, cost: null }
}

function shortError(error) {
  return String(error || 'request failed').replace(/\s+/g, ' ').slice(0, 180)
}

export async function runArm({ id, kind, model, cases, apiKey, fetchImpl, floor = CONFIDENCE_FLOOR, pauseMs = 0 }) {
  const rows = []
  let consecutiveHttpErrors = 0
  for (const goldCase of cases) {
    const prediction = kind === 'deterministic'
      ? { ...classifyDeterministic(goldCase), confidence: null, cost: 0 }
      : await classifyLive(kind, goldCase, { apiKey, fetchImpl, model })
    if (prediction.error) prediction.error = shortError(prediction.error)
    const httpError = /^(429|5\d\d)\b/.test(prediction.error || '')
    consecutiveHttpErrors = httpError ? consecutiveHttpErrors + 1 : 0
    rows.push(scoreCase(goldCase, prediction, { floor, ms: prediction.ms ?? null, cost: prediction.cost }))
    if (consecutiveHttpErrors >= 3) {
      const rest = cases.slice(rows.length)
      for (const skipped of rest) {
        rows.push(scoreCase(skipped, { error: shortError(prediction.error) }, { floor }))
      }
      break
    }
    if (pauseMs && kind !== 'deterministic') await sleep(pauseMs)
  }
  const summary = summarizeRows(rows)
  return {
    id,
    kind,
    model: model || null,
    verdict: kind === 'deterministic' ? 'baseline' : verdictFor(summary),
    summary,
    rows,
  }
}

export async function runPreflightExperiment({
  cases = GOLD_CASES,
  apiKey = '',
  ossModels = DEFAULT_OSS_MODELS,
  fetchImpl = globalThis.fetch,
  live = false,
  floor = CONFIDENCE_FLOOR,
  pauseMs = 80,
} = {}) {
  const arms = [
    await runArm({ id: 'deterministic', kind: 'deterministic', cases, floor }),
  ]
  if (live && apiKey) {
    arms.push(await runArm({
      id: 'jev',
      kind: 'jev',
      model: JEV_MODEL,
      cases,
      apiKey,
      fetchImpl,
      floor,
      pauseMs,
    }))
    for (const model of ossModels) {
      const slug = model.split('/').pop()
      arms.push(await runArm({
        id: slug,
        kind: 'oss',
        model,
        cases,
        apiKey,
        fetchImpl,
        floor,
        pauseMs,
      }))
    }
  }
  return {
    generatedAt: new Date().toISOString(),
    floor,
    live: Boolean(live && apiKey),
    caseCount: cases.length,
    arms,
  }
}

export function formatReport(report) {
  const lines = [
    `Preflight classifier experiment — ${report.caseCount} cases — confidence floor ${report.floor}`,
    '',
  ]
  for (const arm of report.arms) {
    const s = arm.summary
    lines.push(`${arm.id} (${arm.model || 'local rules'}) → ${arm.verdict}`)
    const fieldRate = (field) => (s.decided ? `${Math.round((s.fieldHits[field] / s.decided) * 100)}%` : 'n/a')
    lines.push(
      `  code ${(s.codeAccuracy * 100).toFixed(0)}% on ${s.decided} decided`
      + ` · product ${(s.productAccuracy * 100).toFixed(0)}%`
      + ` · soft ${(s.softAccuracy * 100).toFixed(0)}%`
      + ` · intent ${fieldRate('intent')} skill ${fieldRate('skill')} effort ${fieldRate('effort')}`
      + ` · abstain ${s.abstains}`
      + ` · errors ${s.errors}`
      + ` · hard-gate skill misses ${s.hardSkillMisses}`
      + (s.medianMs != null ? ` · median ${Math.round(s.medianMs)} ms` : '')
      + (s.costUsd ? ` · $${s.costUsd.toFixed(4)}` : ''),
    )
    const misses = arm.rows.filter((row) => row.score.error || (!row.score.abstain && !row.score.allHit))
    for (const row of misses) {
      const got = row.prediction.error
        ? row.prediction.error
        : `${row.prediction.intent}/${row.prediction.skill}/${row.prediction.effort}`
      lines.push(`  miss ${row.id}: ${got}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}
