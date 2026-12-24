/**
 * The turn decisions Jev makes, answered by an ordinary chat model.
 *
 * Jev is a decision model on OpenRouter. A person who signs in with ChatGPT
 * instead has no Jev, so a small chat model gets the same questions and
 * criteria and answers in the same shape. The loop reads the result exactly as
 * it reads Jev's: it may raise effort, never lower it, and the keyword stack
 * still decides when the answer is late, unsure, or broken.
 *
 * A chat model states its own confidence, which is a rougher number than
 * Jev's measured one. The same confidence floor applies.
 *
 * The caller passes the provider URL, key and transport (src/runtime/openaiCompatible.js).
 */

import { buildJevBody, parseJevResponse, postJson } from './classifierExperiment.js'

const DECISION_TIMEOUT_MS = 6000

/**
 * `only` keeps the prompt and the answer short: a chat model writes its answer
 * word by word, so every question asked costs time. Pass the questions the
 * caller acts on.
 */
export function buildChatDecisionMessages(turn, { only = null } = {}) {
  const body = buildJevBody(turn)
  const { state } = body
  const questions = only ? Object.fromEntries(Object.entries(body.questions).filter(([name]) => only.includes(name))) : body.questions
  const system = [
    'You classify one turn of a conversation between a person and Em, an assistant on a visual canvas.',
    'Answer every question. For each one, pick exactly one label from its criteria.',
    'Reply with JSON only, in this shape:',
    '{"answers":{"<question>":{"choice":"<label>","confidence":<number from 0 to 1>}}}',
    'Confidence is how sure you are of that choice. Use a low number when the turn is ambiguous.',
    '',
    `Questions: ${JSON.stringify(questions)}`,
  ].join('\n')
  return [
    { role: 'system', content: system },
    { role: 'user', content: JSON.stringify(state) },
  ]
}

function jsonFrom(text) {
  const raw = String(text || '')
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  try { return JSON.parse(raw.slice(start, end + 1)) } catch { return null }
}

export function parseChatDecision(payload) {
  const parsed = jsonFrom(payload?.choices?.[0]?.message?.content)
  if (!parsed) return { error: 'Decision model did not return JSON' }
  return parseJevResponse(parsed.answers ? parsed : { answers: parsed })
}

export async function classifyWithChatModel(turn, { url, apiKey, model, fetchImpl, only = null } = {}) {
  const started = Date.now()
  const base = {
    model,
    messages: buildChatDecisionMessages(turn, { only }),
    response_format: { type: 'json_object' },
  }
  // No thinking: this answer has to land before Em's first model call. A model
  // that does not take the setting gets one plain retry.
  let payload
  try {
    payload = await postJson({ url, body: { ...base, reasoning_effort: 'none' }, apiKey, fetchImpl, timeoutMs: DECISION_TIMEOUT_MS })
  } catch (error) {
    if (error.status !== 400) throw error
    payload = await postJson({ url, body: base, apiKey, fetchImpl, timeoutMs: DECISION_TIMEOUT_MS })
  }
  return { ...parseChatDecision(payload), ms: Date.now() - started }
}
