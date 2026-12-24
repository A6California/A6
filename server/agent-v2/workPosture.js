/**
 * Shadow work-posture telemetry.
 *
 * This is deliberately not a policy engine and not an LLM classifier. It is a
 * cheap, inspectable first probe for the product hypothesis that Em can carry
 * a soft, sticky read of the work across turns. Nothing in this module changes
 * tools, prompts, reasoning effort, or user-visible behavior.
 */

export const WORK_POSTURE_STATES = Object.freeze([
  'orienting',
  'exploring',
  'shaping',
  'committing',
])

export const EM_STANCES = Object.freeze([
  'search',
  'connect',
  'inspire',
  'coDesign',
  'guide',
  'facilitate',
])

export const MOVEMENT_INVITATIONS = Object.freeze([
  'none',
  'light',
  'active',
])

const BASE_STATE_SCORE = 0.55
const MAX_HISTORY_TURNS = 5
const HISTORY_DECAY = 0.72

const STATE_SIGNALS = Object.freeze({
  orienting: [
    ['resume-thread', /\b(?:pick (?:this|it|the thread) back up|pick up (?:where|this|the thread)|resume|revisit|return to)\b/, 2.4],
    ['prior-context', /\b(?:where (?:did|do) (?:i|we) leave off|catch me up|remind me|what (?:did|have) (?:i|we) (?:say|decide|discuss)|earlier work|previous work|history)\b/, 2.5],
    ['understand-situation', /\b(?:help me understand|make sense of (?:this|where)|what is (?:this|going on)|where are we|what am i looking at)\b/, 1.8],
    ['goal-framing', /\b(?:what (?:are|is) (?:we|i) trying to|what matters here|frame the (?:question|problem)|orient me)\b/, 1.6],
  ],
  exploring: [
    ['explicit-exploration', /\b(?:explor(?:e|ing|ation)|brainstorm(?:ing)?|ideat(?:e|ing|ion)|inspir(?:e|ing|ation)|diverg(?:e|ing|ence)|open (?:this|it) up|swim out|zoom (?:out|back))\b/, 2.6],
    ['possibility-language', /\b(?:what if|could we|might we|possibilities|alternatives|directions|different ways|other ways|new ideas|interesting ideas)\b/, 1.7],
    ['uncertainty', /\b(?:not sure|unsure|i wonder|wondering|maybe|perhaps|still processing|thinking through|what am i not seeing)\b/, 1.4],
    ['outside-perspective', /\b(?:outside (?:perspective|reference|inspiration)|precedent|parallel|who else|challenge (?:the|my|our) (?:framing|assumption))\b/, 1.7],
  ],
  shaping: [
    ['explicit-structure', /\b(?:organize|structure|shape|synthesize|outline|draft|cluster|group|chunk|sequence)\b/, 2.2],
    ['editorial-form', /\b(?:story arc|narrative|headline|layout|two[- ]column|sections?|pages?|frames?)\b/, 1.3],
    ['refinement', /\b(?:refine|simplify|compress|clarify|prioritize|triage|edit|rework|tighten|make (?:this|it) coherent)\b/, 1.8],
    ['planning', /\b(?:plan|proposal|approach|next steps?|roadmap|agenda)\b/, 1.1],
  ],
  committing: [
    ['explicit-decision', /\b(?:decide|choose|commit|finalize|approve|lock (?:this|it) in|make the call|decision point)\b/, 2.5],
    ['execution-authority', /\b(?:go ahead|do it|ship it|publish|send it|merge|implement|make (?:the|this) change|proceed)\b/, 2.1],
    ['selection', /\b(?:which (?:one|option|direction)|pick (?:one|the)|recommend (?:one|the)|best option)\b/, 1.5],
    ['deadline', /\b(?:deadline|due (?:today|tomorrow|this week)|need to land|ready to (?:ship|send|publish|decide))\b/, 1.8],
  ],
})

// Movement is intentionally estimated from the current turn only. Unlike the
// posture of the work, the amount of forward motion a person is inviting can
// change immediately (for example, from active shaping to "let's sit with it").
const MOVEMENT_SIGNALS = Object.freeze({
  none: [
    ['closure', /\b(?:done|that(?:'s| is) all|leave it there|stop there|for now|signing off|no need(?: to)?|nothing else)\b/, 2.8],
    ['acknowledgement', /\b(?:thanks|thank you|cheers|all good|got it|perfect|excellent|lovely|nice)\b/, 1.2],
    ['sharing-only', /\b(?:just sharing|just noting|for your information|fyi|no action needed)\b/, 2.4],
    ['later-intention', /\b(?:i|we)(?:'ll| will)\b.{0,60}\b(?:later|tomorrow|next week|another time)\b/, 1.4],
  ],
  light: [
    ['incubation', /\b(?:sit with|let (?:this|that|it) (?:sit|rest|breathe)|mull (?:this|that|it) over|sleep on (?:this|that|it)|pause here|for a bit)\b/, 2.8],
    ['reflection', /\b(?:takeaways?|reflect(?:ing|ion)?|notic(?:e|ing)|what stands out|what do you (?:notice|make of|think)|does this (?:feel|sound|make sense))\b/, 1.9],
    ['gentle-continuation', /\b(?:one thought|brief(?:ly)?|a little|lightly|quick reaction|initial reaction)\b/, 1.5],
  ],
  active: [
    ['explicit-help', /\b(?:help me|can you|could you|would you|will you|please)\b/, 2.8],
    ['forward-action', /\b(?:go ahead|do it|proceed|add|create|move|delete|change|update|research|find|explore|outline|draft|organize|synthesize|compare)\b/, 2.2],
    ['decision-request', /\b(?:decide|choose|recommend|prioritize|what should (?:i|we)|next steps?)\b/, 2.1],
    ['collaborative-motion', /\b(?:let's|let us|keep going|continue|take this further|dig (?:in|deeper)|more options?)\b/, 1.7],
  ],
})

// Response stances are a separate layer. This matrix turns the work-state
// distribution into a traceable hypothesis, not a behavioral instruction.
const STANCE_BY_STATE = Object.freeze({
  orienting: { search: 0.12, connect: 0.34, inspire: 0.07, coDesign: 0.08, guide: 0.28, facilitate: 0.11 },
  exploring: { search: 0.20, connect: 0.20, inspire: 0.32, coDesign: 0.13, guide: 0.08, facilitate: 0.07 },
  shaping: { search: 0.07, connect: 0.17, inspire: 0.10, coDesign: 0.32, guide: 0.21, facilitate: 0.13 },
  committing: { search: 0.06, connect: 0.10, inspire: 0.05, coDesign: 0.19, guide: 0.31, facilitate: 0.29 },
})

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function round(value, digits = 3) {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

function normalize(scores, keys) {
  const total = keys.reduce((sum, key) => sum + Math.max(0, Number(scores[key]) || 0), 0)
  if (!total) {
    const equal = 1 / keys.length
    return Object.fromEntries(keys.map((key) => [key, equal]))
  }
  return Object.fromEntries(keys.map((key) => [key, Math.max(0, Number(scores[key]) || 0) / total]))
}

function roundedWeights(weights, keys) {
  return Object.fromEntries(keys.map((key) => [key, round(weights[key] || 0)]))
}

function textFromMessage(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
}

function scoreText(value) {
  const text = String(value || '').toLowerCase().replace(/\s+/g, ' ').trim()
  const scores = Object.fromEntries(WORK_POSTURE_STATES.map((state) => [state, BASE_STATE_SCORE]))
  const evidence = []
  let signalStrength = 0

  for (const state of WORK_POSTURE_STATES) {
    for (const [signal, pattern, weight] of STATE_SIGNALS[state]) {
      if (!pattern.test(text)) continue
      scores[state] += weight
      signalStrength += weight
      evidence.push(`${state}:${signal}`)
    }
  }

  // Questions and hedges weakly favor exploration, while an imperative canvas
  // change weakly favors commitment. These never outweigh explicit signals.
  if (text.includes('?')) {
    scores.exploring += 0.2
    signalStrength += 0.2
  }
  if (/\b(?:add|create|move|delete|change|update)\b/.test(text) && !/\b(?:could|might|what if|maybe)\b/.test(text)) {
    scores.committing += 0.45
    signalStrength += 0.45
    evidence.push('committing:direct-action-language')
  }

  return {
    weights: normalize(scores, WORK_POSTURE_STATES),
    evidence,
    signalStrength,
  }
}

function scoreMovementInvitation(value) {
  const text = String(value || '').toLowerCase().replace(/\s+/g, ' ').trim()
  // An unmarked turn is weak evidence of no requested movement, not certainty.
  const scores = { none: 0.7, light: 0.65, active: 0.55 }
  const evidence = []
  let signalStrength = 0

  for (const invitation of MOVEMENT_INVITATIONS) {
    for (const [signal, pattern, weight] of MOVEMENT_SIGNALS[invitation]) {
      if (!pattern.test(text)) continue
      scores[invitation] += weight
      signalStrength += weight
      evidence.push(`${invitation}:${signal}`)
    }
  }

  // A question weakly invites a response, but an explicit request above is
  // required before the probe calls for active forward motion confidently.
  if (text.includes('?')) {
    scores.light += 0.25
    signalStrength += 0.25
    evidence.push('light:question')
  }

  const weights = normalize(scores, MOVEMENT_INVITATIONS)
  const [dominant, runnerUp] = dominantPair(weights, MOVEMENT_INVITATIONS)
  const margin = weights[dominant] - weights[runnerUp]
  const confidence = clamp(
    0.22 + margin * 1.5 + Math.min(0.24, signalStrength * 0.045),
    0.2,
    0.92,
  )

  return {
    dominant,
    runnerUp,
    confidence: round(confidence),
    weights: roundedWeights(weights, MOVEMENT_INVITATIONS),
    evidence,
  }
}

function weightedHistory(turns) {
  const scored = []
  const newestFirst = [...turns].slice(-MAX_HISTORY_TURNS).reverse()
  for (let index = 0; index < newestFirst.length; index++) {
    const result = scoreText(newestFirst[index])
    if (result.signalStrength < 0.2) continue
    scored.push({ ...result, recency: HISTORY_DECAY ** index })
  }
  if (!scored.length) return null

  const recencyTotal = scored.reduce((sum, item) => sum + item.recency, 0)
  const weights = {}
  for (const state of WORK_POSTURE_STATES) {
    weights[state] = scored.reduce(
      (sum, item) => sum + item.weights[state] * item.recency,
      0,
    ) / recencyTotal
  }
  return {
    weights: normalize(weights, WORK_POSTURE_STATES),
    evidence: [...new Set(scored.flatMap((item) => item.evidence))].slice(0, 8),
    signalStrength: scored.reduce((sum, item) => sum + item.signalStrength * item.recency, 0) / recencyTotal,
    turnsUsed: scored.length,
  }
}

function dominantPair(weights, keys) {
  return [...keys]
    .sort((a, b) => (weights[b] || 0) - (weights[a] || 0))
    .slice(0, 2)
}

function deriveStanceWeights(workWeights) {
  const scores = Object.fromEntries(EM_STANCES.map((stance) => [stance, 0]))
  for (const state of WORK_POSTURE_STATES) {
    for (const stance of EM_STANCES) {
      scores[stance] += workWeights[state] * STANCE_BY_STATE[state][stance]
    }
  }
  return normalize(scores, EM_STANCES)
}

/**
 * Estimate a current-turn read and a sticky recent-conversation read.
 *
 * The last message in `messages` is excluded from history because the route
 * wraps that current user text with canvas-selection hints. `latestUserText`
 * is the clean current turn.
 */
export function estimateWorkPosture({ messages = [], latestUserText = '' } = {}) {
  const userTurns = messages
    .filter((message) => message?.role === 'user')
    .map(textFromMessage)
    .filter(Boolean)
  const priorUserTurns = userTurns.slice(0, -1)
  const currentText = latestUserText || userTurns.at(-1) || ''
  const current = scoreText(currentText)
  const movementInvitation = scoreMovementInvitation(currentText)
  const history = weightedHistory(priorUserTurns)

  let continuityWeights = current.weights
  let currentShare = 1
  if (history) {
    // Strong current evidence can move the read, but history still supplies
    // inertia. Ambiguous turns inherit more of the recent arc.
    currentShare = current.signalStrength >= 2.5
      ? 0.72
      : current.signalStrength >= 0.8
        ? 0.58
        : 0.35
    const blended = {}
    for (const state of WORK_POSTURE_STATES) {
      blended[state] = current.weights[state] * currentShare + history.weights[state] * (1 - currentShare)
    }
    continuityWeights = normalize(blended, WORK_POSTURE_STATES)
  }

  const [dominant, runnerUp] = dominantPair(continuityWeights, WORK_POSTURE_STATES)
  const currentDominant = dominantPair(current.weights, WORK_POSTURE_STATES)[0]
  const historyDominant = history
    ? dominantPair(history.weights, WORK_POSTURE_STATES)[0]
    : null
  const margin = continuityWeights[dominant] - continuityWeights[runnerUp]
  const confidence = clamp(
    0.24 + margin * 1.4 + Math.min(0.24, current.signalStrength * 0.045),
    0.2,
    0.92,
  )

  return {
    version: 1,
    method: 'lexical-continuity-movement-v1',
    scope: 'recent-chat',
    behaviorApplied: false,
    dominant,
    runnerUp,
    arc: historyDominant && historyDominant !== currentDominant
      ? `${historyDominant}->${currentDominant}`
      : dominant,
    confidence: round(confidence),
    workWeights: roundedWeights(continuityWeights, WORK_POSTURE_STATES),
    currentTurnWeights: roundedWeights(current.weights, WORK_POSTURE_STATES),
    priorArcWeights: history
      ? roundedWeights(history.weights, WORK_POSTURE_STATES)
      : null,
    stanceWeights: roundedWeights(deriveStanceWeights(continuityWeights), EM_STANCES),
    movementInvitation,
    continuity: {
      applied: Boolean(history),
      currentShare: round(currentShare),
      priorShare: round(1 - currentShare),
      priorTurnsUsed: history?.turnsUsed || 0,
    },
    evidence: [...new Set([...current.evidence, ...(history?.evidence || [])])].slice(0, 10),
  }
}

/** Local and Preview are on by default; Production requires explicit opt-in. */
export function isWorkPostureTraceEnabled(env = process.env) {
  const explicit = String(env?.MUSE_WORK_POSTURE_SHADOW || '').trim().toLowerCase()
  if (['1', 'true', 'on', 'yes'].includes(explicit)) return true
  if (['0', 'false', 'off', 'no'].includes(explicit)) return false
  if (env?.VERCEL_ENV === 'preview') return true
  return env?.NODE_ENV === 'development'
}
