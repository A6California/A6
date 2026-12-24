/**
 * Agent Loop — the core execution pattern.
 *
 * One model, one loop, tools always available.
 * The model decides when to talk and when to act.
 *
 * This is the Claude Code / ReAct pattern applied to a canvas agent:
 *   message → model → (text and/or tool calls) → execute tools → feed back → repeat
 *
 * Per-turn policy (initiative mode, hard gates) is resolved once by
 * initiative.js — the single policy authority. The loop also enforces
 * deterministic skill loading, and a corrective retry when the model's own
 * reply claims canvas work it did not perform.
 */

import { toolActivityLine } from '../../shared/emToolActivity.js'
import { MODEL_BLOCKED_NOTES } from './modelBlockedNotes.js'
import {
  resolveInitiative,
  classifyCanvasIntent,
  indicatesUnfulfilledCanvasIntent,
  claimsCompletedCanvasMutation,
  claimsCanvasArtifactPresence,
  isAlignmentSeekingTurn,
} from './initiative.js'
import { discoverMarkdownSkills } from './skills/skillLoader.js'
import { criticCorrection } from './critic/outcomeCritic.js'
import {
  selectSkillToLoad,
  shouldRetryLoadSkill,
} from './skills/skillMatch.js'
import { resolveConsequentialPolicy } from './consequentialPolicyGate.js'
import {
  reasoningModeProgressText,
  resolveEmReasoningMode,
} from './reasoningEffortPolicy.js'
import {
  considerEffortUpgrade,
  effortUpgradeInstruction,
  jevBoardQuiet,
  startJevShadow,
  waitForJevWithinBudget,
} from './preflight/jevShadow.js'
import { areEmMilestoneChaptersEnabled, isEmLongRunEspenUser } from './longRunInteractionAccess.js'
import { nextMilestoneEvent } from './milestones.js'
import {
  executeToolCallsWithCanvasLane,
} from './canvasMutationLane.js'
import { createTurnEditCheck } from './memory/editCheck.js'
import { dropUsedGlanceImages, toolMessageContent } from './memory/boardGlance.js'
import { editAnswerForModel } from './scene/editResult.js'
import {
  estimateWorkPosture,
  isWorkPostureTraceEnabled,
} from './workPosture.js'

// Re-exports — existing importers (tests, verify scripts, em-v2) resolve
// these through loop.js.
export {
  classifyCanvasIntent,
  isConversationalLock,
  isClarificationOnlyCap,
  clarificationOnlyCapInstruction,
  resolveInitiative,
  indicatesUnfulfilledCanvasIntent,
} from './initiative.js'

const MAX_ROUNDS_DEFAULT = 20
// Single LLM call ceiling for an ordinary round.
const PER_ROUND_TIMEOUT_MS = 120_000
// A round that thinks harder writes longer: a high-effort answer still streaming at two minutes is
// working, not stuck. The model clients stop a call that goes quiet; this is only the far guard.
const ROUND_TIMEOUT_BY_MODE = Object.freeze({ fast: PER_ROUND_TIMEOUT_MS, deliberate: 240_000, deep_research: 600_000 })

/** How long one model round may run, by how hard the turn thinks. */
export function roundTimeoutMs(reasoningMode, effortOverride = null) {
  const mode = effortOverride === 'high' ? 'deep_research' : reasoningMode
  return ROUND_TIMEOUT_BY_MODE[mode] || PER_ROUND_TIMEOUT_MS
}
const MAX_NO_TOOL_MUTATION_RETRIES = 2
const MAX_NO_PRESENCE_GROUNDING_RETRIES = 1
const MAX_NO_LOAD_SKILL_RETRIES = 1
export const MAX_NO_COMPLETION_REWRITE_RETRIES = 1
const UNGROUNDED_PRESENCE_MESSAGE =
  "I don't see that on the board from the current scene — want me to look again or recreate it?"
// Empty-rewrite fallback only. A regex mismatch loops back to Em; if Em
// then answers again, that text wins even when the regex still matches.
// Users should not see a context-blind stock sentence as the resolver.
export const UNGROUNDED_COMPLETION_MESSAGE =
  "I didn't change anything on the board — want me to?"

/**
 * Used only when Em's rewrite is empty. Keep leftover analysis if any;
 * otherwise the fallback ask. Never preferred over Em's own rewrite.
 */
export function resolveUngroundedCompletionReply(modelContent) {
  const kept = stripCompletedMutationClaimSentences(modelContent)
  if (kept && !claimsCompletedCanvasMutation(kept)) return kept
  return UNGROUNDED_COMPLETION_MESSAGE
}

function completionRewriteInstruction() {
  return [
    'System correction: a safety check flagged your last reply as claiming a board change (placed, moved, done, updated) but no board-write tool returned a result this turn.',
    'That can be a mismatch — you may have been summarizing, advising, or referring to work that already happened.',
    'Rewrite the user-facing message yourself. You decide:',
    '- Keep useful analysis, research, or advice.',
    '- Only claim you changed the board if a tool result in this turn confirms it.',
    '- If nothing was written to the board, say what you actually found or think, and ask whether to place it.',
    '- You may call a board-write tool now if the user asked for an artifact and you have not placed it yet.',
    'Do not mention tools, turns, safety checks, or this correction. Do not use a stock refusal sentence.',
  ].join('\n')
}

function stripCompletedMutationClaimSentences(content) {
  const text = String(content || '').trim()
  if (!text) return ''
  return text
    .split(/\n{2,}/)
    .map((chunk) => chunk
      .split(/(?<=[.!?])\s+/)
      .map((sentence) => sentence.trim())
      .filter((sentence) => sentence && !claimsCompletedCanvasMutation(sentence))
      .join(' '))
    .filter(Boolean)
    .join('\n\n')
    .trim()
}
const TURN_PROGRESS_HEARTBEAT_MS = 15_000
// Consecutive rounds that only read the canvas (observe_canvas) with no mutation
// in between before we suppress observe_canvas and force the model to act or answer.
// The scene is already in the system prompt, so spinning on observe_canvas is a loop.
export const MAX_OBSERVE_WITHOUT_MUTATION = 1

/**
 * What one observe_canvas call asks to see. On the lean profiles observe_canvas
 * is Em's one way to read the board, so it is never taken away: only a look
 * she already has (same ask, nothing changed since) comes back empty.
 */
export function observeLookKey(args = {}) {
  const a = args || {}
  const ids = [a.shapeIds].flat().filter((id) => typeof id === 'string' && id).sort()
  const within = typeof a.within === 'string' && a.within.trim() ? a.within.trim() : null
  if (!ids.length && !within && !a.verify) return 'board'
  return JSON.stringify({ ids, within, offset: Number(a.offset) || 0, verify: Boolean(a.verify) })
}

export const REPEAT_LOOK_NOTE = 'You already have this look, and nothing has changed since: use what you read (or the scene in your prompt). To see more, read a page with `within` or items in full with `shapeIds`, or make the change.'
// Consecutive rounds that only gather canvas context with no mutation before
// read tools are suppressed. This catches read_shape_content loops where the
// model keeps saying "I have everything" but never acts.
export const MAX_CANVAS_READ_WITHOUT_MUTATION = 5
const CANVAS_MUTATION_TOOLS = new Set([
  'create_shape',
  'update_shape',
  'delete_shapes',
  'connect_shapes',
  'place',
  'create_canvas_image',
  'execute_canvas_program',
  'edit_shape_content',
  // canvas_bash edits to the open board's file, put on the board as one batch.
  'canvas_bash_apply',
  // The lean Em profile's one change tool (tools/changeBoard.js).
  'change_board',
  'transform_content',
  'mind_map',
  // Write-direct research: places a document via clientBridge.createShape.
  // If omitted, an informational/open research turn that says "I placed…" is
  // treated as an ungrounded completion claim (Espen 2026-08-23).
  'search_and_create_document',
])
const CANVAS_SIDE_EFFECT_TOOLS = new Set([
  ...CANVAS_MUTATION_TOOLS,
  'navigate_canvas',
  'load_skill',
])
const CANVAS_READ_TOOLS = new Set([
  'observe_canvas',
  'read_shape_content',
  'read_map',
  'glance',
])
const EXTERNAL_EVIDENCE_TOOLS = new Set(['web_search'])
const FORCED_TOOL_SCOPES = Object.freeze({
  skill: new Set(['load_skill']),
  mutation: new Set([...CANVAS_MUTATION_TOOLS, ...CANVAS_READ_TOOLS]),
  read: CANVAS_READ_TOOLS,
})
const WORKSPACE_EVIDENCE_TOOLS = new Set(['canvas_bash', 'search_workspace', 'read_conversation'])
const CONVERSATION_EVIDENCE_TOOL = 'read_conversation'
const PAST_DAY = String.raw`(?:yesterday|the day before|last (?:night|week|time)|on (?:the )?\d{1,2}(?:st|nd|rd|th)?\b|on (?:mon|tues|wednes|thurs|fri|satur|sun)day)`
const TALK = String.raw`(?:talk(?:ed)?|chat(?:ted)?|conversations?|discuss(?:ed|ion)?|spoke)`
const PRIOR_CONVERSATION_RE = new RegExp(
  `\\b${TALK}\\b[^.?!]{0,48}\\b${PAST_DAY}|\\b${PAST_DAY}[^.?!]{0,48}\\b${TALK}\\b|\\bpick (?:up|back up)\\b[^.?!]{0,24}\\b(?:yesterday|the day before)\\b`,
)

/**
 * High-confidence asks where answering from model priors would miss the user's
 * request for fresh outside evidence. Keep this narrower than generic "ideas"
 * or "research" so internal/workspace recall is not accidentally routed to web.
 */
export function externalResearchRequirement(value) {
  const text = String(value || '').toLowerCase().replace(/\s+/g, ' ').trim()
  if (!text) return null
  if (/\b(?:search|look up|browse)\b[^.?!]{0,40}\b(?:web|internet|online)\b/.test(text)) {
    return 'explicit-web-search'
  }
  if (/\b(?:outside|external)\s+(?:inspiration|perspectives?|references?|signals?|examples?|precedents?)\b/.test(text)) {
    return 'outside-perspective'
  }
  if (/\b(?:critics?|labor research|published research|recent (?:news|research|papers?|examples?)|latest (?:news|research|papers?|examples?))\b/.test(text)) {
    return 'named-or-current-evidence'
  }
  if (/\b(?:need|want|looking for|give me|some)\b[^.?!]{0,32}\binspiration\b|\binspire me\b/.test(text)) {
    return 'inspiration-swim-out'
  }
  return null
}

/**
 * High-confidence asks whose answer depends on the user's own longitudinal
 * workspace. This is deliberately separate from externalResearchRequirement:
 * "Did I research this earlier?" should search A6, not the public web.
 */
export function workspaceEvidenceRequirement(value) {
  const text = String(value || '').toLowerCase().replace(/\s+/g, ' ').trim()
  if (!text) return null
  const asksForOwnReferences = /\b(?:references?|notes?|sources?|principles?|examples?|ideas?|work)\b/.test(text)
    && /\b(?:elsewhere|other (?:boards?|canvases?|projects?)|across (?:my )?(?:boards?|canvases?|projects?))\b/.test(text)
    && !/\b(?:web|online|internet)\b/.test(text)
  if (asksForOwnReferences) return 'other-workspace-references'
  // "Did we talk yesterday?" names a day, not a keyword: read that board's thread.
  if (PRIOR_CONVERSATION_RE.test(text)) {
    return 'prior-conversation'
  }
  if (/\b(?:where|when)\s+(?:did|have)\s+i\s+(?:leave|stop|pause)\b|\bpick\s+(?:this|the)\s+thread\s+back\s+up\b/.test(text)) {
    return 'resume-own-thread'
  }
  if (/\bconnections?\b[^.?!]{0,48}\b(?:across|between)\b[^.?!]{0,32}\b(?:canvases?|projects?|time)\b/.test(text)) {
    return 'cross-workspace-connection'
  }
  if (/\b(?:earlier|prior|previous(?:ly)?)\b[^.?!]{0,56}\b(?:projects?|research|work|ideas?|threads?|conversations?)\b/.test(text)) {
    return 'prior-work-evidence'
  }
  if (/\b(?:projects?|research|work|ideas?|threads?|conversations?)\b[^.?!]{0,56}\b(?:earlier|before|previously)\b/.test(text)) {
    return 'prior-work-evidence'
  }
  return null
}

/**
 * A longitudinal answer often compresses the evidence that the very next
 * planning question needs. Preserve the retrieval frame for one explicit
 * continuation, while letting unrelated turns move on without another search.
 */
export function workspaceEvidenceRequirementForTurn(value, messages = []) {
  const direct = workspaceEvidenceRequirement(value)
  if (direct) return direct

  const text = String(value || '').toLowerCase().replace(/\s+/g, ' ').trim()
  const isContinuation = /\b(?:what should i bring|where should i start|what should i start with|how should i (?:start|continue|resume|approach)|what (?:comes|should come) next|can you say more|help me resume|continue (?:this|that)|pick (?:this|that) back up)\b/.test(text)
  if (!isContinuation || !Array.isArray(messages)) return null

  let skippedLatestUser = false
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'user' || typeof message.content !== 'string') continue
    // The live message may prepend selection/scene context to the raw latest
    // user text, so identity by string equality is not reliable here.
    if (!skippedLatestUser) {
      skippedLatestUser = true
      continue
    }
    const prior = workspaceEvidenceRequirement(message.content)
    return prior ? `continued-${prior}` : null
  }
  return null
}

/** The steps of a canvas program call: the program's own, else the call's `steps`, else the call itself as one step. */
function canvasProgramCallSteps(program, args) {
  return Array.isArray(program?.steps)
    ? program.steps
    : Array.isArray(args.steps)
      ? args.steps
      : (args.op || args.templateId || args.template) ? [args] : []
}

function isCapabilityPrimaryDraftCall(toolCall) {
  if (toolCall?.name === 'create_shape') {
    // A status/blocker sticky is communication, not the required visual draft.
    // Count only shape types that can materially compose the requested design.
    return ['frame', 'primitive', 'image', 'text', 'card'].includes(toolCall.arguments?.type)
  }
  if (toolCall?.name !== 'execute_canvas_program') return false
  const args = toolCall.arguments || {}
  if (args.mode === 'preview') return false
  let program = args.program
  if (typeof program === 'string') {
    try { program = JSON.parse(program) } catch { return false }
  }
  const steps = canvasProgramCallSteps(program, args)
  return steps.some(step => ['createNotesAroundAnchors', 'applyTemplate'].includes(step?.op))
}

function getLastUserText(messages) {
  const lastUser = [...(messages || [])].reverse().find((message) => message?.role === 'user')
  return typeof lastUser?.content === 'string' ? lastUser.content : ''
}

function toolName(tool) {
  return tool?.function?.name
}

function isCanvasMutationToolName(name) {
  return CANVAS_MUTATION_TOOLS.has(name)
}

function isCanvasMutationTool(tool) {
  return isCanvasMutationToolName(toolName(tool))
}

function isCanvasSideEffectTool(tool) {
  return CANVAS_SIDE_EFFECT_TOOLS.has(toolName(tool))
}

export function userFacingToneInstruction() {
  return [
    'User-facing reply style: be concise and natural.',
    'When you can answer directly, start with the useful answer, observation, or question. No routine acknowledgement, paraphrase, or "let me think".',
    'When the request needs real work first (searching, reading several sources, building or changing several things), put one or two plain sentences beside your first tool call: what you understood they want and how you will go about it, in your own words and specific to this request. If one detail would change the approach, ask it in that same opening, say the assumption you will use meanwhile, and carry on. Do not claim results yet. For a quick single edit or lookup, skip the opening and just do it. After the opening, work without narrating each step; share the result at the end. Any required boundary or approval still comes first.',
    'Do not mention internal tool names, function names, action_request/action_result, canvas tool calls, model routing, or implementation details unless the user explicitly asks about tools or debugging.',
    'Describe what you see, what you changed, or what you recommend in product language.',
  ].join('\n')
}

/**
 * Status while tool work runs. Keep this in the live activity UI rather than inventing a
 * durable line in Em's voice. The transcript should contain only words the
 * model actually chose.
 */
function silentToolActivityText() {
  return 'Checking the current board.'
}

/** Wait this long after the first tool work starts before showing Em's opening, so a quick turn shows only its answer. */
export const OPENING_GRACE_MS = 1500

/**
 * Em's own opening, written beside her first tool call: what she understood and
 * how she will go about it. Returns null when it should stay internal: empty,
 * a stock filler like "On it.", or a claim that work is already done.
 */
const STOCK_FILLER = /^(?:on it|got it|sure|okay|ok|will do|sounds good|working on it|one moment)[.!…]*$/iu

export function usableOpening(text, { minWords = 5 } = {}) {
  const line = String(text || '').trim()
  if (!line || STOCK_FILLER.test(line)) return null
  if (line.split(/\s+/u).length < minWords) return null
  if (claimsCompletedCanvasMutation(line.replace(/[‘’]/gu, "'"))) return null
  return line
}

/** An opening that says what Em is in the middle of doing: "I'm currently gathering…". It reads false once the work is done. */
const PLAN_OPENING = /^(?:i['’]m|i am)\s+(?:currently|now|still)\s+\w+ing\b/iu

/**
 * The reply as it is kept after the turn did its work: an opening that only said what
 * Em was in the middle of doing is dropped once the answer follows, so the answer does not
 * repeat the plan it just carried out. The opening still shows live while she works.
 */
export function withoutSpentOpening(content, opening) {
  const text = String(content || '')
  const lead = String(opening || '').trim()
  if (!lead || !text.startsWith(lead) || !PLAN_OPENING.test(lead)) return text
  const answer = text.slice(lead.length).trim()
  return answer || text
}

function roundErrorStatus(err) {
  const direct = Number(err?.statusCode ?? err?.status)
  if (Number.isInteger(direct) && direct >= 400 && direct <= 599) return direct
  const match = String(err?.message || '').match(/\b([45]\d\d)\b/)
  return match ? Number(match[1]) : 0
}

/** A failed round for the turn log: which round, the HTTP status, and a short key-scrubbed reason (the provider's own when it gave one). */
export function describeRoundError(round, err) {
  const status = roundErrorStatus(err)
  return { round, ...(status ? { status } : {}), message: providerErrorDetail(err) || safeProviderNote(err) || 'model call failed' }
}

/** A string as is, anything else as JSON, nothing as ''. */
function asText(value) {
  if (typeof value === 'string') return value
  return value ? JSON.stringify(value) : ''
}

/** The provider's reason inside OpenRouter's error JSON body, or ''. */
function reasonInBody(body) {
  if (typeof body !== 'string') return ''
  try {
    const error = JSON.parse(body)?.error
    return asText(error?.metadata?.raw ?? error?.message)
  } catch {
    return ''
  }
}

/**
 * The provider's own reason for an error, when OpenRouter passed one on
 * (A6-629). "Provider returned error" alone says nothing, so the log and the
 * person get the provider's words instead of a guess.
 */
export function providerErrorDetail(err) {
  const raw = asText(err?.error?.metadata?.raw) || reasonInBody(err?.body)
  if (/^provider returned error$/i.test(raw.trim())) return ''
  return safeProviderNote(raw)
}

/** One line in the log for a failed round, with the provider's reason when it gave one. */
function logRoundFailure(round, err) {
  const detail = providerErrorDetail(err)
  console.error(`[AgentLoop] Round ${round} failed:`, roundErrorStatus(err) || '', err.message, detail ? `— provider: ${detail}` : '')
}

/** True when any message in the request carries an image part. */
export function requestHasImages(messages) {
  return (Array.isArray(messages) ? messages : []).some((m) => Array.isArray(m?.content)
    && m.content.some((part) => part?.type === 'image_url' || part?.type === 'image' || part?.type === 'input_image'))
}

/** The provider's reason is JSON or about its own schema limits: nothing a person can act on, so it stays in the log. */
function isTechnicalProviderDetail(detail) {
  return /^\s*[[{]/.test(detail) || /\b(?:schema|constraint)\b/i.test(detail)
}

/** The provider says the tool schemas of a forced round are too big for it to serve (Gemini: "too many states"). */
export function isSchemaTooComplexError(err) {
  return /too many states|constraint that has too many/i.test(`${err?.message || ''} ${providerErrorDetail(err)}`)
}

/**
 * What this turn had already done when a round failed, in the person's terms,
 * or '' when nothing had. toolsUsed holds only calls that worked.
 */
export function whatLandedNote(toolsUsed, turnActions) {
  const landed = []
  const memoryActions = (turnActions || []).filter((a) => a.name === 'memory' && a.success !== false && !a.result?.error)
  const saved = memoryActions.some((a) => a.args?.action === 'save')
  const forgot = memoryActions.some((a) => a.args?.action === 'forget' && a.result?.removed > 0)
  if (saved) landed.push('what I saved to memory is saved')
  if (forgot) landed.push('what I removed from memory is removed')
  if ((toolsUsed || []).some((name) => CANVAS_MUTATION_TOOLS.has(name))) landed.push('what landed on the board is still there')
  if (!landed.length) return ''
  const sentence = landed.join(' and ')
  return ` ${sentence[0].toUpperCase()}${sentence.slice(1)}.`
}

/** An HTTP 400: name pictures only when the request had some, pass on a plain-words reason, and say what landed before it. */
function badRequestMessage(err, options) {
  const found = providerErrorDetail(err)
  const detail = isTechnicalProviderDetail(found) ? '' : found
  let why = ' It gave no reason.'
  if (detail) why = ` It said: ${detail}`
  else if (found) why = ' Its reason is technical; it is in the log.'
  else if (options?.hadImages) why = ' The pictures may have been too many, too large, or in a format it cannot read.'
  return `(The model provider rejected that request (HTTP 400).${why}${options?.landed ? '' : ' What landed on the board is still there.'})`
}

/** The key ran out of credits or hit its monthly or spending limit. */
function isKeyCreditLimitError(status, name, msg) {
  return (
    status === 402
    || name === 'PaymentRequiredResponseError'
    || /\b402\b/.test(msg)
    || msg.includes('payment required')
    || msg.includes('insufficient credit')
    || msg.includes('monthly limit')
    || msg.includes('can afford')
    || msg.includes('more credits')
    || msg.includes('credit balance')
    || msg.includes('key limit')
    || msg.includes("key's limit")
    || msg.includes('spending limit')
  )
}

/** The provider did not accept the key. */
function isRejectedKeyError(status, name, msg) {
  return (
    status === 401
    || name === 'UnauthorizedResponseError'
    || msg.includes('user not found')
    || msg.includes('invalid api key')
    || msg.includes('invalid key')
    || msg.includes('no auth credential')
    || msg.includes('no authentication')
    || msg.includes('missing authentication')
    || msg.includes('authentication required')
    || /\bunauthorized\b/.test(msg)
  )
}

/** The model call ran out of time. */
function isModelTimeoutError(msg) {
  return msg.includes('timed out') || msg.includes('timeout')
}

/** The model is rate-limited. */
function isRateLimitError(msg) {
  return msg.includes('rate limit') || msg.includes('429') || msg.includes('too many requests')
}

/** The request was bigger than the model accepts. */
function isRequestTooLargeError(msg) {
  return (
    msg.includes('too large')
    || msg.includes('payload')
    || msg.includes('context length')
    || msg.includes('maximum context')
    || msg.includes('token limit')
    || msg.includes('request too long')
  )
}

/** The model could not be reached over the network. */
function isModelUnreachableError(msg) {
  return (
    msg.includes('network')
    || msg.includes('fetch failed')
    || msg.includes('econnrefused')
    || msg.includes('enotfound')
    || msg.includes('503')
    || msg.includes('502')
    || msg.includes('could not reach')
  )
}

/** The chosen model does not exist or has no endpoint. */
function isModelUnavailableError(status, name, msg) {
  return (
    status === 404
    || name === 'NotFoundResponseError'
    || msg.includes('not a valid model')
    || msg.includes('is not a valid model id')
    || msg.includes('no endpoints found')
    || msg.includes('model not found')
    || msg.includes('unknown model')
    || msg.includes('model unavailable')
    || msg.includes('model is not available')
    || msg.includes('no such model')
  )
}

/** What Em says when the chosen model is unavailable, naming a 404 when there was one. */
function modelUnavailableMessage(status, msg) {
  const http = status === 404 || /\b404\b/.test(msg) ? ' The endpoint returned 404.' : ''
  return `(That model is unavailable.${http} Leave Preferred model empty in Settings → Em, or pick another model, then try again.)`
}

/** The provider turned the request down as a bad request. */
function isProviderRejectedRequestError(msg) {
  return (
    /\b400\b/.test(msg)
    || msg.includes('provider returned error')
    || msg.includes('bad request')
  )
}

/** What Em says for an error no other case names: the provider's own words when they are safe to show. */
function unnamedRoundErrorMessage(err) {
  const note = safeProviderNote(err)
  if (note) return `(I ran into an issue processing that request: ${note})`
  return '(I ran into an issue processing that request. Please try again.)'
}

function roundErrorText(err, options) {
  const msg = String(err?.message || err || '').toLowerCase()
  const status = roundErrorStatus(err)
  const name = String(err?.name || '')
  // OpenRouter's SDK puts the HTTP status on the error and a short sentence
  // in the message ("User not found."), so the status has to count too.
  if (isKeyCreditLimitError(status, name, msg)) {
    return MODEL_BLOCKED_NOTES.keyCredits
  }
  if (isRejectedKeyError(status, name, msg)) {
    return MODEL_BLOCKED_NOTES.keyRejected
  }
  if (isModelTimeoutError(msg)) {
    return '(I ran into an issue — the model call timed out. Let me try again if you repeat your request.)'
  }
  if (isRateLimitError(msg)) {
    return MODEL_BLOCKED_NOTES.rateLimited
  }
  if (isRequestTooLargeError(msg)) {
    return '(I ran into an issue — the request was too large. Try a shorter message or select a smaller area of the canvas.)'
  }
  if (isModelUnreachableError(msg)) {
    return MODEL_BLOCKED_NOTES.unreachable
  }
  if (isModelUnavailableError(status, name, msg)) {
    return modelUnavailableMessage(status, msg)
  }
  if (isProviderRejectedRequestError(msg)) {
    return badRequestMessage(err, options)
  }
  return unnamedRoundErrorMessage(err)
}

/** What Em tells the person about a failed round: why, then what already landed. */
function formatRoundErrorMessage(err, options) {
  const text = roundErrorText(err, options)
  return options?.landed ? text.replace(/\)$/, `${options.landed})`) : text
}

function safeProviderNote(err) {
  const safe = String(err?.message || err || '')
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, '[key]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [key]')
    .replace(/\s+/g, ' ')
    .trim()
  if (safe.length < 8) return ''
  return safe.length > 160 ? `${safe.slice(0, 159).trimEnd()}…` : safe
}

/**
 * Neutral opener — the intent classifier is a hint, so the initial progress
 * line must not commit to an action the model may rightly decline (announcing
 * "I'll make the requested change" on a misread turned misroutes into visible
 * promises). Only the user-explicit clarify-only cap gets a specific opener.
 */
function initialProgressText(mode) {
  if (mode === 'clarify_only') return 'Got it — I’ll ask a few clarifying questions first.'
  return 'Looking at your message and the canvas.'
}

function progressHeartbeatText(mutatedThisTurn, elapsedSec, afterNod = false) {
  if (afterNod && !mutatedThisTurn) {
    return `Still on it (${elapsedSec}s).`
  }
  if (mutatedThisTurn) {
    return `Still working — applying the canvas update (${elapsedSec}s).`
  }
  return `Still thinking through the response (${elapsedSec}s).`
}

function retryProgressText(retryCount) {
  return `No canvas edit came back yet — tightening the tool request and trying again (${retryCount}/${MAX_NO_TOOL_MUTATION_RETRIES}).`
}

function withIntentInstruction(messages, instruction) {
  if (!instruction) return messages
  const firstNonSystem = messages.findIndex((message) => message?.role !== 'system')
  const insertAt = firstNonSystem === -1 ? messages.length : firstNonSystem
  return [
    ...messages.slice(0, insertAt),
    { role: 'system', content: instruction },
    ...messages.slice(insertAt),
  ]
}

function hasCanvasMutationTool(tools) {
  return (tools || []).some((tool) => {
    return isCanvasMutationTool(tool)
  })
}

function hasUsedCanvasMutationTool(toolsUsed) {
  return (toolsUsed || []).some((name) => CANVAS_MUTATION_TOOLS.has(name))
}

/**
 * Prompt-side inventory grounding for presence claims.
 * Live selection grounds deictic "this/it" claims. A complete scene index does
 * NOT — the model can still invent a briefing-named artifact that is absent
 * from an otherwise complete index (A6-289). Title matching stays out of scope.
 */
function hasPromptSceneInventoryGrounding(selectionContext, _sceneContext) {
  return Number(selectionContext?.count) > 0
}

/** observe_canvas returned no artifacts (empty board / empty result). */
function observeResultLooksEmpty(result) {
  if (!result || typeof result !== 'object' || result.error || result.repeat) return true
  if (typeof result.shapeCount === 'number') return result.shapeCount === 0
  if (Array.isArray(result.shapes)) return result.shapes.length === 0
  return false
}

/** The first eight font or slot recommendations of a canvas program result, trimmed to four fields each. */
function programRecommendationsForModel(result) {
  return Array.isArray(result.recommendations)
    ? result.recommendations.slice(0, 8).map(item => ({
        slotId: item.slotId,
        role: item.role,
        reason: item.reason,
        recommendations: item.recommendations,
      }))
    : []
}

/** The first eight planned anchors of a canvas program result, or undefined when there is no list. */
function programPlannedAnchorsForModel(result) {
  return Array.isArray(result.plannedAnchors)
    ? result.plannedAnchors.slice(0, 8).map(anchor => ({
        label: anchor.label,
        source: anchor.source,
        side: anchor.side,
        requested: anchor.requested,
        placementQuality: anchor.placement?.quality,
      }))
    : undefined
}

/** The note-group review of a canvas program result as six plain fields, or undefined when there is none. */
function programNoteGroupReviewForModel(result) {
  return result.noteGroupReview
    ? {
        ok: result.noteGroupReview.ok,
        blocksUnqualifiedDone: Boolean(result.noteGroupReview.blocksUnqualifiedDone),
        requiresQualifiedClaim: Boolean(result.noteGroupReview.requiresQualifiedClaim),
        geometryOk: result.noteGroupReview.geometry?.ok,
        visualStatus: result.noteGroupReview.visual?.status,
        framed: Boolean(result.noteGroupReview.framed?.framed),
      }
    : undefined
}

/** What the model keeps of an execute_canvas_program result: counts, short lists and the review. */
function canvasProgramResultForModel(result) {
  return {
    ...(result.landed !== undefined ? { landed: result.landed } : {}),
    ...(result.reason ? { reason: result.reason } : {}),
    confirmed: Boolean(result.confirmed),
    mode: result.mode,
    transactionId: result.transactionId,
    requested: result.requested ?? 0,
    planned: result.planned ?? 0,
    applied: result.applied ?? 0,
    confirmedCount: result.confirmedCount ?? 0,
    failed: result.failed ?? 0,
    createdCount: Array.isArray(result.createdIds) ? result.createdIds.length : 0,
    summary: result.summary,
    warnings: Array.isArray(result.warnings) ? result.warnings.slice(0, 5) : [],
    recommendations: programRecommendationsForModel(result),
    errors: Array.isArray(result.errors) ? result.errors.slice(0, 5) : [],
    undo: result.undo ? { available: Boolean(result.undo.available), transactionId: result.undo.transactionId } : undefined,
    plannedAnchors: programPlannedAnchorsForModel(result),
    noteGroupReview: programNoteGroupReviewForModel(result),
  }
}

/** What the model keeps of any other tool result: the outcome fields it set, or { ok: true }. */
function toolResultOutcomeFields(result) {
  const summary = {}
  for (const key of ['landed', 'reason', 'confirmed', 'success', 'error', 'operation', 'count', 'createdCount', 'deleted', 'updated', 'id']) {
    if (result[key] !== undefined) summary[key] = result[key]
  }
  return Object.keys(summary).length ? summary : { ok: true }
}

function sanitizeToolResult(name, result) {
  if (!result || typeof result !== 'object') {
    return { value: result }
  }

  if (name === 'execute_canvas_program') {
    return canvasProgramResultForModel(result)
  }

  return toolResultOutcomeFields(result)
}

class TurnStoppedError extends Error {
  constructor() {
    super('Stopped by the person.')
    this.name = 'TurnStoppedError'
  }
}

/** Settle with the promise, or reject as soon as the turn's signal aborts. */
function raceAbort(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(new TurnStoppedError())
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new TurnStoppedError())
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve(promise).then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value) },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error) },
    )
  })
}

/**
 * One model round. A forced round (tool_choice required) makes the provider
 * build a decoder from the tool schemas, and Gemini refuses a list it finds too
 * large. That is no reason to fail the turn: send the same round unforced, the
 * correction message is already in it.
 */
function askModel(llm, params) {
  const first = llm(params)
  // Only a forced round can hit this, and an unforced one is handed back as it is.
  if (!params.toolChoice) return first
  return Promise.resolve(first).catch((err) => {
    if (!isSchemaTooComplexError(err)) throw err
    console.warn('[AgentLoop] The provider could not serve the forced tool round; sending it as a normal round')
    return llm({ ...params, toolChoice: undefined })
  })
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    ),
  ])
}

/*
 * Counting the corrections. A correction is any place where the runtime steps
 * into a turn: it sends Em's reply back, forces a round, rewrites or replaces
 * her reply, adds a note for her, calls a tool itself, hands back a note in
 * place of a tool's result, or ends the turn. The step that does it calls
 * noteCorrection with its name, at the point where it takes effect. The counts
 * leave in the turn's result (`corrections`) and go to the turn journal.
 * Nothing in the turn reads them: they measure the loop, they do not steer it.
 */

/** Every correction the loop counts, in the order a turn can meet them. */
export const CORRECTION_NAMES = Object.freeze([
  // Before round 1: tool calls the runtime makes itself.
  'skill_preload',
  // Which tools a round may use.
  'external_evidence_round_forced',
  'workspace_evidence_round_forced',
  // A reply with no tool calls.
  'missed_skill_send_back',
  'claim_rewrite_asked',
  'board_change_round_forced',
  'claim_rewrite_asked_after_forced_rounds',
  'em_rewrite_published',
  'rewrite_fallback_published',
  'board_change_fail_closed',
  'completion_claim_replaced',
  'presence_look_forced',
  'presence_claim_replaced',
  'outcome_critic_send_back',
  'streamed_text_kept_as_preamble',
  // After a round's tool calls.
  'repeat_look_note',
  'chromium_missing_stop',
  'board_check_line',
  'outside_source_note',
  'earlier_work_note',
  'tool_recovery_note',
  'observe_spin_stop',
  'canvas_read_spin_stop',
  // The end of the turn.
  'round_limit_reached',
  'spent_opening_dropped',
])

/** Count one correction on the turn. */
export function noteCorrection(turn, name) {
  turn.corrections[name] = (turn.corrections[name] || 0) + 1
}

/** A step that may add a note for Em just ran: count it when the conversation grew. */
function noteCorrectionIfNoteAdded(turn, name, messages, lengthBefore) {
  if (messages.length > lengthBefore) noteCorrection(turn, name)
}

/** Em asked for a look she already had and got the repeat note in place of a fresh read: count each. */
function noteRepeatLooks(turn, executedToolResults) {
  for (const { tc, result, blocked } of executedToolResults) {
    if (!blocked && tc.name === 'observe_canvas' && result?.repeat === true) noteCorrection(turn, 'repeat_look_note')
  }
}

/**
 * The steps below handle one case each of a model reply that has NO tool
 * calls. runAgentLoop calls correctNoToolCallReply once per such reply. `turn`
 * is the turn's shared state (the object of that name in runAgentLoop); `ctx`
 * is what the turn knows when the reply arrives and is only read, apart from
 * `messages` and `looksHad`, which the corrections add to and clear.
 */

/** What a no-tool-call step tells runAgentLoop to do next: the reply went back to the model, so run another round. */
const ANOTHER_ROUND = 1
/** The turn ends here with what is in turn.finalContent. */
const END_TURN = 2

/**
 * The reply's text already streamed to the person and the round is being sent
 * back for a correction: keep that text as the turn's preamble.
 */
function keepStreamedTextAsPreamble(turn, response) {
  // Round-1 text streams live now. If this round is recycled into a
  // corrective retry, the user has already seen the text — keep it as the
  // turn's preamble so the done payload matches the visible transcript
  // ("I'll add them now" reads honestly once the forced round does the work).
  if (response.streamed && !turn.emittedPreamble && response.content?.trim()) {
    noteCorrection(turn, 'streamed_text_kept_as_preamble')
    turn.emittedPreamble = true
    turn.modelAuthoredCheckIn = true
    turn.finalContent = response.content.trim()
  }
}

/**
 * Em was asked to rewrite a completion claim and this reply is the rewrite:
 * publish it, or a fallback when she wrote nothing.
 */
function publishEmRewriteOrFallback(turn, ctx) {
  const { response, sseWriter } = ctx
  // After a look-again, Em's rewrite wins over the regex. Empty rewrite
  // keeps leftover analysis from the first pass, or the stock ask if none.
  const rewrite = String(response.content || '').trim()
  if (rewrite) {
    noteCorrection(turn, 'em_rewrite_published')
    turn.finalContent = response.content
    console.warn('[AgentLoop] Trusting Em rewrite over completion-claim regex')
    sseWriter?.write({ type: 'content_set', content: response.content })
    return
  }
  const leftover = String(turn.finalContent || '').trim()
  const message = leftover && !claimsCompletedCanvasMutation(leftover)
    ? leftover
    : UNGROUNDED_COMPLETION_MESSAGE
  noteCorrection(turn, 'rewrite_fallback_published')
  turn.finalContent = message
  console.warn('[AgentLoop] Empty Em rewrite after completion-claim check; using fallback')
  sseWriter?.write({ type: 'content_set', content: message })
}

/**
 * The request matches a skill Em did not load: send the reply back and force
 * a load_skill round. Returns true when it did.
 */
function sendBackForMissedSkill(turn, ctx) {
  const { response, messages, sseWriter, activeTools, latestUserText, toolsUsed, hardNoMutationTools, routingSkills } = ctx
  // Soft load_skill enforcement (UXR A6-217) — prefer this over the
  // no-tool mutation retry. Mutation-classified skill prompts often
  // phantom-complete ("Done — arranged…"), which used to arm the
  // mutation correction first and never mention load_skill — so the
  // skill body (data-first / honesty rules) still never bound.
  const missedSkill = shouldRetryLoadSkill({
    userText: latestUserText,
    toolsUsed,
    hardNoMutationTools,
    skills: routingSkills || undefined,
  })
  const hasLoadSkillTool = activeTools.some((tool) => toolName(tool) === 'load_skill')
  if (
    missedSkill &&
    hasLoadSkillTool &&
    turn.noLoadSkillRetries < MAX_NO_LOAD_SKILL_RETRIES
  ) {
    turn.noLoadSkillRetries++
    noteCorrection(turn, 'missed_skill_send_back')
    turn.skillNudged = true
    turn.forceToolChoiceNextRound = true
    turn.forcedToolScope = 'skill'
    sseWriter?.write({
      type: 'thinking',
      text: `Loading skill ${missedSkill.skillId}…`,
      state: 'working',
    })
    console.warn(
      `[AgentLoop] Skill match ${missedSkill.skillId} (${missedSkill.reason}) without load_skill; retrying (${turn.noLoadSkillRetries}/${MAX_NO_LOAD_SKILL_RETRIES})`
    )
    keepStreamedTextAsPreamble(turn, response)
    messages.push({
      role: 'assistant',
      content: response.content || null,
    })
    messages.push({
      role: 'user',
      content: [
        `System correction: the user's request matches the markdown skill \`${missedSkill.skillId}\`.`,
        `Call load_skill with skill_id "${missedSkill.skillId}" before answering or mutating.`,
        'Do not improvise the playbook from training data — read the skill instructions first.',
      ].join('\n'),
    })
    return true
  }
  return false
}

/** The reply says board work is done, and no board-change tool ran this turn. */
function claimsCompletionWithoutBoardChange(ctx) {
  const { response, hardNoMutationTools, activeTools, toolsUsed } = ctx
  const claimedCompletionWithoutMutation =
    !hardNoMutationTools &&
    hasCanvasMutationTool(activeTools) &&
    !hasUsedCanvasMutationTool(toolsUsed) &&
    claimsCompletedCanvasMutation(response.content)
  return claimedCompletionWithoutMutation
}

/** The reply says something is on the board, and nothing this turn shows it. */
function claimsPresenceWithoutGrounding(ctx) {
  const { response, hardNoMutationTools, toolsUsed, selectionContext, sceneContext, inventoryReadGrounded } = ctx
  // Presence claims ("still there", "confirmed on the board") invent inventory
  // from chat/Portrait unless this turn has live grounding (A6-289):
  // selection, mutation, or a successful canvas read that is not an empty
  // observe_canvas. summaryComplete alone is insufficient (typical boards).
  const claimedPresenceWithoutGrounding =
    !hardNoMutationTools &&
    !hasUsedCanvasMutationTool(toolsUsed) &&
    !hasPromptSceneInventoryGrounding(selectionContext, sceneContext) &&
    !inventoryReadGrounded &&
    claimsCanvasArtifactPresence(response.content)
  return claimedPresenceWithoutGrounding
}

const MEMORY_REQUEST_RE = /\b(memory|memories|remember|forget|codename|preference|preferences|profile|about me|my name|my role|my team)\b/i
const EXPLICIT_BOARD_TARGET_RE = /\b(board|canvas|card|cards|sticky|stickies|shape|shapes|note|notes|diagram|diagrams|map|maps|mind[- ]?map|frame|frames|document|documents|doc|docs|image|images|arrow|arrows|connector|connectors|layout|column|columns|grid|timeline|matrix|flowchart|chart)\b/i

/** True when a turn already used `memory` without mutating the board on a memory-only ask. */
function isMemoryTurnGrounded(userText, toolsUsed) {
  const text = String(userText || '')
  return toolsUsed.includes('memory')
    && !hasUsedCanvasMutationTool(toolsUsed)
    && MEMORY_REQUEST_RE.test(text)
    && !EXPLICIT_BOARD_TARGET_RE.test(text)
}

// Tools that save a playbook for later. Board words in a reply that follows one
// describe what the playbook will do next time, not a change owed now.
const PLAYBOOK_SAVE_TOOLS = ['save_custom_skill']

/** True when this turn saved a playbook and has not changed the board. */
function isPlaybookSaveTurn(toolsUsed) {
  return PLAYBOOK_SAVE_TOOLS.some((name) => toolsUsed.includes(name))
    && !hasUsedCanvasMutationTool(toolsUsed)
}

/**
 * Jev read the turn as not about the board: decide what that switches off,
 * and count the round when it held back a forced board change.
 */
function readBoardQuiet(turn, ctx, claimedCompletionWithoutMutation) {
  const { response, jevShadowHandle, keywordBoardIntent, jevArm, latestUserText, toolsUsed, allowCanvasMutationTools, canvasIntent, boardRequested } = ctx
  // Act/repair: force a tool retry when the model promises or claims work.
  // Confirmation turns only enter this path on a concrete completion claim
  // (not empty/plan text) so soft "yes" follow-ups still ask instead of stall.
  // Alignment asks ("what do you think?", "should we X or Y?") must
  // stay in talk: "I'm going to look" is thinking, not a place() promise.
  // A personal or conversational turn (Jev board=none, confident, and no
  // keyword board request) stays in talk too: "I'll make a note of your
  // role" means remember, not create_shape.
  // Completion claims on such a turn are rewritten, never turned into a
  // forced board edit; after a same-turn memory write, "I've made a note
  // of that" is true and stands.
  const boardQuiet = jevBoardQuiet(jevShadowHandle.peek(), keywordBoardIntent)
  const boardQuietApplies = jevArm === 'assist' && boardQuiet
  const memoryGrounded = isMemoryTurnGrounded(latestUserText, toolsUsed)
  const skipForwardPromiseForce = isAlignmentSeekingTurn(latestUserText)
    || boardQuietApplies
    || memoryGrounded
  const claimGroundedInMemory = memoryGrounded
    || (boardQuietApplies && toolsUsed.includes('memory'))
  if (
    boardQuiet &&
    allowCanvasMutationTools &&
    (
      (canvasIntent !== 'confirmation' && indicatesUnfulfilledCanvasIntent(response.content, { boardRequested })) ||
      claimedCompletionWithoutMutation
    )
  ) {
    turn.jevBoardHeld++
    console.log(`[JevPreflight] board=none held a board tool force arm=${jevArm}`)
  }
  return { boardQuietApplies, skipForwardPromiseForce, claimGroundedInMemory }
}

/** The reply promises or claims a board change that still has to be made with a tool. */
function replyStillNeedsBoardChange(ctx, claims) {
  const { response, allowCanvasMutationTools, activeTools, toolsUsed, boardRequested } = ctx
  const { claimedCompletionWithoutMutation, boardQuietApplies, skipForwardPromiseForce, claimGroundedInMemory } = claims
  if (claimGroundedInMemory) return false
  // A saved playbook is the work asked for: the reply's talk of columns or notes is
  // what it will do next time. Forcing a board change here rebuilt the board and
  // removed the person's note (Em race, 30 Nov, skill-playbook). A claim of board
  // work is still rewritten, never made true by force.
  if (isPlaybookSaveTurn(toolsUsed)) return false
  const stillNeedsCanvasMutation =
    allowCanvasMutationTools &&
    hasCanvasMutationTool(activeTools) &&
    !hasUsedCanvasMutationTool(toolsUsed) &&
    (
      (!skipForwardPromiseForce && indicatesUnfulfilledCanvasIntent(response.content, { boardRequested })) ||
      (claimedCompletionWithoutMutation && !boardQuietApplies)
    )
  return stillNeedsCanvasMutation
}

/** Read what the reply claims about the board, in the order the loop always has. */
function readNoToolCallClaims(turn, ctx) {
  const claimedCompletionWithoutMutation = claimsCompletionWithoutBoardChange(ctx)
  const claimedPresenceWithoutGrounding = claimsPresenceWithoutGrounding(ctx)
  const claims = {
    claimedCompletionWithoutMutation,
    claimedPresenceWithoutGrounding,
    ...readBoardQuiet(turn, ctx, claimedCompletionWithoutMutation),
  }
  claims.stillNeedsCanvasMutation = replyStillNeedsBoardChange(ctx, claims)
  return claims
}

/**
 * A completion claim on a turn that cannot be forced into a board change:
 * strip the claim and ask Em to rewrite. Returns true when it did.
 */
function askEmToRewriteUngroundedClaim(turn, ctx, claims) {
  const { response, messages, sseWriter } = ctx
  const { claimedCompletionWithoutMutation, claimGroundedInMemory, stillNeedsCanvasMutation } = claims
  // Open turns (and leftover phantom claims that cannot force a mutation)
  // must not leave a Done-line that invents board work. A regex mismatch
  // is not a user-facing sentence — loop back to Em to rewrite.
  if (
    claimedCompletionWithoutMutation &&
    !claimGroundedInMemory &&
    !stillNeedsCanvasMutation &&
    turn.noCompletionRewriteRetries < MAX_NO_COMPLETION_REWRITE_RETRIES
  ) {
    turn.noCompletionRewriteRetries++
    noteCorrection(turn, 'claim_rewrite_asked')
    turn.forceToolChoiceNextRound = false
    const leftover = stripCompletedMutationClaimSentences(response.content)
    turn.finalContent = leftover
    turn.emittedPreamble = true
    sseWriter?.write({ type: 'content_set', content: leftover })
    sseWriter?.write({
      type: 'thinking',
      text: 'Making sure that matches the board…',
      state: 'working',
    })
    console.warn(`[AgentLoop] Ungrounded completion claim; asking Em to rewrite (${turn.noCompletionRewriteRetries}/${MAX_NO_COMPLETION_REWRITE_RETRIES})`)
    messages.push({
      role: 'assistant',
      content: response.content || null,
    })
    messages.push({
      role: 'user',
      content: completionRewriteInstruction(),
    })
    return true
  }
  return false
}

/**
 * The reply promised or claimed a board change and retries are left: send it
 * back and force a round that must call a board-change tool. Returns true when it did.
 */
function forceBoardChangeRound(turn, ctx, claims) {
  const { response, messages, sseWriter, activeTools, canActFromPromptScene, changeToolsHint } = ctx
  const { stillNeedsCanvasMutation } = claims
  if (
    stillNeedsCanvasMutation &&
    turn.noToolMutationRetries < MAX_NO_TOOL_MUTATION_RETRIES &&
    activeTools.length > 0
  ) {
    turn.noToolMutationRetries++
    noteCorrection(turn, 'board_change_round_forced')
    turn.forceToolChoiceNextRound = true
    turn.forcedToolScope = 'mutation'
    sseWriter?.write({
      type: 'thinking',
      text: retryProgressText(turn.noToolMutationRetries),
      state: 'working',
    })
    console.warn(`[AgentLoop] No tool calls for explicit canvas mutation; retrying with required tool choice (${turn.noToolMutationRetries}/${MAX_NO_TOOL_MUTATION_RETRIES})`)
    keepStreamedTextAsPreamble(turn, response)
    messages.push({
      role: 'assistant',
      content: response.content || null,
    })
    messages.push({
      role: 'user',
      content: [
        'System correction: your previous reply promised or described a canvas change but did not call any tools.',
        'Only canvas tool calls change the board.',
        canActFromPromptScene
          ? `The current scene is already in your context. Call a mutation tool now (${changeToolsHint('update_shape, create_shape, edit_shape_content, execute_canvas_program, etc.')}). Do not call observe_canvas first.`
          : 'Use the scene already in context and call a mutation tool now. Only call observe_canvas after a mutation fails or if the prompt scene was truncated.',
        'Do not narrate the plan. Do not claim completion until a mutation tool has returned.',
      ].join('\n'),
    })
    return true
  }
  return false
}

/**
 * The board change is still owed and the forced rounds are used up: ask for
 * one rewrite of a claim, publish that rewrite, or say the change was not made.
 */
function closeUnmadeBoardChange(turn, ctx, claims) {
  const { response, messages, sseWriter } = ctx
  const { claimedCompletionWithoutMutation } = claims
  if (
    claimedCompletionWithoutMutation &&
    turn.noCompletionRewriteRetries < MAX_NO_COMPLETION_REWRITE_RETRIES
  ) {
    turn.noCompletionRewriteRetries++
    noteCorrection(turn, 'claim_rewrite_asked_after_forced_rounds')
    turn.forceToolChoiceNextRound = false
    const leftover = stripCompletedMutationClaimSentences(response.content)
    turn.finalContent = leftover
    turn.emittedPreamble = true
    sseWriter?.write({ type: 'content_set', content: leftover })
    sseWriter?.write({
      type: 'thinking',
      text: 'Making sure that matches the board…',
      state: 'working',
    })
    console.warn(`[AgentLoop] Mutation retries exhausted; asking Em to rewrite (${turn.noCompletionRewriteRetries}/${MAX_NO_COMPLETION_REWRITE_RETRIES})`)
    messages.push({
      role: 'assistant',
      content: response.content || null,
    })
    messages.push({
      role: 'user',
      content: completionRewriteInstruction(),
    })
    return ANOTHER_ROUND
  }
  if (claimedCompletionWithoutMutation) {
    publishEmRewriteOrFallback(turn, ctx)
    return END_TURN
  }
  const message = "I couldn't complete that canvas change because no canvas tool call was produced. Please try again."
  noteCorrection(turn, 'board_change_fail_closed')
  turn.finalContent = turn.finalContent ? `${turn.finalContent}\n\n${message}` : message
  console.warn('[AgentLoop] Failed closed: explicit canvas mutation produced no mutation tool calls after retries')
  sseWriter?.write({ type: 'content', content: `\n\n${message}` })
  return END_TURN
}

/**
 * Nothing is owed to the board, and the reply is a rewrite or still holds an
 * ungrounded completion claim: publish the rewrite or replace the claim.
 * Returns true when the turn ends here.
 */
function endOnCompletionClaim(turn, ctx, claims) {
  const { response, sseWriter } = ctx
  const { claimedCompletionWithoutMutation, claimGroundedInMemory } = claims
  // Regex is a look-again trigger, not a veto. After Em rewrites,
  // that text wins even if the completion-claim pattern still matches.
  if (turn.noCompletionRewriteRetries > 0) {
    publishEmRewriteOrFallback(turn, ctx)
    return true
  }

  if (claimedCompletionWithoutMutation && !claimGroundedInMemory) {
    const message = resolveUngroundedCompletionReply(response.content)
    noteCorrection(turn, 'completion_claim_replaced')
    turn.finalContent = message
    console.warn('[AgentLoop] Replaced an ungrounded completion claim with no rewrite budget')
    sseWriter?.write({ type: 'content_set', content: message })
    return true
  }
  return false
}

/**
 * The reply says something is on the board without a look this turn: force a
 * fresh read while a retry is left, otherwise replace the claim.
 */
function correctUngroundedPresenceClaim(turn, ctx) {
  const { response, messages, sseWriter, activeTools, suppressObserveCanvas, looksHad } = ctx
  const observeAvailable = activeTools.some((tool) => toolName(tool) === 'observe_canvas')
    && !suppressObserveCanvas
  if (
    observeAvailable &&
    turn.noPresenceGroundingRetries < MAX_NO_PRESENCE_GROUNDING_RETRIES
  ) {
    turn.noPresenceGroundingRetries++
    noteCorrection(turn, 'presence_look_forced')
    // The prompt's scene does not ground a presence claim: the fresh read must run.
    looksHad.delete('board')
    turn.forceToolChoiceNextRound = true
    turn.forcedToolScope = 'read'
    sseWriter?.write({
      type: 'thinking',
      text: 'Checking the board…',
      state: 'working',
    })
    console.warn(`[AgentLoop] Ungrounded presence claim; retrying with observe_canvas (${turn.noPresenceGroundingRetries}/${MAX_NO_PRESENCE_GROUNDING_RETRIES})`)
    keepStreamedTextAsPreamble(turn, response)
    messages.push({
      role: 'assistant',
      content: response.content || null,
    })
    messages.push({
      role: 'user',
      content: [
        'System correction: your previous reply asserted an artifact is on the board without verifying the live scene.',
        'Chat history and Portrait are not proof of current inventory.',
        'Call observe_canvas now. Only claim an artifact is present after the live scene (or this turn\'s create/edit tool result) confirms it.',
        'If it is missing, say so plainly — do not invent inventory to match the conversation.',
      ].join('\n'),
    })
    return ANOTHER_ROUND
  }
  noteCorrection(turn, 'presence_claim_replaced')
  turn.finalContent = UNGROUNDED_PRESENCE_MESSAGE
  console.warn('[AgentLoop] Replaced an ungrounded artifact presence claim')
  sseWriter?.write({ type: 'content_set', content: UNGROUNDED_PRESENCE_MESSAGE })
  return END_TURN
}

/**
 * A reply with no tool calls: run the corrections in order. Returns
 * ANOTHER_ROUND when the reply went back to the model, END_TURN when the turn
 * ends here, and null when no correction applied.
 */
function correctNoToolCallReply(turn, ctx) {
  if (sendBackForMissedSkill(turn, ctx)) return ANOTHER_ROUND
  const claims = readNoToolCallClaims(turn, ctx)
  if (askEmToRewriteUngroundedClaim(turn, ctx, claims)) return ANOTHER_ROUND
  if (forceBoardChangeRound(turn, ctx, claims)) return ANOTHER_ROUND
  if (claims.stillNeedsCanvasMutation) return closeUnmadeBoardChange(turn, ctx, claims)
  if (endOnCompletionClaim(turn, ctx, claims)) return END_TURN
  if (claims.claimedPresenceWithoutGrounding) return correctUngroundedPresenceClaim(turn, ctx)
  return null
}

/** No correction applied: is the outcome critic still to be asked this turn? */
function outcomeCheckIsDue(turn, ctx) {
  const { outcomeCritic, stopRequested, round, maxRounds } = ctx
  return typeof outcomeCritic === 'function' && !turn.criticVerdict && !stopRequested() && round < maxRounds
}

/** The outcome critic said the result misses the ask: send the reply back for one more round. Returns true when it did. */
function sendBackOnOutcomeMiss(turn, ctx) {
  const { response, messages, sseWriter } = ctx
  if (turn.criticVerdict.fits === false) {
    noteCorrection(turn, 'outcome_critic_send_back')
    console.warn(`[AgentLoop] Outcome critic: wanted "${turn.criticVerdict.goal}", got "${turn.criticVerdict.produced}"; one more round`)
    sseWriter?.write({ type: 'thinking', text: 'Checking the result against your ask…', state: 'working' })
    keepStreamedTextAsPreamble(turn, response)
    messages.push({ role: 'assistant', content: response.content || null })
    messages.push({ role: 'user', content: criticCorrection(turn.criticVerdict) })
    return true
  }
  return false
}

/** The reply stands: it becomes the turn's answer. */
function acceptReplyAsAnswer(turn, ctx) {
  const { response, sseWriter } = ctx
  if (response.content) {
    const chunk = turn.finalContent ? `\n\n${response.content}` : response.content
    turn.finalContent += chunk
    if (!response.streamed) {
      sseWriter?.write({ type: 'content', content: chunk })
    }
  }
}

/*
 * The automatic tool calls before round 1: calls the runtime makes itself,
 * without the model asking. Each has a step that announces the call and a step
 * that records its result; the call itself, and its await, stay in runAgentLoop.
 * `ctx` is the object named beforeRoundOne in runAgentLoop.
 */

/** Which skill the request calls for before round 1, and whether this turn offers load_skill. */
function findSkillToPreload(ctx) {
  const { routingSkills, latestUserText, toolsUsed, hardNoMutationTools, activeTools } = ctx
  const initialSkillMatch = routingSkills
    ? selectSkillToLoad({
        userText: latestUserText,
        toolsUsed,
        hardNoMutationTools,
        skills: routingSkills,
      })
    : null
  const hasLoadSkillTool = activeTools.some((tool) => toolName(tool) === 'load_skill')
  return { initialSkillMatch, hasLoadSkillTool }
}

/** A skill is preloaded: say so and put the load_skill call in the conversation. Returns the call to run. */
function startPreloadedSkillCall(ctx, initialSkillMatch) {
  const { sseWriter, messages } = ctx
  const tc = {
    id: 'forced_load_skill_1',
    name: 'load_skill',
    arguments: { skill_id: initialSkillMatch.skillId },
  }
  sseWriter?.write({
    type: 'thinking',
    text: `Loading skill ${initialSkillMatch.skillId}…`,
    state: 'working',
  })
  console.log(
    `[AgentLoop] Preloading skill ${initialSkillMatch.skillId} (${initialSkillMatch.reason})`
  )

  messages.push({
    role: 'assistant',
    content: null,
    toolCalls: [{
      id: tc.id,
      type: 'function',
      function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
    }],
  })
  return tc
}

/** The preloaded load_skill call came back: add its companion tools, credit it when it worked, and record the result. */
function recordPreloadedSkillCall(turn, ctx, initialSkillMatch, tc, result) {
  const { injectCompanionTools, toolsUsed, noteSkillLoad, toolResultsLedger, sseWriter, messages } = ctx
  injectCompanionTools(result)
  // Only credit a successful preload: failed loads must not block soft retry
  // (toolsUsed) or inflate forcedSkillLoads telemetry.
  if (!result?.error) {
    toolsUsed.push(tc.name)
    turn.forcedSkillLoad = initialSkillMatch
    noteSkillLoad(initialSkillMatch.skillId, 'runtime')
  }
  toolResultsLedger.push({
    name: tc.name,
    success: !result?.error,
    result: sanitizeToolResult(tc.name, result),
  })
  sseWriter?.write({
    type: 'tool_invoked',
    name: tc.name,
    args: tc.arguments,
    result: typeof result === 'object' ? result : { value: result },
    success: !result?.error,
  })
  messages.push({
    role: 'tool',
    toolCallId: tc.id,
    content: JSON.stringify(result),
  })
}

/*
 * The read-spin guard, after a round's tool calls: Em keeps looking at the
 * board without changing it. The steps read what the round did, count it, and
 * at the limit take the look tools away and tell Em to act or answer. The
 * counts and flags are fields of `turn`. `ctx` is the object named readSpin
 * in runAgentLoop.
 */

/** What this round's tool calls did to the board: changed it, tried and failed, or only looked. */
function readRoundBoardActivity(executedToolResults) {
  // Loop guard: if the model keeps re-reading the canvas without ever mutating,
  // it is spinning (the scene is already in context). After a few such rounds,
  // pull observe_canvas and force it to act or give its final answer.
  const roundToolNames = executedToolResults.filter(item => !item.blocked).map(({ tc }) => tc.name)
  const roundMutated = roundToolNames.some((name) => CANVAS_MUTATION_TOOLS.has(name))
  const roundMutationFailed = roundMutated && executedToolResults
    .filter(({ tc }) => CANVAS_MUTATION_TOOLS.has(tc.name))
    .every(({ result }) => Boolean(result?.error))
  const roundObserved = roundToolNames.includes('observe_canvas')
  const roundReadCanvas = roundToolNames.some((name) => CANVAS_READ_TOOLS.has(name))
  const roundOnlyRepeatedLooks = executedToolResults
    .filter(({ tc, blocked }) => !blocked && tc.name === 'observe_canvas')
    .every(({ result }) => result?.repeat === true)
  return { roundMutated, roundMutationFailed, roundObserved, roundReadCanvas, roundOnlyRepeatedLooks }
}

/** A look right after a change landed checks that change. Returns whether this round was that check, and clears the pending check. */
function roundChecksLandedChange(turn, activity) {
  const { roundMutated, roundReadCanvas } = activity
  const checkingChange = turn.checkAfterChangePending && !roundMutated && roundReadCanvas
  // A round that only updates the plan (manage_task) keeps the check pending.
  if (roundMutated || roundReadCanvas) turn.checkAfterChangePending = false
  return checkingChange
}

/** Count this round toward the read-spin limits, or start the counts again when a change landed. */
function countRoundTowardReadSpin(turn, ctx, activity, checkingChange) {
  const { looksHad } = ctx
  const { roundMutated, roundMutationFailed, roundObserved, roundReadCanvas, roundOnlyRepeatedLooks } = activity
  if (roundMutated && !roundMutationFailed) {
    turn.consecutiveObserveRounds = 0
    turn.consecutiveCanvasReadRounds = 0
    turn.checkAfterChangePending = true
    looksHad.clear()
    turn.repeatLookRounds = 0
  } else if (checkingChange) {
    // One look after a change landed is verification. Counting it as a spin
    // pulled observe_canvas and told Em to answer, so a plan's "check the
    // layout" step could only end Blocked.
  } else if (roundMutationFailed && turn.suppressObserveCanvas) {
    // A failed mutation may need one fresh observe for recovery — do not leave
    // observe permanently suppressed after the anti-spin cap alone.
    turn.suppressObserveCanvas = false
    turn.consecutiveObserveRounds = 0
    console.warn('[AgentLoop] Mutation tool failed — restoring observe_canvas for recovery')
  } else if (roundObserved && roundOnlyRepeatedLooks) {
    // A new look (a page, items in full) is always allowed. A look Em
    // already had comes back as a note; asking again after that note is a spin.
    turn.repeatLookRounds += 1
    if (turn.repeatLookRounds > 1) turn.consecutiveObserveRounds += 1
  }
  if (!roundMutated && roundReadCanvas && !checkingChange) {
    turn.consecutiveCanvasReadRounds += 1
  }
}

/** Em called observe_canvas too many rounds in a row: take it away and tell her to act or answer. */
function stopObserveSpin(turn, ctx) {
  const { messages, changeToolsHint, thinHarness } = ctx
  if (!thinHarness && !turn.suppressObserveCanvas && turn.consecutiveObserveRounds >= MAX_OBSERVE_WITHOUT_MUTATION) {
    noteCorrection(turn, 'observe_spin_stop')
    turn.suppressObserveCanvas = true
    console.warn(`[AgentLoop] observe_canvas spun ${turn.consecutiveObserveRounds}× without a mutation — suppressing it and forcing progress`)
    messages.push({
      role: 'user',
      content: [
        'System correction: you have already observed the canvas this turn and the current scene is in your context.',
        `Stop calling observe_canvas. Either make the change now with a canvas tool (e.g. ${changeToolsHint('update_shape, edit_shape_content, create_shape')}) or give your final written response.`,
        'Do not narrate what you are about to do — act, or answer.',
      ].join('\n'),
    })
  }
}

/** Em read the board too many rounds in a row: take the read tools away and tell her to make the change or answer. */
function stopCanvasReadSpin(turn, ctx) {
  const { allowCanvasMutationTools, boardRequested, messages, changeToolsHint, thinHarness } = ctx
  if (!thinHarness && !turn.suppressCanvasReadTools && turn.consecutiveCanvasReadRounds >= MAX_CANVAS_READ_WITHOUT_MUTATION) {
    noteCorrection(turn, 'canvas_read_spin_stop')
    turn.suppressCanvasReadTools = true
    turn.suppressObserveCanvas = true
    // Tool availability is not a request to edit. Discussion and user updates
    // must be allowed to finish in text after exhausting the read budget.
    const forceRequestedMutation = allowCanvasMutationTools && boardRequested
    turn.forceToolChoiceNextRound = forceRequestedMutation
    turn.forcedToolScope = forceRequestedMutation ? 'mutation' : null
    console.warn(`[AgentLoop] canvas read tools spun ${turn.consecutiveCanvasReadRounds}× without a mutation — suppressing reads and forcing progress`)
    messages.push({
      role: 'user',
      content: [
        'System correction: you have already gathered enough canvas context this turn.',
        'Stop calling observe_canvas. Use the content you already read.',
        forceRequestedMutation
          ? `Make the requested canvas change now with a mutation tool such as ${changeToolsHint('execute_canvas_program, update_shape, edit_shape_content, create_shape, or transform_content')}.`
          : 'Give your final written response now.',
        'Do not narrate another plan. Act, or answer.',
      ].join('\n'),
    })
  }
}

/*
 * After a round's tool calls ran: a note the runtime adds to the
 * conversation before the next round. It reads the round's results and adds
 * at most one message for Em.
 */

/** Tools failed and named a bounded way to recover: tell Em which recovery each one allows, and how many tries. */
function tellEmHowToRecoverFailedTools(messages, executedToolResults) {
  const boundedRecoveries = executedToolResults
    .filter(({ blocked, result }) => !blocked && result?.recovery?.action)
    .map(({ tc, result }) => ({
      tool: tc.name,
      action: result.recovery.action,
      attempt: result.recovery.attempt,
      maxAttempts: result.recovery.maxAttempts,
      frameId: result.recovery.frameId,
      failedIds: result.failedIds || result.ids || (result.id ? [result.id] : []),
    }))
  if (boundedRecoveries.length) {
    const instructions = boundedRecoveries.map((item) => {
      const ids = item.failedIds.length ? ` Failed targets: ${item.failedIds.join(', ')}.` : ''
      if (item.action === 'edit_source_then_render') {
        return `- ${item.tool}: repair only the rejected computed source, then render it again (${item.attempt}/${item.maxAttempts}).${ids}`
      }
      if (item.action === 'retry_render') {
        return `- ${item.tool}: retry only the failed render once (${item.attempt}/${item.maxAttempts}).${ids}`
      }
      if (item.action === 'retry_capture') {
        return `- ${item.tool}: retry only the failed rendered capture once (${item.attempt}/${item.maxAttempts}).${ids}`
      }
      if (item.action === 'revise_layout') {
        const frame = item.frameId ? ` Revise the same frame (${item.frameId}) in place.` : ''
        return `- ${item.tool}: the rendered review requires another evidence-driven layout revision (${item.attempt}/${item.maxAttempts}).${frame}`
      }
      return `- ${item.tool}: recovery is exhausted; do not repeat the same call.${ids}`
    })
    messages.push({
      role: 'user',
      content: [
        'System recovery policy: handle this tool failure without asking the human to diagnose mechanics.',
        ...instructions,
        'Stay within the stated attempt budget. If recovery is exhausted, report exactly what was accepted versus verified and continue only with a genuinely different safe path.',
      ].join('\n'),
    })
  }
}

/** Em's reply has tool calls, and they are about to run: show the person one activity line for each. */
function showToolActivityLines(response, sseWriter) {
  for (const tc of response.toolCalls) {
    sseWriter?.write({
      type: 'thinking',
      text: toolActivityLine(tc.name, tc.arguments),
      state: 'working',
    })
  }
}

/*
 * Before each model round: which tools Em gets this round, and whether she
 * must call one. The first step takes away what the turn does not allow now;
 * the second narrows the round to the tools a forced round is for, and clears
 * the flags that asked for it. `ctx` is the object named roundSelection in
 * runAgentLoop.
 */

/** The tools this round may use: the turn's tools without the ones its gates and the read-spin limits take away. */
function toolsAllowedThisRound(turn, ctx) {
  const { hardNoMutationTools, activeTools } = ctx
  let roundTools = hardNoMutationTools ? activeTools.filter((tool) => !isCanvasSideEffectTool(tool)) : activeTools
  // observe_canvas stays on round 1 even when the prompt carries the whole
  // scene: it is her one way to read, and looksHad stops the re-read.
  if (turn.suppressObserveCanvas) {
    roundTools = roundTools.filter((tool) => toolName(tool) !== 'observe_canvas')
  }
  if (turn.suppressCanvasReadTools) {
    roundTools = roundTools.filter((tool) => !CANVAS_READ_TOOLS.has(toolName(tool)))
  }
  return roundTools
}

/** A forced round carries only the tools its reason needs. Returns the round's tools, whether Em must call one, and whether her text is held back. */
function narrowToForcedTools(turn, ctx, roundTools) {
  const { workspaceEvidenceReason } = ctx
  if (turn.forceToolChoiceNextRound && turn.forcedToolScope) {
    const scoped = roundTools.filter((tool) => FORCED_TOOL_SCOPES[turn.forcedToolScope].has(toolName(tool)))
    // No tool fits the reason: send a normal round rather than forcing
    // the full list, which Gemini rejects.
    if (scoped.length > 0) roundTools = scoped
    else turn.forceToolChoiceNextRound = false
  }
  turn.forcedToolScope = null
  const forcingExternalResearch = turn.forceExternalResearchNextRound
  if (forcingExternalResearch) {
    noteCorrection(turn, 'external_evidence_round_forced')
    roundTools = roundTools.filter(tool => EXTERNAL_EVIDENCE_TOOLS.has(toolName(tool)))
  }
  const forcingWorkspaceEvidence = turn.forceWorkspaceEvidenceNextRound
  if (forcingWorkspaceEvidence) {
    noteCorrection(turn, 'workspace_evidence_round_forced')
    roundTools = roundTools.filter(tool => WORKSPACE_EVIDENCE_TOOLS.has(toolName(tool)))
    if (
      workspaceEvidenceReason === 'prior-conversation'
      && roundTools.some(tool => toolName(tool) === CONVERSATION_EVIDENCE_TOOL)
    ) {
      roundTools = roundTools.filter(tool => toolName(tool) === CONVERSATION_EVIDENCE_TOOL)
    }
  }
  const toolChoice = roundTools.length > 0 && (
    turn.forceToolChoiceNextRound || forcingExternalResearch || forcingWorkspaceEvidence
  )
    ? 'required'
    : undefined
  const holdContent = roundTools.length > 0
  turn.forceToolChoiceNextRound = false
  if (forcingExternalResearch) turn.forceExternalResearchNextRound = false
  if (forcingWorkspaceEvidence) turn.forceWorkspaceEvidenceNextRound = false
  return { roundTools, toolChoice, holdContent }
}

/*
 * After a round's tool calls ran: the bookkeeping. What ran is counted,
 * skills and reference looks are marked on the turn, and each result goes to
 * the ledger, to the person and to Em, in the order the calls were made.
 * `ctx` is the object named afterTools in runAgentLoop.
 */

/** The person stopped the turn while the tools ran: count the calls that did run as used. */
function countToolsThatRanBeforeStop(ctx, executedToolResults) {
  const { toolsUsed } = ctx
  for (const { tc, blocked, result } of executedToolResults) {
    if (!blocked && !result?.stopped) toolsUsed.push(tc.name)
  }
}

/** A load_skill call: add the tools the skill brings, and note who chose the skill when the load worked. */
function noteLoadedSkill(turn, ctx, tc, result, blocked) {
  const { injectCompanionTools, noteSkillLoad } = ctx
  if (tc.name === 'load_skill') {
    injectCompanionTools(result)
    if (!blocked && !result?.error) noteSkillLoad(tc.arguments?.skill_id, turn.skillNudged ? 'nudge' : 'model')
  }
}

/** What the round's calls change for later rounds: the tools a loaded skill brings, and whether the first draft was made. */
function noteSkillLoadsAndCapabilityProgress(turn, ctx, executedToolResults) {
  // Level 3: inject companion tools returned by load_skill before the next round
  for (const { tc, result, blocked } of executedToolResults) {
    noteLoadedSkill(turn, ctx, tc, result, blocked)
    if (!blocked && !result?.error && isCapabilityPrimaryDraftCall(tc)) {
      turn.capabilityPrimaryDraftSucceeded = true
    }
  }
  // A nudge counts for the round right after it only.
  turn.skillNudged = false
}

/** A board read that worked lets Em say what is on the board. An observe_canvas that came back empty does not. */
function noteBoardReadThatGroundsInventory(turn, tc, result, blocked) {
  if (!blocked && !result?.error && CANVAS_READ_TOOLS.has(tc.name)) {
    if (tc.name === 'observe_canvas') {
      if (!observeResultLooksEmpty(result)) turn.inventoryReadGrounded = true
    } else {
      turn.inventoryReadGrounded = true
    }
  }
}

/** Put one tool result in the turn's ledger and the critic's list, and show it to the person. */
function recordToolResultForLedgerAndPerson(ctx, tc, blocked, shownResult, shownSuccess) {
  const { toolResultsLedger, turnActions, sseWriter } = ctx
  toolResultsLedger.push({
    name: tc.name,
    success: shownSuccess,
    result: sanitizeToolResult(tc.name, shownResult),
  })
  if (!blocked) turnActions.push({ name: tc.name, args: tc.arguments, result: shownResult, success: shownSuccess })
  sseWriter?.write({
    type: 'tool_invoked',
    name: tc.name,
    args: tc.arguments,
    result: typeof shownResult === 'object' ? shownResult : { value: shownResult },
    success: shownSuccess,
  })
}

/** Milestone chapters are on and this result starts one: keep it and show it. */
function showMilestoneForToolResult(ctx, tc, result, blocked) {
  const { milestonesEnabled, milestones, sseWriter } = ctx
  // Optional Espen milestone chapters (A6-304). Off unless
  // MUSE_MILESTONE_CHAPTERS=1 — the bubbles were not useful next to the
  // todo-plan card. Steering still uses the Espen long-run gate.
  if (milestonesEnabled && !blocked && result && typeof result === 'object') {
    const milestone = nextMilestoneEvent({
      toolName: tc.name,
      result,
      existing: milestones,
    })
    if (milestone) {
      milestones.push(milestone)
      sseWriter?.write(milestone)
    }
  }
}

/** Add one tool result to the conversation, in the short form Em reads. */
function giveToolResultToEm(ctx, tc, result, shownResult) {
  const { messages } = ctx
  // An edit's `result` (the board after it, A6-586) reaches the model as short lines.
  const toolPayload = editAnswerForModel(tc.name, shownResult)
  messages.push({
    role: 'tool',
    toolCallId: tc.id,
    // A glance result carries its picture as an image part (memory/boardGlance.js).
    content: toolMessageContent(toolPayload),
  })
}

/** Record every tool result of the round, in call order. Returns whether a web search brought back sources. */
function recordToolResults(turn, ctx, executedToolResults) {
  const { toolsUsed, editCheck } = ctx
  // Append results in order (message array order matters for the model)
  let retrievedExternalSources = false
  for (const { tc, result, blocked } of executedToolResults) {
    if (!blocked) toolsUsed.push(tc.name)
    // What the model and the trace see: board edits say plainly whether they landed.
    const shownResult = blocked ? result : editCheck.settle(tc, result)
    const shownSuccess = !result?.error && shownResult?.landed !== false
    noteBoardReadThatGroundsInventory(turn, tc, result, blocked)
    recordToolResultForLedgerAndPerson(ctx, tc, blocked, shownResult, shownSuccess)
    showMilestoneForToolResult(ctx, tc, result, blocked)
    giveToolResultToEm(ctx, tc, result, shownResult)
    if (
      !blocked
      && !result?.error
      && tc.name === 'web_search'
      && Array.isArray(result?.sources)
      && result.sources.length > 0
    ) {
      retrievedExternalSources = true
    }
  }
  return retrievedExternalSources
}

/*
 * After a round's tool results are recorded: one stop and three notes. The
 * stop ends the turn on the install sentence when the browser for page
 * captures is missing. Each note adds at most one message for Em before the
 * next round. `ctx` is the object named afterTools in runAgentLoop.
 */

/** A tool found no Chromium to run: say its install sentence to the person and end the turn. Returns END_TURN then, null otherwise. */
function stopOnMissingChromium(turn, ctx, executedToolResults) {
  const { sseWriter } = ctx
  // Playwright's Chromium is missing. Say the install sentence and stop.
  // Another model round would paraphrase it, or a Chrome fallback would
  // make macOS ask A6 to read other apps' data.
  const missingChromium = executedToolResults.find(({ blocked, result }) => (
    !blocked && result?.code === 'CHROMIUM_MISSING' && result?.error
  ))
  if (missingChromium) {
    noteCorrection(turn, 'chromium_missing_stop')
    const message = String(missingChromium.result.error)
    const prefix = turn.finalContent ? '\n\n' : ''
    turn.finalContent = `${turn.finalContent}${prefix}${message}`
    sseWriter?.write({ type: 'content', content: `${prefix}${message}` })
    return END_TURN
  }
  return null
}

/** An edit did not land, or a miss was retried: tell Em the count, and show the person the same. */
function addBoardCheckLine(ctx) {
  const { editCheck, messages, sseWriter } = ctx
  // A fact before the next reply when an edit did not land (or a miss was
  // since retried). Not an instruction; the user sees the same count.
  const boardCheck = editCheck.line()
  if (boardCheck) {
    noteCorrection(ctx.turn, 'board_check_line')
    messages.push({ role: 'user', content: boardCheck })
    sseWriter?.write({ type: 'board_check', ...editCheck.summary() })
  }
}

/** The person asked for outside evidence and a search brought back sources: tell Em to name one and what it gave. */
function askEmToNameOutsideSource(ctx, retrievedExternalSources) {
  const { externalResearchReason, messages } = ctx
  if (externalResearchReason && retrievedExternalSources) {
    noteCorrection(ctx.turn, 'outside_source_note')
    messages.push({
      role: 'user',
      content: [
        'System evidence instruction: the user asked for fresh outside evidence.',
        'In your next reply or canvas artifact, name at least one retrieved source and state what idea or challenge it contributed.',
        'Do not use the search silently or turn it into generic brainstorming. Only cite sources returned by the tool.',
      ].join('\n'),
    })
  }
}

/** The person asked about their own earlier work and a search of it ran: tell Em how to answer from what it found. */
function tellEmHowToAnswerFromEarlierWork(ctx, executedToolResults) {
  const { workspaceEvidenceReason, messages } = ctx
  if (
    workspaceEvidenceReason
    && executedToolResults.some(({ blocked, tc, result }) => (
      !blocked && WORKSPACE_EVIDENCE_TOOLS.has(tc.name) && !result?.error
    ))
  ) {
    noteCorrection(ctx.turn, 'earlier_work_note')
    messages.push({
      role: 'user',
      content: [
        'System evidence instruction: the user asked about their own earlier work.',
        'Treat exact phrase matches as only one lead. If the first search is sparse, broaden to the underlying concepts and nearby language before concluding the topic is new.',
        'Conversations are saved per board: canvas_bash reads what was actually said on another board (/canvases/conversations); memory holds only what was chosen to be saved.',
        'Do not claim that no other references exist from a text search alone. Images, PDFs, and unindexed content may still hold relevant material; name the searched scope and limits.',
        'Ground a short episode in the two or three strongest canvas names, dates, or excerpts you actually found, and label interpretation as inference.',
        'End an open-ended reconnecting answer with one focused question that helps the user choose what to resume.',
      ].join('\n'),
    })
  }
}

/*
 * The end of the turn, after the last round: a step that may replace the
 * reply with a corrected one, and the step that writes the turn's routing
 * telemetry. `ctx` is the object named turnEnd in runAgentLoop; the telemetry
 * step gets its own.
 */

/** Factual fallback when maxRounds ended without prose and the wrap-up call produced nothing. */
function roundLimitFallback(editCheck) {
  const summary = editCheck?.summary?.()
  if (summary?.landed > 0) {
    const noun = summary.landed === 1 ? 'change' : 'changes'
    return summary.missing?.length
      ? `I hit my step limit after landing ${summary.landed} of ${summary.attempted} board ${noun}. Ask me to continue if you want me to finish the rest.`
      : `I landed ${summary.landed} board ${noun} before hitting my step limit. Let me know if you want any adjustments.`
  }
  return 'I hit my step limit before I could finish replying. Ask me to continue if you want me to keep going.'
}

/** One prose-only model call (no tools) after maxRounds; returns null on error or abort. */
async function callRoundLimitWrapUp(ctx) {
  const { messages, intentInstruction, llm, canvasIntent, reasoningMode, signal } = ctx
  try {
    return await withTimeout(raceAbort(askModel(llm, {
      messages: withIntentInstruction(messages, intentInstruction),
      tools: [],
      toolChoice: undefined,
      holdContent: false,
      canvasIntent,
      reasoningMode,
      signal,
    }), signal), PER_ROUND_TIMEOUT_MS, 'LLM round-limit wrap-up')
  } catch (err) {
    if (!signal?.aborted) console.warn(`[AgentLoop] Round-limit wrap-up failed: ${err?.message || err}`)
    return null
  }
}

/**
 * The turn reached maxRounds on a tool round, leaving no reply text. Run one
 * prose-only wrap-up call (no tools offered) so the user never gets a blank
 * reply bubble; fall back to a factual note if that call fails or stays empty.
 */
async function wrapUpEmptyRoundLimit(turn, ctx) {
  const { aborted, round, signal, sseWriter, editCheck } = ctx
  if (aborted || round <= 0 || String(turn.finalContent || '').trim()) return
  const response = await callRoundLimitWrapUp(ctx)
  if (signal?.aborted) return
  const text = typeof response?.content === 'string' ? response.content.trim() : ''
  if (text) {
    turn.finalContent = response.content
    if (!response.streamed) sseWriter?.write({ type: 'content', content: response.content })
    return
  }
  const fallback = roundLimitFallback(editCheck)
  turn.finalContent = fallback
  sseWriter?.write({ type: 'content', content: fallback })
}

/** The turn did its work and the answer follows an opening that only said what Em would do: keep the answer. */
function dropSpentPlanOpening(turn, ctx) {
  const { toolsUsed, sseWriter } = ctx
  if (!toolsUsed.length) return
  const kept = withoutSpentOpening(turn.finalContent, turn.openingLine)
  if (kept === turn.finalContent) return
  noteCorrection(turn, 'spent_opening_dropped')
  turn.finalContent = kept
  sseWriter?.write({ type: 'content_set', content: kept })
}

/** What the turn read the ask as and what it then did: log it and return it for the journal and trace. */
function reportTurnTelemetry(turn, ctx) {
  const {
    mode, operatingMode, keywordReasoningMode, reasoningMode, jevPreflight, consequencePolicy,
    capabilityPrimaryDraftSucceeded,
    canvasIntent, hardNoMutationTools, skillLoads, workspaceEvidenceReason,
    toolsUsed, round, usedSilentToolActivity,
  } = ctx
  // `lean`, the consequence fields and the capability-contract fields are what
  // the journal and trace have always been given. The loop no longer has
  // another mode for them to tell apart, so the first five are constants.
  const intentTelemetry = {
    lean: true,
    mode,
    operatingMode,
    keywordReasoningMode,
    reasoningMode,
    jev: jevPreflight,
    consequencePolicy,
    consequenceReasons: [],
    capabilityContractId: null,
    capabilityReferenceAttempts: 0,
    capabilityReferenceReads: 0,
    capabilityPrimaryDraftSucceeded,
    capabilityGuardBlocks: [],
    classifiedIntent: canvasIntent,
    hardNoMutationTools,
    forcedRetries: turn.noToolMutationRetries,
    honestyRewrites: turn.noCompletionRewriteRetries,
    forcedSkillLoads: turn.forcedSkillLoad ? [turn.forcedSkillLoad.skillId] : [],
    skillLoads,
    // The critic's verdict for the journal and trace. `skipped`: it ran without a verdict, or the turn needed no check.
    outcomeCritic: turn.criticVerdict && !turn.criticVerdict.skipped
      ? { fits: turn.criticVerdict.fits, goal: turn.criticVerdict.goal, produced: turn.criticVerdict.produced, next: turn.criticVerdict.next || '', model: turn.criticVerdict.model }
      : turn.criticVerdict?.skipped ? { skipped: turn.criticVerdict.reason || 'no-verdict' } : null,
    workspaceEvidenceReason,
    mutated: hasUsedCanvasMutationTool(toolsUsed),
    toolsUsed: [...toolsUsed],
    rounds: round,
    checkIn: turn.modelAuthoredCheckIn
      ? 'model'
      : usedSilentToolActivity
        ? 'activity_fallback'
        : 'none',
  }
  console.log(`[IntentTelemetry] end ${JSON.stringify(intentTelemetry)}`)
  return intentTelemetry
}

/*
 * Turn options, setup, round execution, and turn finalization helpers for
 * runAgentLoop. Kept in discrete single-purpose steps so each phase is easy
 * to read and change without altering turn order or microtask timing.
 */

const LOOP_OPTION_DEFAULTS = Object.freeze({
  maxRounds: MAX_ROUNDS_DEFAULT,
  mutationLaneProbe: null,
  openRouterApiKey: '',
  jevShadow: null,
  jevArm: 'assist',
  jevWaitBudgetMs: 0,
  signal: null,
  onRoundStart: null,
  boardIndex: null,
  nod: null,
  openingGraceMs: OPENING_GRACE_MS,
  outcomeCritic: null,
})

const LOOP_OPTION_KEYS = Object.freeze([
  'messages',
  'tools',
  'llm',
  'onToolCall',
  'sseWriter',
  'maxRounds',
  'effortOverride',
  'latestUserMessage',
  'selectionContext',
  'sceneContext',
  'availableSkillIds',
  'userRoutingSkills',
  'userId',
  'coalescePointMoves',
  'mutationLaneProbe',
  'openRouterApiKey',
  'jevFetch',
  'jevShadow',
  'jevArm',
  'jevWaitBudgetMs',
  'signal',
  'onRoundStart',
  'boardIndex',
  'nod',
  'openingGraceMs',
  'outcomeCritic',
  'thinHarness',
])

/** Normalize loop options with exact undefined-only default fallbacks. */
function readLoopOptions(options) {
  const resolved = {}
  for (const key of LOOP_OPTION_KEYS) {
    const value = options[key]
    resolved[key] = value === undefined ? LOOP_OPTION_DEFAULTS[key] : value
  }
  return resolved
}

/** Initial mutable correction and retry state shared across the turn. */
function createTurnState() {
  // What this turn's corrections share with the rest of the turn. The steps that
  // handle a reply with no tool calls (correctNoToolCallReply and its helpers,
  // above) read and write these, so they live in one object, not in loose variables.
  return {
    finalContent: '',
    criticVerdict: null,
    // Rounds where a promise-sounding reply would have forced board tools but
    // Jev read the turn as not about the board.
    jevBoardHeld: 0,
    noToolMutationRetries: 0,
    noPresenceGroundingRetries: 0,
    noLoadSkillRetries: 0,
    noCompletionRewriteRetries: 0,
    emittedPreamble: false,
    modelAuthoredCheckIn: false,
    forceToolChoiceNextRound: false,
    // What a forced round is for. Gemini rejects tool_choice=required over the
    // full tool list ("too many states"), so a forced round only carries the
    // tools its reason needs.
    forcedToolScope: null,
    skillNudged: false,
    // The skill the runtime preloaded before round 1, when that load worked.
    forcedSkillLoad: null,
    // Rounds in a row that looked at the board without changing it, and the tools taken away for it.
    consecutiveObserveRounds: 0,
    consecutiveCanvasReadRounds: 0,
    // A change landed and Em has not looked since: her next look is a check, not a spin.
    checkAfterChangePending: false,
    suppressObserveCanvas: false,
    repeatLookRounds: 0,
    suppressCanvasReadTools: false,
    // The next round may only use the tools that fetch outside evidence, or the person's own earlier work.
    forceExternalResearchNextRound: false,
    forceWorkspaceEvidenceNextRound: false,
    // True after a same-turn canvas read that can support inventory language
    // (non-empty observe, or any other CANVAS_READ_TOOLS success). Empty observe
    // alone must not ground “still there” claims (A6-289 / Bugbot).
    inventoryReadGrounded: false,
    capabilityPrimaryDraftSucceeded: false,
    // How often each correction fired this turn (noteCorrection): name → count. Returned, never read here.
    corrections: {},
  }
}

/** Estimate and emit optional work-posture shadow telemetry at turn start. */
function emitWorkPostureTrace(messages, latestUserText, sseWriter) {
  if (!isWorkPostureTraceEnabled()) return null
  const workPosture = estimateWorkPosture({ messages, latestUserText })
  if (workPosture) {
    console.log(`[WorkPosture] ${JSON.stringify(workPosture)}`)
    sseWriter?.write({ type: 'work_posture', posture: workPosture })
  }
  return workPosture
}

/** Resolve turn-level initiative, reasoning effort, Jev shadow, and prompt instructions. */
function resolveTurnPolicy(opts) {
  const {
    messages, latestUserMessage, selectionContext, sceneContext, userId,
    openRouterApiKey, jevFetch, jevShadow, sseWriter,
  } = opts
  const latestUserText = typeof latestUserMessage === 'string' ? latestUserMessage : getLastUserText(messages)
  const selectionCount = Number(selectionContext?.count) || 0
  // One policy decision per turn — see initiative.js for the priority stack.
  // Hard gates come only from explicit user constraints (clarify-only cap,
  // conversational lock). initiative.js still has a keyword-classifier stack
  // behind `lean: false`; the loop never asks for it.
  const initiative = resolveInitiative({
    userText: latestUserText,
    selectionCount,
    lean: true,
  })
  const { mode, canvasIntent, allowCanvasMutationTools, hardNoMutationTools } = initiative
  const consequencePolicy = resolveConsequentialPolicy({ userId })
  const milestonesEnabled = isEmLongRunEspenUser({ userId }) && areEmMilestoneChaptersEnabled()
  // No turn is read as consequential: every turn runs in the fast operating mode.
  const operatingMode = 'fast'
  const keywordReasoningMode = resolveEmReasoningMode({
    operatingMode,
    consequenceReasons: [],
    userText: latestUserText,
  })
  const jevShadowHandle = jevShadow || startJevShadow({
    text: latestUserText,
    selectionCount,
    selectionTypes: selectionContext?.types || [],
    apiKey: openRouterApiKey,
    fetchImpl: jevFetch,
  })
  const jevPreflight = { status: jevShadowHandle.enabled ? 'pending' : 'skipped', applied: false }
  // Turns skip keyword classification (canvasIntent stays unclassified),
  // so read the user's text directly: an explicit board request always wins.
  const keywordBoardIntent = classifyCanvasIntent(latestUserText, { selectionCount })
  // Talk idioms in Em's reply ("let me think", "I'll make sure to remember")
  // only count as a stalled promise when the user asked for board work.
  const boardRequested = ['mutation', 'repair'].includes(keywordBoardIntent)
  const canActFromPromptScene = allowCanvasMutationTools && (
    selectionCount > 0 || sceneContext?.summaryComplete === true
  )
  const workPosture = emitWorkPostureTrace(messages, latestUserText, sseWriter)
  console.log(`[IntentTelemetry] start mode=${mode} operatingMode=${operatingMode} reasoningMode=${keywordReasoningMode} intent=${canvasIntent} hardGate=${hardNoMutationTools}`)
  const intentInstruction = [userFacingToneInstruction(), initiative.instruction]
    .filter(Boolean)
    .join('\n\n')
  return {
    latestUserText,
    mode,
    canvasIntent,
    allowCanvasMutationTools,
    hardNoMutationTools,
    consequencePolicy,
    milestonesEnabled,
    operatingMode,
    keywordReasoningMode,
    reasoningMode: keywordReasoningMode,
    jevShadowHandle,
    jevPreflight,
    keywordBoardIntent,
    boardRequested,
    canActFromPromptScene,
    workPosture,
    intentInstruction,
  }
}

/** Build the ordered candidate list of built-in and user routing skills. */
function buildRoutingSkills(availableSkillIds, userRoutingSkills) {
  if (!Array.isArray(availableSkillIds)) return null
  // Built-ins first so exact-id collisions prefer the curated skill; user skills
  // append for the same conservative matcher (A6-370).
  return [
    ...discoverMarkdownSkills().filter((skill) => availableSkillIds.includes(skill.id)),
    ...(Array.isArray(userRoutingSkills)
      ? userRoutingSkills.filter((skill) => skill && typeof skill.id === 'string' && skill.id)
      : []),
  ]
}

/** Initialize mutable turn tools, skill tracking, and evidence flags. */
function createTurnToolContext(turn, opts, latestUserText) {
  const { tools, messages, availableSkillIds, userRoutingSkills } = opts
  // Level 3 skills: mutable tool list — companion schemas injected when load_skill fires
  const activeTools = [...tools]
  // The correction lines below name change tools. A turn that offers only
  // change_board is pointed at that, not at tools it lacks.
  const onlyChangeBoard = () => activeTools.some(tool => toolName(tool) === 'change_board')
    && !activeTools.some(tool => toolName(tool) === 'update_shape')
  const changeToolsHint = (classic) => (onlyChangeBoard() ? 'change_board' : classic)
  const externalResearchReason = externalResearchRequirement(latestUserText)
  turn.forceExternalResearchNextRound = Boolean(
    externalResearchReason
    && activeTools.some(tool => EXTERNAL_EVIDENCE_TOOLS.has(toolName(tool))),
  )
  const workspaceEvidenceReason = workspaceEvidenceRequirementForTurn(latestUserText, messages)
  turn.forceWorkspaceEvidenceNextRound = Boolean(
    workspaceEvidenceReason
    && activeTools.some(tool => WORKSPACE_EVIDENCE_TOOLS.has(toolName(tool))),
  )
  const routingSkills = buildRoutingSkills(availableSkillIds, userRoutingSkills)
  // Which skills this turn loaded, and who chose each: the runtime's preload,
  // the model after a correction ("nudge"), or the model on its own. Ids of
  // user-written skills are not kept, only that one was loaded.
  const skillLoads = []
  const builtInSkillIds = new Set(discoverMarkdownSkills().map((skill) => skill.id))
  const noteSkillLoad = (skillId, by) => {
    const id = String(skillId || '')
    skillLoads.push({ id: builtInSkillIds.has(id) ? id : 'user', by })
  }
  const injectCompanionTools = (result) => {
    if (!Array.isArray(result?.companionTools)) return
    for (const schema of result.companionTools) {
      const name = schema?.function?.name
      if (name && !activeTools.some((tool) => toolName(tool) === name)) {
        activeTools.push(schema)
        console.log(`[AgentLoop] Injected companion tool: ${name}`)
      }
    }
  }
  return {
    activeTools,
    changeToolsHint,
    externalResearchReason,
    workspaceEvidenceReason,
    routingSkills,
    skillLoads,
    injectCompanionTools,
    noteSkillLoad,
  }
}

/** Manage Em's opening grace timer and live check-in publishing for one turn. */
function createOpeningController(turn, sseWriter, openingGraceMs) {
  // Em's opening (what she understood, how she'll go about it) waits a short
  // grace after tools start; a turn that finishes inside it shows only the answer.
  let pending = null
  const publish = (line) => {
    const chunk = turn.finalContent ? `\n\n${line}` : line
    turn.finalContent += chunk
    turn.modelAuthoredCheckIn = true
    sseWriter?.write({ type: 'content', content: chunk })
  }
  const settle = (show) => {
    if (!pending) return
    clearTimeout(pending.timer)
    const { text } = pending
    pending = null
    if (show) {
      turn.openingLine = text
      publish(text)
    }
  }
  const schedule = (text) => {
    pending = { text, timer: setTimeout(() => settle(true), openingGraceMs) }
  }
  const clearTimer = () => {
    if (pending?.timer) {
      clearTimeout(pending.timer)
      pending.timer = null
    }
  }
  return { publish, settle, schedule, clearTimer }
}

/** Assemble the turn's runtime state in exact initialization order. */
function createTurnRuntimeState(turn, opts) {
  const toolsUsed = []
  const toolResultsLedger = []
  // What this turn made, for the outcome critic (critic/outcomeCritic.js).
  const turnActions = []
  // Which of this turn's board edits landed; see memory/editCheck.js.
  const editCheck = createTurnEditCheck({ index: opts.boardIndex })
  const loopStartedAt = Date.now()
  const policy = resolveTurnPolicy(opts)
  const opening = createOpeningController(turn, opts.sseWriter, opts.openingGraceMs)
  // The looks Em already has since the last change. The prompt's scene
  // is the whole board when it is complete, so that look is had from the start.
  const looksHad = new Set(policy.canActFromPromptScene ? ['board'] : [])
  /** @type {Array<{id: string, sequence: number, text: string, toolName: string, source: string, confirmed: boolean}>} */
  const milestones = []
  const toolCtx = createTurnToolContext(turn, opts, policy.latestUserText)
  // What the automatic tool calls before round 1 (above runAgentLoop) need to know about the turn.
  const beforeRoundOne = {
    sseWriter: opts.sseWriter,
    messages: opts.messages,
    toolsUsed,
    toolResultsLedger,
    activeTools: toolCtx.activeTools,
    latestUserText: policy.latestUserText,
    hardNoMutationTools: policy.hardNoMutationTools,
    routingSkills: toolCtx.routingSkills,
    injectCompanionTools: toolCtx.injectCompanionTools,
    noteSkillLoad: toolCtx.noteSkillLoad,
  }
  return {
    ...opts,
    ...policy,
    ...toolCtx,
    toolsUsed,
    toolResultsLedger,
    turnActions,
    editCheck,
    loopStartedAt,
    opening,
    looksHad,
    milestones,
    beforeRoundOne,
    stopRequested: () => Boolean(opts.signal?.aborted),
    round: 0,
    done: false,
    aborted: false,
    roundError: null,
    glanceImageRoundsSaved: 0,
    jevWaitMs: 0,
    firstModelMs: null,
    // The person wrote while Em worked: her words beside the next tool call answer it.
    answerFoldedMessage: false,
    usedSilentToolActivity: false,
  }
}

/** Prepare deterministic pre-round skill preload if matched and available. */
function startSkillPreload(turn, state) {
  // Deterministic skill routing (UXR A6-222). The previous correction only ran
  // after a no-tool response, so a model that improvised with another tool could
  // bypass load_skill entirely. Preload high-confidence, account-visible matches
  // before the first model round; the model then receives the full skill body and
  // any companion schemas before it can answer or mutate.
  const { initialSkillMatch, hasLoadSkillTool } = findSkillToPreload(state.beforeRoundOne)
  if (!initialSkillMatch || !hasLoadSkillTool) return null
  noteCorrection(turn, 'skill_preload')
  const tc = startPreloadedSkillCall(state.beforeRoundOne, initialSkillMatch)
  return { match: initialSkillMatch, tc }
}

/** Execute and record a preloaded load_skill call before round 1. */
async function runPreloadedSkill(turn, state, preload) {
  let result
  try {
    result = await state.onToolCall(preload.tc)
  } catch (error) {
    result = { error: error?.message || 'Failed to load skill' }
  }
  recordPreloadedSkillCall(turn, state.beforeRoundOne, preload.match, preload.tc, result)
}

/** Emit the initial transient thinking status line and return its text. */
function emitInitialThinking(state) {
  // transient: status-only lines the client shows live but must NOT keep as
  // durable thinking steps — without the flag every heartbeat tick becomes a
  // step, flooding the trace so real steps (intent line, tool milestones)
  // scroll out of view within seconds (UXR A6-210 failure 2).
  const initialThinkingText = reasoningModeProgressText(state.reasoningMode) || initialProgressText(state.mode)
  state.sseWriter?.write({ type: 'thinking', text: initialThinkingText, state: 'working', transient: true })
  return initialThinkingText
}

/** True when the turn should spend its preflight wait budget on Jev. */
function shouldWaitForJev(state) {
  return state.jevArm === 'assist' && !state.hardNoMutationTools && state.keywordReasoningMode !== 'deep_research'
}

/** Apply a settled Jev effort decision onto the turn state when permitted. */
function applyJevEffortUpgrade(state, jevSettled) {
  const decision = considerEffortUpgrade(state.keywordReasoningMode, jevSettled)
  state.jevPreflight = state.jevArm === 'keyword'
    ? { ...decision, status: decision.reason === 'error' ? 'error' : 'shadow', applied: false, effort: state.keywordReasoningMode }
    : { status: decision.reason, ...decision }
  if (state.jevArm === 'assist' && decision.applied && !state.hardNoMutationTools) {
    state.reasoningMode = decision.effort
    const extra = effortUpgradeInstruction(decision.effort)
    if (extra) state.intentInstruction = [state.intentInstruction, extra].filter(Boolean).join('\n\n')
    console.log(`[JevPreflight] upgrade ${state.keywordReasoningMode} -> ${state.reasoningMode} confidence=${decision.confidence}`)
  } else if (state.jevArm === 'assist' && decision.applied && state.hardNoMutationTools) {
    state.jevPreflight = { ...decision, status: 'hard-gate', applied: false, effort: state.keywordReasoningMode }
  }
}

/** Finalize pre-round Jev upgrade, nod effort, thinking progress, and intent event. */
function finishJevPreflight(state, initialThinkingText) {
  const jevSettled = state.jevShadowHandle.peek()
  if (jevSettled) applyJevEffortUpgrade(state, jevSettled)
  state.nod?.noteEffort(state.reasoningMode)
  const selectedThinkingText = reasoningModeProgressText(state.reasoningMode) || initialProgressText(state.mode)
  if (selectedThinkingText !== initialThinkingText) {
    state.sseWriter?.write({ type: 'thinking', text: selectedThinkingText, state: 'working', transient: true })
  }
  // Structured routing for telemetry / dev clients only. Do not emit
  // Intent/classifier jargon into the user-facing thinking strip — that
  // line becomes the hero live-activity status (UXR A6-224 F1).
  state.sseWriter?.write({ type: 'intent', mode: state.mode, classifiedIntent: state.canvasIntent, hardGate: state.hardNoMutationTools })
}

/** Check loop termination and advance the round counter before starting a round. */
function shouldStartNextRound(state) {
  if (state.done || state.round >= state.maxRounds) return false
  if (state.stopRequested()) {
    state.aborted = true
    return false
  }
  state.round++
  return true
}

/** Start the caller's optional onRoundStart hook synchronously if provided. */
function prepareRoundStart(state) {
  if (typeof state.onRoundStart !== 'function') return null
  return Promise.resolve(state.onRoundStart({ round: state.round })).catch(() => null)
}

/** Record a round-start note from the caller into the conversation. */
function recordRoundStartNote(state, started) {
  // A string note, or { note, answer: true } when it carries the person's own new message.
  const note = typeof started === 'string' ? started : started?.note
  if (typeof note === 'string' && note.trim()) {
    state.messages.push({ role: 'user', content: note })
    if (started?.answer && state.round > 1) state.answerFoldedMessage = true
  }
}

/** Emit elapsed thinking duration at the start of subsequent rounds. */
function emitElapsedThinking(state) {
  if (state.round <= 1) return
  const elapsedSec = Math.max(1, Math.round((Date.now() - state.loopStartedAt) / 1000))
  state.sseWriter?.write({
    type: 'thinking',
    text: `Thought for ${elapsedSec} s`,
    state: 'working',
    transient: true,
  })
}

/** Start one model round call synchronously with its heartbeat timer. */
function startModelRoundCall(turn, state) {
  // What the choice of this round's tools (above runAgentLoop) needs to know about the turn.
  const roundSelection = {
    hardNoMutationTools: state.hardNoMutationTools,
    activeTools: state.activeTools,
    workspaceEvidenceReason: state.workspaceEvidenceReason,
  }
  const { roundTools, toolChoice, holdContent } = narrowToForcedTools(
    turn, roundSelection, toolsAllowedThisRound(turn, roundSelection),
  )
  const roundStartedAt = Date.now()
  const heartbeat = setInterval(() => {
    const elapsedSec = Math.max(1, Math.round((Date.now() - roundStartedAt) / 1000))
    state.sseWriter?.write({
      type: 'thinking',
      text: progressHeartbeatText(hasUsedCanvasMutationTool(state.toolsUsed), elapsedSec, Boolean(state.nod?.shown())),
      state: 'working',
      transient: true,
    })
  }, TURN_PROGRESS_HEARTBEAT_MS)
  try {
    if (state.round === 1) state.firstModelMs = state.jevShadowHandle.elapsedMs?.() ?? null
    // A glance picture rides one round; later rounds get its key instead.
    state.glanceImageRoundsSaved += dropUsedGlanceImages(state.messages)
    // Hold tool-capable rounds until their calls are known. Tool narration
    // stays internal; an answer-only round is published after validation.
    const promise = withTimeout(raceAbort(askModel(state.llm, {
      messages: withIntentInstruction(state.messages, state.intentInstruction),
      tools: roundTools,
      toolChoice,
      holdContent,
      canvasIntent: state.canvasIntent,
      reasoningMode: state.reasoningMode,
      signal: state.signal,
    }), state.signal), roundTimeoutMs(state.reasoningMode, state.effortOverride), `LLM round ${state.round}`)
    return { heartbeat, promise }
  } catch (err) {
    clearInterval(heartbeat)
    throw err
  }
}

/** Handle a failed model round call (abort or user-facing error notice). */
function handleModelRoundError(turn, state, err) {
  if (state.stopRequested()) {
    state.aborted = true
    return
  }
  const userMessage = formatRoundErrorMessage(err, {
    hadImages: requestHasImages(state.messages),
    landed: whatLandedNote(state.toolsUsed, state.turnActions),
  })
  logRoundFailure(state.round, err)
  state.roundError = describeRoundError(state.round, err)
  turn.finalContent += `\n\n${userMessage}`
  state.sseWriter?.write({ type: 'content', content: `\n\n${userMessage}` })
}

/** Stop the turn if the person aborted while the model was answering. */
function stopAfterModelResponse(turn, state, response) {
  // Stop landed while the model was answering: keep what streamed, run nothing.
  if (!state.stopRequested()) return false
  state.aborted = true
  state.opening.settle(false)
  if (response?.content && !turn.finalContent.includes(response.content)) turn.finalContent += response.content
  return true
}

/** Settle the pending opening and publish any folded answer line. */
function settleOpeningAndFoldedReply(state, response) {
  // More work ahead: the opening has earned its place, show it now. The
  // answer is ready instead: the turn was quick, so the answer speaks alone.
  const hasTools = Boolean(response.toolCalls?.length)
  state.opening.settle(hasTools)
  if (state.answerFoldedMessage) {
    state.answerFoldedMessage = false
    const reply = hasTools ? usableOpening(response.content, { minWords: 3 }) : null
    if (reply) state.opening.publish(reply)
  }
}

/** Build the context passed to the no-tool-call correction and critic helpers. */
function buildNoToolCallContext(turn, state, response) {
  return {
    response,
    messages: state.messages,
    sseWriter: state.sseWriter,
    activeTools: state.activeTools,
    toolsUsed: state.toolsUsed,
    looksHad: state.looksHad,
    latestUserText: state.latestUserText,
    hardNoMutationTools: state.hardNoMutationTools,
    routingSkills: state.routingSkills,
    canvasIntent: state.canvasIntent,
    selectionContext: state.selectionContext,
    sceneContext: state.sceneContext,
    inventoryReadGrounded: turn.inventoryReadGrounded,
    jevShadowHandle: state.jevShadowHandle,
    keywordBoardIntent: state.keywordBoardIntent,
    jevArm: state.jevArm,
    allowCanvasMutationTools: state.allowCanvasMutationTools,
    boardRequested: state.boardRequested,
    canActFromPromptScene: state.canActFromPromptScene,
    changeToolsHint: state.changeToolsHint,
    suppressObserveCanvas: turn.suppressObserveCanvas,
    outcomeCritic: state.outcomeCritic,
    stopRequested: state.stopRequested,
    round: state.round,
    maxRounds: state.maxRounds,
  }
}

/** Outcome critic check is due before finalizing a prose reply. */
const CRITIC_CHECK = 3

/** Evaluate synchronous no-tool corrections or prepare the async outcome critic call. */
function prepareNoToolCallStep(turn, state, response) {
  const noToolCall = buildNoToolCallContext(turn, state, response)
  const corrected = correctNoToolCallReply(turn, noToolCall)
  if (corrected === ANOTHER_ROUND || corrected === END_TURN) return { step: corrected }
  // Outcome check: a separate model compares what now exists with what
  // the person asked for. On a miss, Em gets one more round with the
  // next step named in capability terms. Fails open (null verdict).
  if (outcomeCheckIsDue(turn, noToolCall)) {
    const criticPromise = state.outcomeCritic({
      actions: state.turnActions,
      reply: response.content || '',
    }).catch(() => null)
    return { step: CRITIC_CHECK, ctx: noToolCall, criticPromise }
  }
  acceptReplyAsAnswer(turn, noToolCall)
  return { step: END_TURN }
}

/** Apply an awaited outcome-critic verdict (or fallback) to decide the next round step. */
function resolveCriticOutcome(turn, ctx, verdict) {
  // No verdict (no key, an error, too slow) fails open; the runtime says when a turn needs no check.
  turn.criticVerdict = verdict || { skipped: true, reason: 'no-verdict' }
  if (sendBackOnOutcomeMiss(turn, ctx)) return ANOTHER_ROUND
  acceptReplyAsAnswer(turn, ctx)
  return END_TURN
}

/** Emit the first-tool opening grace timer and live thinking status line. */
function emitFirstToolPreamble(turn, state, response) {
  // Em's opening beside her first tool call: what she understood and how
  // she'll go about it, in her own words. The opening waits a short grace
  // so quick turns stay clean.
  if (turn.emittedPreamble) return
  turn.emittedPreamble = true
  const opening = usableOpening(response.content)
  if (response.streamed && response.content?.trim()) {
    state.sseWriter?.write({ type: 'content_set', content: turn.finalContent })
  }
  if (opening) {
    state.opening.schedule(opening)
  } else {
    state.usedSilentToolActivity = true
  }
  state.sseWriter?.write({
    type: 'thinking',
    text: silentToolActivityText(),
    state: 'working',
    transient: true,
  })
}

/** Append the assistant's tool-call turn message and emit activity lines. */
function recordAssistantToolCalls(state, response) {
  // Append assistant message with tool calls (camelCase — OpenRouter SDK convention)
  state.messages.push({
    role: 'assistant',
    content: response.content || null,
    toolCalls: response.toolCalls.map(tc => ({
      id: tc.id,
      type: 'function',
      function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
    })),
  })
  showToolActivityLines(response, state.sseWriter)
}

/** Execute one tool call inside the canvas lane with repeat-look and abort guards. */
function executeOneRoundToolCall(state, tc) {
  if (state.stopRequested()) return Promise.resolve({ error: 'Stopped by the person before this ran.', stopped: true })
  let lookKey = null
  if (tc.name === 'observe_canvas') {
    lookKey = observeLookKey(tc.arguments)
    if (state.looksHad.has(lookKey)) return Promise.resolve({ repeat: true, note: REPEAT_LOOK_NOTE })
    // Held before the read returns, so a twin call in the same round is a repeat.
    state.looksHad.add(lookKey)
  }
  state.nod?.noteTool?.(tc.name)
  let result = state.onToolCall(tc)
  // A look that failed was not had: asking again must run it.
  if (lookKey) {
    result = Promise.resolve(result).then((out) => {
      if (!out || out.error) state.looksHad.delete(lookKey)
      return out
    }, (error) => { state.looksHad.delete(lookKey); throw error })
  }
  return state.signal ? raceAbort(result, state.signal).catch((error) => {
    if (error instanceof TurnStoppedError) return { error: 'Stopped by the person.', stopped: true }
    throw error
  }) : result
}

/** Dispatch the round's tool calls through the canvas lane coordinator. */
function startRoundToolCalls(state, response) {
  // Canvas lane is the single execution coordinator (A6-302): mutations
  // serialize / coalesce inside the same pass so no tool runs twice.
  return executeToolCallsWithCanvasLane({
    toolCalls: response.toolCalls,
    isMutationTool: isCanvasMutationToolName,
    execute: (tc) => executeOneRoundToolCall(state, tc),
    coalescePointMoves: state.coalescePointMoves,
    probe: state.mutationLaneProbe,
  })
}

/** Process a model response synchronously up to the next promise to await. */
function afterModelResponse(turn, state, response) {
  if (stopAfterModelResponse(turn, state, response)) return { step: END_TURN }
  settleOpeningAndFoldedReply(state, response)

  // No tool calls usually means the model chose to respond with text only.
  // The corrective round is armed by the MODEL'S OWN REPLY, not the keyword
  // classifier: on a mutation-read turn, a reply that claims or promises
  // canvas work without acting ("I'll move it", "I've added them") gets one
  // forced round — but a genuine conversational answer (ideation, a
  // clarifying question) is accepted as-is, so a misclassified chat turn is
  // never strong-armed into mutating the board.
  if (!response.toolCalls?.length) {
    return prepareNoToolCallStep(turn, state, response)
  }

  emitFirstToolPreamble(turn, state, response)
  recordAssistantToolCalls(state, response)
  return { step: null, toolPromise: startRoundToolCalls(state, response) }
}

/** Record executed tool results, post-tool instructions, and read-spin guards. */
function processExecutedToolResults(turn, state, executedToolResults) {
  // What the bookkeeping after the tool calls ran (above runAgentLoop) needs to know about the turn.
  const afterTools = {
    toolsUsed: state.toolsUsed,
    injectCompanionTools: state.injectCompanionTools,
    noteSkillLoad: state.noteSkillLoad,
    editCheck: state.editCheck,
    toolResultsLedger: state.toolResultsLedger,
    turnActions: state.turnActions,
    sseWriter: state.sseWriter,
    milestonesEnabled: state.milestonesEnabled,
    milestones: state.milestones,
    messages: state.messages,
    // For the notes after the tool calls that count themselves (noteCorrection).
    turn,
    externalResearchReason: state.externalResearchReason,
    workspaceEvidenceReason: state.workspaceEvidenceReason,
  }
  if (state.stopRequested()) {
    countToolsThatRanBeforeStop(afterTools, executedToolResults)
    state.aborted = true
    return END_TURN
  }
  noteRepeatLooks(turn, executedToolResults)
  noteSkillLoadsAndCapabilityProgress(turn, afterTools, executedToolResults)
  const retrievedExternalSources = recordToolResults(turn, afterTools, executedToolResults)
  if (stopOnMissingChromium(turn, afterTools, executedToolResults) === END_TURN) return END_TURN
  addBoardCheckLine(afterTools)
  askEmToNameOutsideSource(afterTools, retrievedExternalSources)
  tellEmHowToAnswerFromEarlierWork(afterTools, executedToolResults)

  const lengthBeforeRecoveryNote = state.messages.length
  tellEmHowToRecoverFailedTools(state.messages, executedToolResults)
  noteCorrectionIfNoteAdded(turn, 'tool_recovery_note', state.messages, lengthBeforeRecoveryNote)

  // What the read-spin steps (above runAgentLoop) need to know about the turn.
  const readSpin = {
    looksHad: state.looksHad,
    messages: state.messages,
    changeToolsHint: state.changeToolsHint,
    allowCanvasMutationTools: state.allowCanvasMutationTools,
    boardRequested: state.boardRequested,
    thinHarness: state.thinHarness,
  }
  const roundActivity = readRoundBoardActivity(executedToolResults)
  const checkingChange = roundChecksLandedChange(turn, roundActivity)
  countRoundTowardReadSpin(turn, readSpin, roundActivity, checkingChange)
  stopObserveSpin(turn, readSpin)
  stopCanvasReadSpin(turn, readSpin)
  return null
}

/** Read a nullable field from an optional object, returning null when absent. */
function readFieldOrNull(obj, key) {
  return obj ? obj[key] ?? null : null
}

/** Resolve any still-pending Jev preflight record at turn end. */
function resolvePendingJevPreflight(state) {
  if (state.jevPreflight.status !== 'pending') return state.jevPreflight
  const late = state.jevShadowHandle.peek()
  if (late) {
    const decision = considerEffortUpgrade(state.keywordReasoningMode, late)
    return { status: decision.reason === 'error' ? 'error' : 'late', ...decision, applied: false, effort: state.keywordReasoningMode }
  }
  state.jevShadowHandle.promise.then((value) => {
    const decision = considerEffortUpgrade(state.keywordReasoningMode, value)
    console.log(`[JevPreflight] late ${JSON.stringify({ ...decision, applied: false })}`)
  })
  return { status: 'late', applied: false, effort: state.keywordReasoningMode, keywordEffort: state.keywordReasoningMode }
}

/** Merge settled Jev shadow classification fields into turn telemetry. */
function finalizeJevPreflight(turn, state) {
  // Per-turn routing telemetry: pairs the classifier's reading with what
  // actually happened, so misroutes become measurable (the user's next-turn
  // correction is the free ground-truth label in the transcript).
  const base = resolvePendingJevPreflight(state)
  const snapshot = state.jevShadowHandle.peek()
  const confidence = snapshot ? snapshot.confidence : null
  const jevMs = readFieldOrNull(snapshot, 'ms') ?? state.jevShadowHandle.settledMs?.() ?? null
  return {
    ...base,
    arm: state.jevArm,
    waitMs: state.jevWaitMs,
    budgetMs: state.jevWaitBudgetMs,
    jevMs,
    firstModelMs: state.firstModelMs,
    board: readFieldOrNull(snapshot, 'board'),
    boardConfidence: readFieldOrNull(confidence, 'board'),
    boardHeld: turn.jevBoardHeld,
    // Logged only, for the Jev watcher: nothing below steers the turn.
    intent: readFieldOrNull(snapshot, 'intent'),
    skill: readFieldOrNull(snapshot, 'skill'),
    posture: readFieldOrNull(snapshot, 'posture'),
    postureConfidence: readFieldOrNull(confidence, 'posture'),
    movement: readFieldOrNull(snapshot, 'movement'),
    movementConfidence: readFieldOrNull(confidence, 'movement'),
    probabilities: readFieldOrNull(snapshot, 'probabilities'),
  }
}

/** Record round-limit correction and build the input object for round-limit wrap-up. */
function prepareRoundLimitWrapUp(turn, state) {
  noteCorrection(turn, 'round_limit_reached')
  console.warn(`[AgentLoop] Hit max rounds (${state.maxRounds})`)
  return {
    aborted: state.aborted,
    round: state.round,
    messages: state.messages,
    intentInstruction: state.intentInstruction,
    llm: state.llm,
    canvasIntent: state.canvasIntent,
    reasoningMode: state.reasoningMode,
    signal: state.signal,
    sseWriter: state.sseWriter,
    editCheck: state.editCheck,
  }
}

/** Drop any spent plan opening, record turn telemetry, and assemble the return value. */
function finalizeTurnResult(turn, state) {
  // What the end-of-turn steps (above runAgentLoop) need to know about the turn.
  const turnEnd = { sseWriter: state.sseWriter, toolsUsed: state.toolsUsed }
  dropSpentPlanOpening(turn, turnEnd)

  const jevPreflight = finalizeJevPreflight(turn, state)
  const intentTelemetry = reportTurnTelemetry(turn, {
    mode: state.mode,
    operatingMode: state.operatingMode,
    keywordReasoningMode: state.keywordReasoningMode,
    reasoningMode: state.reasoningMode,
    jevPreflight,
    consequencePolicy: state.consequencePolicy,
    capabilityPrimaryDraftSucceeded: turn.capabilityPrimaryDraftSucceeded,
    canvasIntent: state.canvasIntent,
    hardNoMutationTools: state.hardNoMutationTools,
    skillLoads: state.skillLoads,
    workspaceEvidenceReason: state.workspaceEvidenceReason,
    toolsUsed: state.toolsUsed,
    round: state.round,
    usedSilentToolActivity: state.usedSilentToolActivity,
  })

  return {
    content: turn.finalContent,
    rounds: state.round,
    aborted: state.aborted,
    toolsUsed: state.toolsUsed,
    toolResults: state.toolResultsLedger,
    editCheck: state.editCheck.summary(),
    intentTelemetry,
    workPosture: state.workPosture,
    milestones: state.milestones,
    glanceImageRoundsSaved: state.glanceImageRoundsSaved,
    roundError: state.roundError,
    // How often each correction fired (CORRECTION_NAMES): name → count, {} when none did. For the turn journal.
    corrections: turn.corrections,
  }
}

/**
 * Run the flat agent loop.
 *
 * @param {Object} opts
 * @param {Array}  opts.messages     - Full message array [system, ...history, user]
 * @param {Array}  opts.tools        - OpenAI-format tool schemas
 * @param {Function} opts.llm        - (messages, tools) => { content, toolCalls, usage }
 * @param {Function} opts.onToolCall - (toolCall) => result object
 * @param {Object} opts.sseWriter    - { write(event) } for streaming to client
 * @param {number} opts.maxRounds    - Safety cap (default 20)
 * @param {string[]} opts.availableSkillIds - Built-in skill ids visible to this account
 * @param {Array<{id: string, name?: string, phrases?: string[]}>} [opts.userRoutingSkills] - User-authored routing candidates (A6-370)
 * @param {{ summaryComplete?: boolean }} opts.sceneContext - Whether the prompt's scene is the whole board
 * @param {string} opts.userId - Authenticated account id for request-scoped policy rollout
 * @param {AbortSignal} [opts.signal] - When aborted (the person pressed Stop), no further model round or tool call starts
 * @param {Function} [opts.onRoundStart] - ({ round }) => string|{ note, answer }|null; a returned note is added before that round's model call. answer: true marks the person's own new message, so Em's words beside her next tool call show in chat as her reply
 * @param {number} [opts.openingGraceMs] - How long tool work runs before Em's opening shows (OPENING_GRACE_MS)
 * @param {Object} [opts.nod] - The nod controller (nod.js): armed only for known long work. The loop never reads or writes nod text.
 * @param {Object} [opts.boardIndex] - Board index at turn start (shared/boardIndex.js); names edited shapes in the board check line
 * @returns {{ content: string, rounds: number, toolsUsed: string[], toolResults: Array, intentTelemetry: Object, workPosture: Object|null }}
 *   The result also carries `corrections`: how often each correction fired this turn (name → count; CORRECTION_NAMES).
 */
export async function runAgentLoop(options) {
  const turn = createTurnState()
  const state = createTurnRuntimeState(turn, readLoopOptions(options))

  const preload = startSkillPreload(turn, state)
  if (preload) await runPreloadedSkill(turn, state, preload)

  const initialThinkingText = emitInitialThinking(state)
  if (shouldWaitForJev(state)) {
    state.jevWaitMs = await waitForJevWithinBudget(state.jevShadowHandle, state.jevWaitBudgetMs)
  }
  finishJevPreflight(state, initialThinkingText)

  while (shouldStartNextRound(state)) {
    const roundStart = prepareRoundStart(state)
    if (roundStart) recordRoundStartNote(state, await roundStart)
    emitElapsedThinking(state)

    let response
    try {
      const { heartbeat, promise } = startModelRoundCall(turn, state)
      try {
        response = await promise
      } finally {
        clearInterval(heartbeat)
      }
    } catch (err) {
      handleModelRoundError(turn, state, err)
      break
    }

    const next = afterModelResponse(turn, state, response)
    switch (next.step) {
      case ANOTHER_ROUND:
        continue
      case END_TURN:
        state.done = true
        continue
      case CRITIC_CHECK: {
        const verdict = await next.criticPromise
        state.done = resolveCriticOutcome(turn, next.ctx, verdict) === END_TURN
        continue
      }
    }

    let executedToolResults
    try {
      executedToolResults = await next.toolPromise
    } catch (error) {
      // A tool that throws ends the turn: its opening never shows afterwards.
      state.opening.settle(false)
      throw error
    }
    // The grace measures the tools alone. If they finished inside it, the
    // opening waits for the next step: shown only if Em calls tools again.
    state.opening.clearTimer()
    state.done = processExecutedToolResults(turn, state, executedToolResults) === END_TURN
  }

  // Errors and early exits: an opening still waiting never shows after the turn.
  state.opening.settle(false)

  if (state.round >= state.maxRounds) {
    await wrapUpEmptyRoundLimit(turn, prepareRoundLimitWrapUp(turn, state))
  }

  return finalizeTurnResult(turn, state)
}
