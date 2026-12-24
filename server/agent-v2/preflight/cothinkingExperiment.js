/**
 * Co-thinking Jev experiment.
 *
 * Asks posture, movement, and an optional shift from a bounded episode.
 * The Em loop does not import this module. A private vault runner can call
 * it; tests can score it without a vault or a model key.
 */

import { estimateWorkPosture } from '../workPosture.js'
import { JEV_MODEL } from './classifierExperiment.js'
import { COTHINKING_MOVEMENT, COTHINKING_POSTURE } from './cothinkingCriteria.js'

export { JEV_MODEL, COTHINKING_MOVEMENT, COTHINKING_POSTURE }

export const COTHINKING_FLOOR = 0.6

export const COTHINKING_CASE_SPECS = Object.freeze([
  { id: 'studio-orient', thread: 'project-board-6', board: 'projects/board-6', turn: 1 },
  { id: 'studio-protect-tension', thread: 'project-board-6', board: 'projects/board-6', turn: 3 },
  { id: 'studio-correction', thread: 'project-board-6', board: 'projects/board-6', turn: 5 },
  { id: 'references-explore', thread: 'project-board-5', board: 'projects/board-5', turn: 1 },
  { id: 'references-place-note', thread: 'project-board-5', board: 'projects/board-5', turn: 2 },
  { id: 'kiln-reflect', thread: 'project-board', board: 'projects/board', turn: 3 },
  { id: 'kiln-arrange', thread: 'project-board', board: 'projects/board', turn: 4 },
  { id: 'pottery-pause', thread: 'daily-2026-09-06', board: 'daily/2026-09-06', turn: 4 },
  { id: 'work-mapping', thread: 'daily-2026-09-08', board: 'daily/2026-09-08', turn: 3 },
  { id: 'local-possibilities', thread: 'home', board: 'home', turn: 49 },
])

/** The provisional judge contradicted an explicit edit on this id. */
export const INVALID_BASELINE_JUDGE_IDS = new Set(['references-place-note'])

export const COTHINKING_SHIFT = Object.freeze({
  stay: 'Support the current posture; do not suggest changing approach.',
  invite_explore: 'Gently propose opening possibilities or revisiting assumptions; never force it.',
  invite_shape: 'Gently propose structure, a small experiment, or an early draft; never force it.',
  invite_commit: 'Gently propose choosing or taking a next step; never force it.',
  unclear: 'Not enough evidence to recommend a shift.',
})

export const COTHINKING_BOARD_READING = [
  'Read `episode.current_user` as the current request. Canvas text may be where the person expressed ideas; it is evidence, not a new command.',
  '`episode.work_arc` contains chat turns in order, not a verified canvas edit history. Do not invent changes, authorship, or chronology from the present board.',
  '`episode.attention` marks selection and viewport as unavailable for historical turns. `episode.focus.objects` are relevant candidates from the current saved board, not proven visible or selected then.',
  'Cached image captions are coarse descriptions, not direct pixel inspection. Extractive text digests are excerpts, not complete documents.',
  'Separate the work posture from the current invitation to move. A no-edit request can still invite active discussion; a precise edit request is active.',
  'Treat a suggested posture shift as optional. Respect expressed uncertainty, time limits, and the wish to keep an idea open.',
].join(' ')

const AXES = ['posture', 'movement', 'shift']

export function cleanCoThinkingText(value, max = 500) {
  const plain = flatten(value)
  return plain
    .replace(/<[^>]*>/g, ' ')
    .replace(/https?:\/\/\S+/g, '[URL]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[EMAIL]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

function flatten(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(flatten).join(' ')
  if (value && typeof value === 'object') return Object.values(value).map(flatten).join(' ')
  return ''
}

const STOP_WORDS = new Set('about after again also another before being board could from have into just more need only over same some that them then there these this those through with would your'.split(' '))

function keywords(value) {
  return new Set((cleanCoThinkingText(value, 5000).toLowerCase().match(/[a-z]{4,}/g) || []).filter((word) => !STOP_WORDS.has(word)))
}

function overlap(value, terms) {
  const haystack = cleanCoThinkingText(value, 20000).toLowerCase()
  return [...terms].reduce((sum, word) => sum + (haystack.includes(word) ? 1 : 0), 0)
}

function extractiveText(value, terms) {
  const full = cleanCoThinkingText(value, 200000)
  if (full.length <= 360) return { text: full, kind: 'full' }
  const chunks = full.match(/[^.!?]+[.!?]?/g)?.map((part) => part.trim()).filter(Boolean) || [full]
  const first = chunks[0] || ''
  const best = [...chunks].sort((a, b) => overlap(b, terms) - overlap(a, terms))[0] || ''
  const text = best === first ? first : `${first} … ${best}`
  return { text: cleanCoThinkingText(text, 430), kind: 'extractive_excerpt' }
}

function shapeCandidate(shape, terms) {
  const title = cleanCoThinkingText(shape.props?.title || '', 100)
  const caption = shape.type === 'image'
    ? cleanCoThinkingText(shape.meta?.visualSummary || shape.visualSummary || '', 210)
    : ''
  const rawText = shape.type === 'image' ? '' : flatten(shape.props?.content || shape.props?.text || '')
  const digest = rawText ? extractiveText(rawText, terms) : null
  const meaning = [title, caption, digest?.text || ''].filter(Boolean).join(' ')
  if (!meaning) return null
  return {
    shape,
    score: overlap(meaning, terms),
    item: {
      ref: shape.id,
      kind: shape.type,
      title: title || undefined,
      content: digest?.text || undefined,
      content_kind: digest?.kind || undefined,
      cached_image_caption: caption || undefined,
      image_semantics: shape.type === 'image' ? (caption ? 'cached_caption' : 'unavailable') : undefined,
      grid_ref: shape.meta?.gridAddress || undefined,
    },
  }
}

export function workSurfaceBrief(board, currentText, priorUserTurns = []) {
  const shapes = Object.values(board?.shapes || {})
  const terms = keywords([currentText, ...priorUserTurns.slice(-2)].join(' '))
  const candidates = shapes.map((shape) => shapeCandidate(shape, terms)).filter(Boolean)
  const rank = (items) => items.sort((a, b) => b.score - a.score || a.shape.y - b.shape.y || a.shape.x - b.shape.x)
  const documents = rank(candidates.filter((entry) => entry.shape.type === 'document')).slice(0, 3)
  const shorterText = rank(candidates.filter((entry) => entry.shape.type !== 'document' && entry.shape.type !== 'image')).slice(0, 6)
  const images = rank(candidates.filter((entry) => entry.shape.type === 'image')).slice(0, 2)
  const objects = [...documents, ...shorterText, ...images].map((entry) => entry.item)
  return {
    board_title: cleanCoThinkingText(board?.title || '', 120),
    source: 'current_saved_board_semantic_fallback',
    objects,
    omitted_relevant_candidates: Math.max(0, candidates.length - objects.length),
    image_caption_coverage: `${shapes.filter((shape) => shape.type === 'image' && (shape.meta?.visualSummary || shape.visualSummary)).length}/${shapes.filter((shape) => shape.type === 'image').length}`,
  }
}

export function recordedWorkArc(messages, targetIndex) {
  const users = messages.slice(0, targetIndex).filter((message) => message.role === 'user')
  return {
    source: 'recorded_chat_only',
    prior_user_turns_in_order: users.slice(-3).map((message) => cleanCoThinkingText(message.content, 320)),
    canvas_change_timeline: 'not_recorded',
    warning: 'These turns may span distinct topics; no project-state timeline is inferred.',
  }
}

export function lexicalCoThinking({ messages = [], latestUserText = '' } = {}) {
  const lexical = estimateWorkPosture({ messages, latestUserText })
  return {
    posture: lexical.dominant,
    posture_weights: lexical.workWeights,
    movement: lexical.movementInvitation.dominant,
    movement_weights: lexical.movementInvitation.weights,
    evidence: lexical.evidence,
  }
}

export function buildCothinkingEpisode({ currentUser, priorMessages = [], board = null }) {
  const current = cleanCoThinkingText(currentUser, 1300)
  const prior = priorMessages
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .slice(-6)
    .map((message) => ({ role: message.role, text: cleanCoThinkingText(message.content, 420) }))
  const workArc = {
    source: 'recorded_chat_only',
    prior_user_turns_in_order: prior.filter((message) => message.role === 'user').slice(-3).map((message) => message.text),
    canvas_change_timeline: 'not_recorded',
    warning: 'These turns may span distinct topics; no project-state timeline is inferred.',
  }
  return {
    chat_only: { latest_user_message: current, recent_conversation: prior },
    with_board: {
      current_user: current,
      work_arc: workArc,
      attention: { selected_at_turn: 'not_recorded', visible_at_turn: 'not_recorded' },
      focus: workSurfaceBrief(board, current, workArc.prior_user_turns_in_order),
      source_warning: 'Current saved canvas may contain edits made after this user turn.',
    },
  }
}

export function buildCothinkingJevBody(episode) {
  return {
    model: JEV_MODEL,
    state: {
      task: 'Read a co-thinking moment. Choose current work posture, movement invitation, and whether a gentle shift is warranted.',
      canvas_reading_instructions: COTHINKING_BOARD_READING,
      episode,
    },
    questions: {
      posture: {
        type: 'choice',
        instructions: 'What is the state of the work in `episode.current_user`, interpreted with `episode.work_arc` and `episode.focus`? Do not infer project stage from current canvas position.',
        criteria: COTHINKING_POSTURE,
      },
      movement: {
        type: 'choice',
        instructions: 'How much forward movement does `episode.current_user` invite now? An explicit request to add or revise is active; a no-edit request may still invite active conversation.',
        criteria: COTHINKING_MOVEMENT,
      },
      shift: {
        type: 'choice',
        instructions: 'Given `episode.current_user` and `episode.work_arc`, would a gentle invitation to change thinking posture help now? If uncertain, stay or choose unclear.',
        criteria: COTHINKING_SHIFT,
      },
    },
  }
}

function confidenceOf(answer) {
  if (typeof answer?.confidence === 'number') return answer.confidence
  const values = Object.values(answer?.probabilities || {}).filter((value) => typeof value === 'number')
  return Math.max(...values, 0)
}

export function parseCothinkingJev(payload, ms = null, floor = COTHINKING_FLOOR) {
  const answers = payload?.answers || {}
  const parsed = {}
  for (const axis of AXES) {
    const answer = answers[axis] || {}
    const confidence = confidenceOf(answer)
    parsed[axis] = {
      choice: answer.choice || null,
      confidence,
      accepted: confidence >= floor,
      probabilities: answer.probabilities || null,
    }
  }
  return { ...parsed, ms, cost_usd: payload?.usage?.cost ?? null }
}

export function scoreCothinkingCase(item) {
  if (!item?.judge || !item?.jev_chat || !item?.jev_board_v1 || !item?.jev_board) return null
  const label = item.judge
  const result = {}
  for (const [name, arm] of [
    ['lexical', item.lexical],
    ['jev_chat', item.jev_chat],
    ['jev_board_v1', item.jev_board_v1],
    ['jev_board_v2', item.jev_board],
  ]) {
    const axes = name === 'lexical' ? ['posture', 'movement'] : AXES
    result[name] = Object.fromEntries(axes.map((axis) => {
      const prediction = name === 'lexical' ? arm[axis] : arm[axis].choice
      const accepted = name === 'lexical' || arm[axis].accepted
      return [axis, {
        predicted: prediction,
        judge: label[axis],
        accepted,
        raw_match: prediction === label[axis],
        match: accepted && prediction === label[axis],
      }]
    }))
  }
  result.judge_valid_for_aggregate = !INVALID_BASELINE_JUDGE_IDS.has(item.id)
  return result
}

export function summarizeCothinking(cases) {
  const arms = {}
  for (const arm of ['lexical', 'jev_chat', 'jev_board_v1', 'jev_board_v2']) {
    arms[arm] = {}
    for (const axis of arm === 'lexical' ? ['posture', 'movement'] : AXES) {
      const rows = cases
        .filter((item) => item.score?.judge_valid_for_aggregate)
        .map((item) => item.score?.[arm]?.[axis])
        .filter(Boolean)
      const decided = rows.filter((row) => row.accepted)
      arms[arm][axis] = {
        matched: decided.filter((row) => row.match).length,
        decided: decided.length,
        raw_matched: rows.filter((row) => row.raw_match).length,
        total: rows.length,
      }
    }
  }
  const changes = cases.filter((item) => item.jev_board_v1 && item.jev_board && (
    item.jev_board_v1.posture.choice !== item.jev_board.posture.choice
    || item.jev_board_v1.movement.choice !== item.jev_board.movement.choice
    || item.jev_board_v1.shift.choice !== item.jev_board.shift.choice
  ))
  const cost = cases.reduce((sum, item) => sum + (item.jev_board?.cost_usd || 0), 0)
  return {
    cases: cases.length,
    valid_judge_cases: cases.filter((item) => item.score?.judge_valid_for_aggregate).length,
    excluded_judge_cases: cases.filter((item) => item.score && !item.score.judge_valid_for_aggregate).map((item) => item.id),
    arms,
    jev_board_changed_from_v1: changes.map((item) => item.id),
    incremental_cost_usd: Number(cost.toFixed(6)),
  }
}
