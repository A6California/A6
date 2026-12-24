/**
 * The landing turn: Em's word when background work she started lands.
 *
 * Off unless `A6_EM_LANDING_TURN` is set (an experiment awaiting Espen's go on
 * the policy text). The Em panel asks for it once a research job it placed or
 * failed on the open board, when the person is not typing and no turn runs
 * (`own`), or folds it into the person's next message when they write first
 * (`fold`).
 *
 * - `own`: no message from the person. Em gets the landing note as her input,
 *   may use only the read-only chat-lane tools, and her reply is held until it
 *   ends: `(quiet)` means nothing is shown or saved. Only her reply is saved,
 *   never the note.
 * - `fold`: the person's message runs as usual; the note rides after it.
 *
 * `A6_EM_LANDING_TURN=bare` gives the note's facts without the rule (the
 * comparison arm for the replay in scripts/landing-replay).
 *
 * One landing per job: `job.delivery.landingAt` is set once a landing note was
 * given, so another window or a reload does not say it twice.
 */
import { getEmJob, saveEmJob } from '../../server/agent-v2/jobs/museJobStore.js'

export const LANDING_QUIET = '(quiet)'
const LANDING_MODES = new Set(['own', 'fold'])
const REPORT_CHARS = 9000
// Jobs a person set up to run on their own: what lands is the message.
const SELF_EXPLAINING_JOBS = new Set(['recipe', 'edition', 'watcher', 'check-in', 'capture'])

/** 'rule' (default when on), 'bare', or null when off. */
export function landingTurnMode(env = process.env) {
  const raw = String(env?.A6_EM_LANDING_TURN || '').trim().toLowerCase()
  if (!raw || raw === '0' || raw === 'off' || raw === 'false') return null
  return raw === 'bare' ? 'bare' : 'rule'
}

/** `{ jobId, mode }` from a turn body, or null. */
export function landingRequest(body) {
  const landing = body?.landing
  if (!landing || typeof landing !== 'object') return null
  const jobId = typeof landing.jobId === 'string' ? landing.jobId.trim().slice(0, 120) : ''
  if (!jobId) return null
  return { jobId, mode: LANDING_MODES.has(landing.mode) ? landing.mode : 'own' }
}

/** True for a finished job Em started in conversation that has not had its landing yet. */
export function landingEligible(job, surfaceId) {
  if (!job || job.surfaceId !== surfaceId) return false
  if (SELF_EXPLAINING_JOBS.has(job.jobType)) return false
  if (job.status !== 'done' && job.status !== 'failed') return false
  if (job.delivery?.discardedAt || job.delivery?.landingAt) return false
  return true
}

function plainText(html) {
  return String(html || '')
    .replace(/<\/(p|h[1-6]|li|div)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s+/g, '\n')
    .trim()
}

/** The report the job placed, as plain text (cut to REPORT_CHARS). */
export function landedReportText(job) {
  const docs = (job?.canvasQueue || [])
    .filter((op) => op?.actionType === 'create')
    .map((op) => op.params?.config?.content || op.params?.content || op.params?.config?.text || op.params?.text || '')
    .filter(Boolean)
  const text = plainText(docs.join('\n\n'))
  return text.length > REPORT_CHARS ? `${text.slice(0, REPORT_CHARS)}\n[… cut; the full report is on the board]` : text
}

function minutesBetween(from, to) {
  const ms = Date.parse(to) - Date.parse(from)
  return Number.isFinite(ms) && ms > 0 ? Math.max(1, Math.round(ms / 60000)) : null
}

function factLines(job, now) {
  const lines = [`Title: ${job.title || job.topic || 'Untitled research'}`]
  if (job.topic) lines.push(`Searched for: ${job.topic}`)
  if (Array.isArray(job.focusAreas) && job.focusAreas.length) lines.push(`Angles you gave it: ${job.focusAreas.join('; ')}`)
  const took = minutesBetween(job.createdAt, job.delivery?.finishedAt || job.updatedAt)
  if (took) lines.push(`It ran for about ${took} min.`)
  const since = minutesBetween(job.delivery?.finishedAt || job.updatedAt, now.toISOString())
  if (since && since > 2) lines.push(`It landed about ${since} min ago.`)
  if (job.status === 'failed') lines.push(`It did not finish: ${job.error || 'no reason given'}.`)
  return lines
}

const RULE_OWN = [
  'Work you started is not finished until you close it. In one to three sentences, say what the board cannot show:',
  'whether it answered what they asked (name any gap against what you said it would cover, with the numbers),',
  'one thing worth noticing, and the next round you would take. Do not summarise the report or repeat its title;',
  'it is on the board. Do not change the board in this reply.',
  `If it matched the ask and nothing stands out, so the board already says it all, reply with exactly ${LANDING_QUIET}.`,
  'If the person said to just leave it on the board, stay quiet too unless it fell short; then one sentence.',
  'If it failed, always say what failed, what got through, and one way forward.',
].join(' ')

const RULE_FOLD = [
  'Answer their message first, as you would anyway. Then, only if it matters to them now, add one or two sentences',
  'closing this work: whether it answered the ask (any gap against what you said it would cover) and the next round.',
  'Say nothing about it if the board already says it all.',
].join(' ')

function ruleFor(style, mode) {
  if (style === 'bare') return mode === 'fold' ? 'You may mention it if you like.' : 'Say what you like about it.'
  return mode === 'fold' ? RULE_FOLD : RULE_OWN
}

/** The note Em reads when work she started lands. */
export function buildLandingNote({ job, mode = 'own', style = 'rule', now = new Date() }) {
  const head = mode === 'fold'
    ? '[Also: background work you started earlier has landed since your last reply.]'
    : '[No message from the person. Background work you started earlier in this conversation has just landed on this board.]'
  const report = job.status === 'done' ? landedReportText(job) : ''
  return [
    head,
    ...factLines(job, now),
    ...(report ? ['', 'What landed (the report on the board):', report] : []),
    '',
    ruleFor(style, mode),
  ].join('\n')
}

/** True when Em chose to say nothing. */
export function isQuietLanding(content) {
  const text = String(content || '').trim()
  return !text || text === LANDING_QUIET || /^\(?quiet\)?\.?$/i.test(text)
}

/**
 * The landing for this turn, or null: `{ jobId, mode, style, job, note }`.
 * `skip: true` when the job is not one that gets a landing (an `own` turn then ends at once).
 */
export async function resolveLandingTurn({ body, kv, userId, surfaceId, env, now }) {
  const request = landingRequest(body)
  if (!request) return null
  const style = landingTurnMode(env)
  if (!style) return { ...request, skip: true }
  const job = await getEmJob(kv, userId, request.jobId)
  if (!landingEligible(job, surfaceId)) return { ...request, skip: true }
  return { ...request, style, job, note: buildLandingNote({ job, mode: request.mode, style, now }) }
}

/** Mark the job so its landing is given once. */
export async function markLandingGiven(kv, landing, now = new Date()) {
  if (!landing?.job || landing.skip) return
  const job = await getEmJob(kv, landing.job.userId || 'local', landing.jobId).catch(() => null)
  if (!job || job.delivery?.landingAt) return
  job.delivery = { ...(job.delivery || {}), landingAt: now.toISOString(), landingMode: landing.mode }
  await saveEmJob(kv, job)
}

/**
 * Hold Em's words on an `own` landing until the turn ends, so `(quiet)` never
 * shows. On `done`, the words go out first, unless they are quiet.
 */
export function holdLandingContent(sse) {
  let held = ''
  return {
    ...sse,
    write(event) {
      if (event?.type === 'content' || event?.type === 'content_set') {
        held = event.type === 'content_set' ? String(event.content || '') : held + String(event.content || '')
        return true
      }
      if (event?.type === 'done') {
        const quiet = isQuietLanding(held)
        if (!quiet) sse.write({ type: 'content', content: held })
        return sse.write({ ...event, landing: true, ...(quiet ? { landingQuiet: true } : {}) })
      }
      return sse.write(event)
    },
    end: (...args) => sse.end?.(...args),
    held: () => held,
  }
}

/**
 * What to save for a landing turn: on `own`, Em's reply without the note
 * (marked `landing`), or null when she stayed quiet. Other turns are unchanged.
 */
export function landingPersistHistory(persistHistory, landing, baseLength, content) {
  if (landing?.mode !== 'own' || landing.skip) return persistHistory
  if (isQuietLanding(content)) return null
  const rows = persistHistory.filter((_, index) => index !== baseLength)
  const last = rows[rows.length - 1]
  if (last?.role === 'assistant') rows[rows.length - 1] = { ...last, landing: true }
  return rows
}
