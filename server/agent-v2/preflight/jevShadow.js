/**
 * Live Jev shadow for one Em turn.
 *
 * The request starts ahead of the agent loop when the runtime can do so.
 * Local Em may wait briefly before its first model call; other callers keep
 * the existing non-blocking path unless they opt into a wait budget.
 * Intent, skill choice, and hard gates stay on the keyword stack.
 */

import { classifyWithJev, CONFIDENCE_FLOOR } from './classifierExperiment.js'

const EFFORT_RANK = Object.freeze({
  fast: 0,
  deliberate: 1,
  deep_research: 2,
})
export const DEFAULT_JEV_WAIT_BUDGET_MS = 300
const MAX_JEV_WAIT_BUDGET_MS = 800

export function jevEffortArm(env = process.env) {
  return env.A6_JEV_EFFORT_ARM === 'keyword' ? 'keyword' : 'assist'
}

/** A host may pass its own default (local waits longer than hosted); the env var still wins. */
export function jevWaitBudgetMs(env = process.env, { defaultMs = DEFAULT_JEV_WAIT_BUDGET_MS } = {}) {
  const configured = Number(env.A6_JEV_WAIT_BUDGET_MS)
  if (!Number.isFinite(configured) || env.A6_JEV_WAIT_BUDGET_MS == null) {
    return defaultMs
  }
  return Math.max(0, Math.min(MAX_JEV_WAIT_BUDGET_MS, Math.round(configured)))
}

// Keyword intents that mean the user asked for a board change. Jev never
// overrides these.
const BOARD_REQUEST_INTENTS = new Set(['mutation', 'repair', 'confirmation'])

/**
 * True when Jev is confident the turn does not involve the board and the
 * keyword stack did not read a board request either. Only then may a
 * promise-sounding phrase in Em's reply go without a forced tool call.
 */
export function jevBoardQuiet(prediction, canvasIntent, floor = CONFIDENCE_FLOOR) {
  if (!prediction || prediction.error) return false
  if (BOARD_REQUEST_INTENTS.has(canvasIntent)) return false
  const confidence = prediction.confidence?.board
  return prediction.board === 'none' && typeof confidence === 'number' && confidence >= floor
}

/**
 * Whether Em gets the "elsewhere" note (other boards touched recently) this
 * turn. Routing only: Jev picks what Em sees, never what Em says. A turn Jev
 * confidently reads as a board change is a doing turn, so the note stays out.
 * No answer in time means the note goes in; it is small and facts only.
 */
export function jevAllowsElsewhere(prediction, floor = CONFIDENCE_FLOOR) {
  if (!prediction || prediction.error) return { share: true, reason: 'no-jev' }
  const confidence = prediction.confidence?.board
  if (prediction.board === 'change' && typeof confidence === 'number' && confidence >= floor) {
    return { share: false, reason: 'jev-doing' }
  }
  return { share: true, reason: 'jev-open' }
}

export function jevPreflightEnabled(env = process.env) {
  return env.A6_JEV_PREFLIGHT !== '0'
}

export function effortUpgradeInstruction(effort) {
  if (effort === 'deep_research') {
    return 'System effort: this turn needs deeper research thinking. Cover the relevant sources before you answer.'
  }
  if (effort === 'deliberate') {
    return 'System effort: consider the relevant context and trade-offs before answering. Stay concise, especially in personal moments.'
  }
  return null
}

/**
 * Raise effort only. A lower Jev label, a low confidence, or a bad payload
 * keeps the keyword gear.
 */
export function considerEffortUpgrade(keywordEffort, prediction, floor = CONFIDENCE_FLOOR) {
  const base = {
    effort: keywordEffort,
    applied: false,
    keywordEffort,
    jevEffort: prediction?.effort || null,
    confidence: typeof prediction?.confidence?.effort === 'number' ? prediction.confidence.effort : null,
    intent: prediction?.intent || null,
    skill: prediction?.skill || null,
  }
  if (!prediction || prediction.error) {
    return { ...base, reason: prediction?.error ? 'error' : 'missing' }
  }
  if (base.confidence == null || base.confidence < floor) {
    return { ...base, reason: 'abstain' }
  }
  if (!Object.prototype.hasOwnProperty.call(EFFORT_RANK, prediction.effort)) {
    return { ...base, reason: 'invalid' }
  }
  if (EFFORT_RANK[prediction.effort] > EFFORT_RANK[keywordEffort]) {
    return { ...base, effort: prediction.effort, applied: true, reason: 'upgrade' }
  }
  return { ...base, reason: 'keep' }
}

export function startJevShadow({
  text = '',
  selectionCount = 0,
  selectionTypes = [],
  apiKey = '',
  fetchImpl,
  env = process.env,
  // Who answers the questions. Jev by default; a host may pass a chat model (chatDecision.js).
  classify = classifyWithJev,
} = {}) {
  if (!jevPreflightEnabled(env) || !apiKey) {
    return { enabled: false, peek: () => null, promise: Promise.resolve(null), elapsedMs: () => null, settledMs: () => null }
  }
  const startedAt = Date.now()
  let record = null
  let settledAt = null
  const promise = classify(
    { text, selectionCount, selectionTypes },
    { apiKey, fetchImpl },
  ).then((value) => {
    record = value
    settledAt = Date.now()
    return value
  }).catch((error) => {
    record = { error: error?.message || 'Jev request failed' }
    settledAt = Date.now()
    return record
  })
  return {
    enabled: true,
    promise,
    peek() {
      return record
    },
    elapsedMs() {
      return Date.now() - startedAt
    },
    settledMs() {
      return settledAt == null ? null : settledAt - startedAt
    },
  }
}

export async function waitForJevWithinBudget(handle, budgetMs) {
  if (!handle?.enabled || handle.peek() || budgetMs <= 0) return 0
  const remainingMs = Math.max(0, budgetMs - (handle.elapsedMs?.() ?? 0))
  if (remainingMs === 0) return 0
  const startedAt = Date.now()
  let timer
  try {
    await Promise.race([
      handle.promise,
      new Promise((resolve) => { timer = setTimeout(resolve, remainingMs) }),
    ])
  } finally {
    clearTimeout(timer)
  }
  return Date.now() - startedAt
}

/**
 * What a journaled Jev answer would have done had it arrived in time.
 * A `late` status alone hides whether anything was lost.
 */
export function jevOutcomeIfOnTime(jev) {
  if (!jev?.jevEffort || !jev.keywordEffort) return 'unknown'
  if (jev.status === 'hard-gate') return 'hard-gate'
  return considerEffortUpgrade(jev.keywordEffort, {
    effort: jev.jevEffort,
    confidence: { effort: jev.confidence },
  }).reason
}

/**
 * Replay journaled Jev timings against other wait budgets. The wait is
 * approximated as min(jevMs, budget) on turns where assisted mode waits.
 * Unanswered turns count as later than every budget.
 */
export function budgetWhatIf(jevRows, budgets = [150, 200, 300, 400, 450, 500]) {
  const eligible = jevRows.filter((jev) => jev && jev.status !== 'hard-gate' && jev.keywordEffort !== 'deep_research')
  return budgets.map((budgetMs) => {
    let landed = 0
    let upgradesCaught = 0
    let upgradesMissed = 0
    let waitTotal = 0
    for (const jev of eligible) {
      const ms = Number.isFinite(jev.jevMs) ? jev.jevMs : Infinity
      const inTime = ms <= budgetMs
      waitTotal += Math.min(ms, budgetMs)
      if (inTime) landed += 1
      if (jevOutcomeIfOnTime(jev) === 'upgrade') {
        if (inTime) upgradesCaught += 1
        else upgradesMissed += 1
      }
    }
    return {
      budgetMs,
      turns: eligible.length,
      landed,
      upgradesCaught,
      upgradesMissed,
      meanWaitMs: eligible.length ? Math.round(waitTotal / eligible.length) : 0,
    }
  })
}
