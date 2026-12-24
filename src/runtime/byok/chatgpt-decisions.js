/**
 * Em's fast turn decision for a person signed in with ChatGPT.
 *
 * OpenAI has a decision model of its own (the Decisions API, `gpt-6-luna`):
 * the same job Jev does on OpenRouter, answered in a few hundred
 * milliseconds with a probability for each choice. It is tried first.
 *
 * OpenAI documents only the Responses API for requests paid by a ChatGPT
 * plan, and refuses a sign-in on the Decisions route today (401,
 * rejected_by_access_enforcement, seen live). A refusal, or
 * two failures in a row of any kind, is remembered until A6 restarts, and a small GPT
 * answers the same questions through the Responses API instead
 * (server/agent-v2/preflight/chatDecision.js).
 */
import { buildJevBody, parseJevResponse, postJson } from '../../../server/agent-v2/preflight/classifierExperiment.js'
import { classifyWithChatModel } from '../../../server/agent-v2/preflight/chatDecision.js'
import { chatFetchForTarget } from './chatgpt-responses.js'

export const OPENAI_DECISIONS_URL = 'https://api.openai.com/v1/decisions'
export const OPENAI_DECISION_MODEL = 'gpt-6-luna'
/** The decision has to land within about half a second to be used, so a slow answer is no use. */
const DECISIONS_TIMEOUT_MS = 2000
/** After this many failures in a row of any kind, stop asking the Decisions API for this run. */
const DECISIONS_GIVE_UP_AFTER = 2

/**
 * The two answers the loop acts on: how much effort the turn needs, and whether
 * it is about the board. The small GPT is asked only these, so its answer is
 * short and lands sooner. (Jev and the Decisions API answer all six at once.)
 */
const ACTED_ON = ['effort', 'board']

/** One line in the runtime log when the turn decision fails on the plan: who was asked and OpenAI's reason. No content. */
function note(asked, model, error) {
  console.warn(`[chatgpt-plan] turn decision via ${asked} (${model}) failed: ${String(error?.message || '').replace(/\s+/g, ' ').slice(0, 160)}`.trim())
}

/** Jev's questions, in the shape the Decisions API takes. */
export function buildDecisionsBody(turn, model = OPENAI_DECISION_MODEL) {
  const { state, questions } = buildJevBody(turn)
  return {
    model,
    input: JSON.stringify(state),
    questions: Object.entries(questions).map(([name, question]) => ({
      type: 'choice',
      name,
      instructions: question.instructions,
      choices: Object.entries(question.criteria).map(([value, description]) => ({ value, description })),
    })),
  }
}

function probabilityMap(raw) {
  if (Array.isArray(raw)) {
    return Object.fromEntries(raw
      .map((row) => [row?.value ?? row?.choice, row?.probability])
      .filter(([label, value]) => typeof label === 'string' && typeof value === 'number'))
  }
  return raw && typeof raw === 'object' ? raw : undefined
}

/** A Decisions answer list → the record the loop already reads from Jev. */
export function parseDecisionsResponse(payload) {
  const list = Array.isArray(payload?.answers) ? payload.answers : null
  if (!list) return { error: 'Decisions response had no answers' }
  const answers = {}
  for (const answer of list) {
    if (typeof answer?.name !== 'string') continue
    answers[answer.name] = {
      choice: answer.choice ?? answer.value,
      confidence: answer.confidence,
      probabilities: probabilityMap(answer.probabilities),
    }
  }
  return parseJevResponse({ answers })
}

/**
 * The `classify` function for one runtime. `remember` holds whether the
 * Decisions route refused this sign-in, so it is asked once, not every turn.
 */
export function createChatGptDecider(target, remember = { decisionsRefused: false }) {
  return async function classify(turn, { fetchImpl } = {}) {
    if (!remember.decisionsRefused) {
      const started = Date.now()
      try {
        const payload = await postJson({
          url: OPENAI_DECISIONS_URL,
          body: buildDecisionsBody(turn),
          apiKey: target.apiKey,
          fetchImpl,
          timeoutMs: DECISIONS_TIMEOUT_MS,
        })
        const parsed = parseDecisionsResponse(payload)
        if (!parsed.error) {
          remember.misses = 0
          return { ...parsed, ms: Date.now() - started, via: 'decisions' }
        }
        throw new Error(parsed.error)
      } catch (error) {
        // Not allowed, not found, or not understood: this sign-in cannot use the route.
        remember.misses = (remember.misses || 0) + 1
        const refused = error.status >= 400 && error.status < 500 && error.status !== 429
        // Refused outright, or slow or broken twice running: a wait on every message buys nothing.
        if (refused || remember.misses >= DECISIONS_GIVE_UP_AFTER) remember.decisionsRefused = true
        note('Decisions API', OPENAI_DECISION_MODEL, error)
      }
    }
    // No small model on this plan: a full-size GPT answers too late to be used, so nobody is asked.
    if (!target.model) return { error: 'no fast decision model on this ChatGPT plan' }
    let answered
    try {
      answered = await classifyWithChatModel(turn, {
        url: target.url,
        apiKey: target.apiKey,
        model: target.model,
        fetchImpl: chatFetchForTarget(target, fetchImpl),
        only: ACTED_ON,
      })
    } catch (error) {
      note('small GPT', target.model, error)
      throw error
    }
    if (answered?.error) note('small GPT', target.model, { message: answered.error })
    else if (!remember.said) {
      // Once per run: which model answers, and how long the first answer took.
      remember.said = true
      console.info(`[chatgpt-plan] turn decision runs on ${target.model} (first answer ${answered.ms} ms)`)
    }
    return { ...answered, via: 'responses' }
  }
}
