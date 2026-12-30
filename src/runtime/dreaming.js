import { randomUUID } from 'node:crypto'
import { parseJsonReply } from '../../server/agent-v2/memory/extractionParse.js'
import { displayInboxTitle } from '../lib/home-board.js'
import { machineTimeZone } from '../vault/schedules.js'
import {
  listDreamNoteKeys,
  readDreamNote,
  writeDreamNote,
} from '../vault/dream-notes.js'
import { readBoardTitle } from './board-title.js'
import { closedDays, DREAM_MAX_FAILURES, dueDays, dueWeeks, localDay, longDay, shortDay, weekDays, weekTitle } from './dream-days.js'
import { gatherDay } from './dream-sources.js'
import { rebuildWorkspaceIndex } from './dream-workspace-index.js'
import { loadModelKeys } from './keys.js'
import { resolveConversationModel, resolveLocalLlmTarget } from './openaiCompatible.js'
import { chatFetchForTarget } from './byok/chatgpt-responses.js'
import { readTurnJournal, recordDream } from './turn-journal.js'

/**
 * Dreaming: time-based memory in place of per-turn fact extraction.
 *
 * - Daily: once a day is closed (04:00 the next morning, machine time zone),
 *   read that day's chronology and write ONE quiet note to the vault
 *   (`memory/days/YYYY-MM-DD.md`). No board card, no notification.
 * - Weekly: once a week is closed (Monday 04:00), read that week's daily
 *   notes (as they are now, edits included) and write `memory/weeks/YYYY-Www.md`.
 *
 * Runs inside the local job runner, only while it holds the jobs lease, so it
 * never double-runs and runs only while A6 is open. One model call per day and
 * per week. Days with no activity get no note. On failure no note is written;
 * the day is tried once more on the next launch. The journal gets counts only.
 */

export const DREAM_MAX_TOKENS = 2_000
export const DREAM_REASONING = Object.freeze({ effort: 'minimal' })
export const DREAM_TIMEOUT_MS = 90_000
const STATE_KEY = 'dream:state'
const ITEM_CHARS = 240
const MAX_ITEMS = 6
const MAX_DETAILS = 3
const MAX_WEEK_DETAILS = 4
const BOARD_ID = /^(home|daily-\d{4}-\d{2}-\d{2}|project-[a-z0-9._-]+)$/i
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/
const WEB_LINK = /^https?:\/\/[^\s<>()]+$/i

const DAILY_SECTIONS = [
  ['worked_on', 'What you worked on'],
  ['open_threads', 'Open threads / follow-ups'],
  ['decisions', 'Decisions'],
  ['remember', 'Things to remember'],
]
const WEEKLY_SECTIONS = [
  ['themes', 'Themes'],
  ['details', 'In detail'],
  ['progress', 'Progress'],
  ['recurring', 'Recurring'],
  ['faded', 'Faded'],
  ['open_threads', 'Open threads'],
]

const DAILY_PROMPT = `You write A6's quiet daily note: a short, factual record of one day of the person's work with Em (their thinking partner on a canvas). It is read back later as background, so keep it plain and zoomed out.

You get the day's conversations with Em across boards, counts of board changes, what is written on that day's daily board, and anything they asked Em to remember.

Reply with JSON only, no fence, no prose:
{"worked_on": [], "open_threads": [], "decisions": [], "remember": [], "details": [], "energy": ""}

Rules:
- Address the person as "you". Each item one short line, under 20 words. At most 5 items per list.
- worked_on: the topics and work of the day, zoomed out (group small things), but name the actual project, piece or person rather than a category. Most important first.
- open_threads: unfinished work, questions left open, follow-ups they or Em promised, with the time if one was given.
- decisions: only things the person clearly decided. Empty if none.
- remember: only facts or requests the person clearly stated for later (names, dates, "remember…", reminders). Never your inference.
- details: 1 to 3 concrete things from this day worth keeping exactly, so the day comes back when read later: something the person said (their words, in quotes), a name, a number or date, a link they shared, or a thing they made. Pick what was distinctive about this day, not what happens every day. Each is {"text": "...", "board": "the board id from the [board: ...] tag where it happened, or empty", "link": "a URL the person shared, copied exactly, or empty"}. Empty if nothing specific stood out.
- energy: their mood, setting or working mode ONLY if they said it themselves (e.g. "reading, tea, sketch mode"), in their words; otherwise "".
- Only what the person said or did, and what Em did at their request. Em's replies are context, not facts about the person.
- No advice, no praise, no interpretation, no board inventory.
- Do not think at length; answer directly.`

const WEEKLY_PROMPT = `You write A6's quiet weekly note from the week's daily notes. It is read back later as background: the zoomed-out view of the week.

Reply with JSON only, no fence, no prose:
{"themes": [], "details": [], "progress": [], "recurring": [], "faded": [], "open_threads": []}

Rules:
- Address the person as "you". Each item one short line, under 20 words. At most 5 items per list.
- The note keeps both levels: themes are the zoomed-out view; details carry the specifics.
- themes: the few threads that ran through the week, zoomed out: the patterns you notice looking back over the whole week (e.g. "Design leadership and the impact of AI on craft"). One thread per item.
- Every other list is concrete. Where the daily notes name the project, piece, person, number or quote, use it instead of a category: "Cut chapter 3 after Tuesday's read-through" beats "Writing progress".
- details: 2 to 4 moments that bring the week back: the most distinctive or consequential specifics in the daily notes (a quote, a name, a number, a link, a thing made). Not a restatement of a theme. Each is {"text": "...", "day": "YYYY-MM-DD", "link": "a link from that day's note, copied exactly, or empty"}. Empty if the notes have nothing specific.
- progress: what moved forward or was finished.
- recurring: what came back on more than one day.
- faded: what was active early in the week and then stopped appearing. Empty if nothing did.
- open_threads: still open at the end of the week, with dates if given.
- Use only what the daily notes say. No advice, no praise, no interpretation.
- Do not think at length; answer directly.`

function cleanItems(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' && value.trim() ? [value] : []
  return list
    .map((item) => (typeof item === 'string' ? item : item?.text || item?.content || ''))
    .map((item) => String(item).replace(/\s+/g, ' ').replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean)
    .map((item) => (item.length > ITEM_CHARS ? `${item.slice(0, ITEM_CHARS - 1)}…` : item))
    .slice(0, MAX_ITEMS)
}

function cleanLink(value) {
  const link = String(value || '').trim().replace(/[.,;]+$/, '')
  return WEB_LINK.test(link) ? link.slice(0, 400) : ''
}

/**
 * Details: a few concrete things worth keeping word for word, each with where
 * it happened (a board id on daily notes, a day on weekly notes) and a link.
 */
export function cleanDetails(value, max = MAX_DETAILS) {
  const list = Array.isArray(value) ? value : value ? [value] : []
  const out = []
  for (const item of list) {
    const raw = typeof item === 'string' ? { text: item } : item && typeof item === 'object' ? item : null
    if (!raw) continue
    const [text] = cleanItems([raw.text || raw.content || ''])
    if (!text) continue
    const board = String(raw.board || '').trim()
    const day = String(raw.day || '').trim()
    out.push({
      text,
      board: BOARD_ID.test(board) ? board : '',
      day: DAY_KEY.test(day) ? day : '',
      link: cleanLink(raw.link || raw.url),
    })
    if (out.length >= max) break
  }
  return out
}

/** Daily JSON shape → normalized, or null for the wrong shape. */
export function normalizeDaily(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const keys = [...DAILY_SECTIONS.map(([key]) => key), 'details', 'energy']
  if (!keys.some((key) => key in value)) return null
  const out = Object.fromEntries(DAILY_SECTIONS.map(([key]) => [key, cleanItems(value[key])]))
  out.details = cleanDetails(value.details)
  const energy = typeof value.energy === 'string' ? value.energy.replace(/\s+/g, ' ').trim().slice(0, 160) : ''
  out.energy = /^(none|n\/a|null|unknown|-)$/i.test(energy) ? '' : energy
  return out
}

export function normalizeWeekly(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (!WEEKLY_SECTIONS.some(([key]) => key in value)) return null
  return Object.fromEntries(WEEKLY_SECTIONS.map(([key]) => [key, key === 'details' ? cleanDetails(value[key], MAX_WEEK_DETAILS) : cleanItems(value[key])]))
}

/** Where the local runtime serves the app, for links in notes. */
export function runtimeOrigin(env = process.env) {
  return `http://${env.A6_HOST || '127.0.0.1'}:${env.A6_PORT || '7340'}`
}

function boardHref(board) {
  if (board === 'home') return '/home'
  if (board.startsWith('daily-')) return `/canvas/${board.slice(6)}`
  if (board.startsWith('project-')) return `/project/${board.slice(8)}`
  return null
}

function boardName(board, homeTitle) {
  if (board === 'home') return displayInboxTitle(homeTitle)
  if (board.startsWith('daily-')) return `${shortDay(board.slice(6))} board`
  return board.slice(8)
}

function a6PathLabel(pathname, homeTitle) {
  const project = pathname.match(/^\/project\/([^/]+)/)
  if (project) return decodeURIComponent(project[1])
  const daily = pathname.match(/^\/canvas\/(\d{4}-\d{2}-\d{2})/)
  if (daily) return `${shortDay(daily[1])} board`
  if (pathname === '/home') return displayInboxTitle(homeTitle)
  return null
}

function isA6LocalOrigin(url, origin) {
  if (!origin) return false
  try {
    return url.origin === new URL(origin).origin
  } catch {
    return false
  }
}

/** A link's short name: the board for an A6 link, the site for a web link. */
function linkName(link, { origin = runtimeOrigin(), homeTitle } = {}) {
  const raw = String(link || '').trim()
  const isRelative = raw.startsWith('/') && !raw.startsWith('//')
  try {
    const url = new URL(raw, origin || 'http://127.0.0.1:7340')
    if (isRelative || isA6LocalOrigin(url, origin)) {
      const board = a6PathLabel(url.pathname, homeTitle)
      if (board) return board
    }
    return isRelative ? 'link' : url.hostname.replace(/^www\./, '')
  } catch {
    return 'link'
  }
}

/** `text · [board](url) · [site](url)` — the text first, then where to find it. */
export function renderDetail(detail, { origin = runtimeOrigin(), homeTitle } = {}) {
  const parts = [detail.text]
  if (detail.day) parts.push(shortDay(detail.day))
  const href = detail.board ? boardHref(detail.board) : null
  if (href) parts.push(`[${boardName(detail.board, homeTitle)}](${origin}${href})`)
  if (detail.link) parts.push(`[${linkName(detail.link, { origin, homeTitle })}](${detail.link})`)
  return parts.join(' · ')
}

function renderSections(title, sections, data, options) {
  const blocks = [`# ${title}`]
  for (const [key, heading] of sections) {
    if (!data[key]?.length) continue
    const lines = key === 'details' ? data[key].map((detail) => renderDetail(detail, options)) : data[key]
    blocks.push(`## ${heading}\n${lines.map((item) => `- ${item}`).join('\n')}`)
  }
  return blocks
}

export function renderDailyBody(day, data, options = {}) {
  const blocks = renderSections(longDay(day), [...DAILY_SECTIONS, ['details', 'Details']], data, options)
  if (data.energy) blocks.push(`## Energy / mode\n${data.energy}`)
  return blocks.join('\n\n')
}

export function renderWeeklyBody(week, data, options = {}) {
  return renderSections(weekTitle(week), WEEKLY_SECTIONS, data, options).join('\n\n')
}

function hasContent(data) {
  return Object.values(data).some((value) => (Array.isArray(value) ? value.length : Boolean(value)))
}

function usageOf(body) {
  const usage = body?.usage || {}
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null)
  return { promptTokens: num(usage.prompt_tokens), completionTokens: num(usage.completion_tokens), costUsd: num(usage.cost) }
}

/**
 * One model call. OpenRouter gets minimal reasoning and a usage block (one
 * plain retry if the model rejects the reasoning setting); a local
 * OpenAI-compatible server gets a plain request.
 */
export async function callDreamModel({ target, fetchImpl, system, user, signal }) {
  const openrouter = target.kind === 'openrouter'
  const request = (withReasoning) => chatFetchForTarget(target, fetchImpl)(target.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {}),
      ...(openrouter ? { 'HTTP-Referer': 'https://a6.inc', 'X-Title': 'A6 dreaming' } : {}),
    },
    body: JSON.stringify({
      model: target.model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      max_tokens: DREAM_MAX_TOKENS,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      stream: false,
      ...(openrouter ? { usage: { include: true } } : {}),
      ...(openrouter && withReasoning ? { reasoning: DREAM_REASONING } : {}),
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(DREAM_TIMEOUT_MS)]) : AbortSignal.timeout(DREAM_TIMEOUT_MS),
  })
  let response = await request(true)
  if (openrouter && response.status === 400) response = await request(false)
  if (!response.ok) return { error: `http-${response.status}` }
  const body = await response.json().catch(() => null)
  const choice = body?.choices?.[0]
  const content = typeof choice?.message?.content === 'string' ? choice.message.content : ''
  return { content, finishReason: choice?.finish_reason || null, ...usageOf(body) }
}

function emptyState() {
  return { days: {}, weeks: {} }
}

export function createDreamer({
  vaultRoot,
  ctx = {},
  kv,
  timeZone = ctx.timeZone || machineTimeZone(),
  fetchImpl = ctx.dreamFetch,
  log = console,
} = {}) {
  const launchId = randomUUID()
  const env = ctx.env || process.env
  const localDayOf = (date) => localDay(date, timeZone)
  const controller = new AbortController()

  async function readState() {
    const raw = await kv.get(STATE_KEY).catch(() => null)
    return raw && typeof raw === 'object' ? { days: raw.days || {}, weeks: raw.weeks || {} } : emptyState()
  }

  async function saveEntry(scope, key, entry) {
    const state = await readState()
    state[scope][key] = { ...entry, at: new Date().toISOString() }
    // Keep the record small: the last 60 days and 20 weeks.
    for (const [bucket, keep] of [['days', 60], ['weeks', 20]]) {
      const keys = Object.keys(state[bucket]).sort()
      for (const old of keys.slice(0, Math.max(0, keys.length - keep))) delete state[bucket][old]
    }
    await kv.set(STATE_KEY, state)
  }

  async function modelTarget() {
    if (!fetchImpl) return { skip: 'no-model' }
    const keys = await loadModelKeys(vaultRoot, ctx)
    const target = resolveLocalLlmTarget(keys, env)
    if (!target?.url || (!target.apiKey && target.kind === 'openrouter')) return { skip: 'no-key' }
    const override = String(env.A6_DREAM_MODEL || '').trim()
    return { target: override ? { ...target, model: override } : { ...target, model: target.model || resolveConversationModel(keys, env) } }
  }

  /**
   * No note. The first failure is retried once on a later launch; the second
   * marks the day or week done-with-failure (`gave-up`) so nothing waits on it.
   */
  async function failed(scope, key, previous, row) {
    const failures = (previous?.failures || 0) + 1
    const final = failures >= DREAM_MAX_FAILURES
    await saveEntry(scope, key, { status: final ? 'gave-up' : 'failed', failures, launchId, reason: row.reason })
    await recordDream(vaultRoot, { ...row, status: 'failed', final }, ctx)
    log.warn?.(`[a6 dream] ${key} not written (${row.reason})${final ? ', giving up' : ', retry on next launch'}`)
    return final
  }

  const reasonOf = (error) => (error?.name === 'AbortError' || error?.name === 'TimeoutError' ? 'timeout' : 'exception')
  const origin = runtimeOrigin(env)
  async function renderOptions() {
    const homeTitle = await readBoardTitle(vaultRoot, 'home', ctx).catch(() => null)
    return { origin, homeTitle }
  }

  /**
   * One model call for a note, nothing written. Returns `{ status: 'ok', value }`,
   * `{ status: 'empty' }` (valid JSON, every list empty) or
   * `{ status: 'failed', reason }`, plus what it spent.
   */
  async function compose({ target, system, user, normalize }) {
    let reply
    try {
      reply = await callDreamModel({ target, fetchImpl, system, user, signal: controller.signal })
    } catch (error) {
      return { status: 'failed', reason: reasonOf(error), spend: {} }
    }
    const spend = { promptTokens: reply.promptTokens, completionTokens: reply.completionTokens, costUsd: reply.costUsd }
    if (reply.error) return { status: 'failed', reason: reply.error, spend }
    const parsed = parseJsonReply(reply.content, { finishReason: reply.finishReason, normalize })
    if (!parsed.ok) return { status: 'failed', reason: `parse-${parsed.why}`, spend }
    if (!hasContent(parsed.value)) return { status: 'empty', spend }
    return { status: 'ok', value: parsed.value, spend }
  }

  /** A day's note body, not written. `{ status, body?, gathered, spend, reason? }` */
  async function composeDay(day, { target, journal }) {
    const gathered = await gatherDay({ vaultRoot, ctx, day, timeZone, localDayOf, journal })
    if (gathered.empty) return { status: 'empty', gathered, spend: null }
    const result = await compose({ target, system: DAILY_PROMPT, user: gathered.text, normalize: normalizeDaily })
    return { ...result, gathered, body: result.value ? renderDailyBody(day, result.value, await renderOptions()) : null }
  }

  function weekInput(week, notes) {
    return [`Week: ${weekTitle(week)}`, ...notes.map(({ day, note }) => `=== ${shortDay(day)} (${day})${note.edited ? ' — edited by the person' : ''}\n${note.body.replace(/^# .*\n+/, '')}`)].join('\n\n')
  }

  /** A week's note body from the given daily notes, not written. */
  async function composeWeek(week, { target, notes }) {
    if (!notes.length) return { status: 'empty', spend: null, input: '' }
    const input = weekInput(week, notes)
    const result = await compose({ target, system: WEEKLY_PROMPT, user: input, normalize: normalizeWeekly })
    return { ...result, input, body: result.value ? renderWeeklyBody(week, result.value, await renderOptions()) : null }
  }

  async function dreamDay(day, { target, journal, previous }) {
    const started = Date.now()
    const result = await composeDay(day, { target, journal })
    const { gathered } = result
    if (!result.spend) {
      await saveEntry('days', day, { status: 'empty' })
      return { day, status: 'empty' }
    }
    const base = { scope: 'day', key: day, chats: gathered.counts.chats, boards: gathered.counts.boards, sources: gathered.counts.sources, inputChars: gathered.counts.chars }
    if (result.status === 'failed') {
      const final = await failed('days', day, previous, { ...base, ...result.spend, reason: result.reason, ms: Date.now() - started })
      return { day, status: 'failed', final }
    }
    if (result.status === 'empty') {
      await saveEntry('days', day, { status: 'empty' })
      await recordDream(vaultRoot, { ...base, ...result.spend, status: 'empty', ms: Date.now() - started }, ctx)
      return { day, status: 'empty' }
    }
    const written = await writeDreamNote(vaultRoot, day, {
      meta: { a6: 'daily-note', date: day, chats: gathered.counts.chats, boards: gathered.counts.boards, sources: gathered.counts.sources, generated_at: new Date().toISOString() },
      body: result.body,
    })
    const status = written.status === 'written' ? 'ok' : 'kept'
    await saveEntry('days', day, { status })
    await recordDream(vaultRoot, { ...base, ...result.spend, status, chars: written.chars, ms: Date.now() - started }, ctx)
    return { day, status }
  }

  async function readWeekNotes(week) {
    const notes = []
    for (const day of weekDays(week)) {
      const note = await readDreamNote(vaultRoot, day).catch(() => null)
      if (note?.body) notes.push({ day, note })
    }
    return notes
  }

  async function dreamWeek(week, { target, previous }) {
    const started = Date.now()
    const notes = await readWeekNotes(week)
    const result = await composeWeek(week, { target, notes })
    if (!result.spend) {
      await saveEntry('weeks', week, { status: 'empty' })
      return { week, status: 'empty' }
    }
    const base = { scope: 'week', key: week, days: notes.length, sources: notes.length, inputChars: result.input.length }
    if (result.status === 'failed') {
      const final = await failed('weeks', week, previous, { ...base, ...result.spend, reason: result.reason, ms: Date.now() - started })
      return { week, status: 'failed', final }
    }
    if (result.status === 'empty') {
      // Valid JSON with every list empty: nothing to roll up. Done, not a failure.
      await saveEntry('weeks', week, { status: 'empty' })
      await recordDream(vaultRoot, { ...base, ...result.spend, status: 'empty', ms: Date.now() - started }, ctx)
      return { week, status: 'empty' }
    }
    const written = await writeDreamNote(vaultRoot, week, {
      meta: { a6: 'weekly-note', week, days: notes.length, sources: notes.length, generated_at: new Date().toISOString() },
      body: result.body,
    })
    const status = written.status === 'written' ? 'ok' : 'kept'
    await saveEntry('weeks', week, { status })
    await recordDream(vaultRoot, { ...base, ...result.spend, status, chars: written.chars, ms: Date.now() - started }, ctx)
    return { week, status }
  }

  /**
   * Re-dream a past week as drafts, for comparing against the notes on disk.
   * Writes nothing to the vault, the dream state or the journal: each day of
   * the week is re-dreamed from its chronology (falling back to the note on
   * disk when the day has no chronology left or the call fails), then the week
   * is rolled up from those drafts. Returns the bodies; the caller saves them.
   */
  async function draftWeek(week) {
    const model = await modelTarget()
    if (model.skip) return { week, status: 'skipped', reason: model.skip }
    const journal = await readTurnJournal(vaultRoot, ctx).catch(() => [])
    const onDisk = new Map((await readWeekNotes(week)).map(({ day, note }) => [day, note]))
    const days = []
    const notes = []
    for (const day of weekDays(week)) {
      const result = await composeDay(day, { target: model.target, journal })
      const kept = onDisk.get(day)
      if (result.status === 'ok') {
        days.push({ day, status: 'drafted', body: result.body })
        notes.push({ day, note: { body: result.body, edited: false } })
      } else if (kept) {
        days.push({ day, status: result.status === 'failed' ? `kept (${result.reason})` : 'kept', body: kept.body })
        notes.push({ day, note: kept })
      } else if (result.status === 'failed') {
        days.push({ day, status: `failed (${result.reason})`, body: null })
      }
    }
    const weekly = await composeWeek(week, { target: model.target, notes })
    return {
      week,
      status: weekly.status,
      reason: weekly.reason || null,
      days,
      body: weekly.body || null,
      current: (await readDreamNote(vaultRoot, week).catch(() => null))?.body || null,
    }
  }

  async function refreshWorkspaceIndex(now) {
    if (controller.signal.aborted) return
    await rebuildWorkspaceIndex({ vaultRoot, now, timeZone }).catch(() => null)
  }

  /** Dream every closed day and week that is due. Never throws. */
  async function runDue(now = new Date()) {
    const results = []
    if (controller.signal.aborted) return results
    try {
      const state = await readState()
      const notes = await listDreamNoteKeys(vaultRoot)
      const days = dueDays({ now, timeZone, state, existingNotes: new Set(notes.days), launchId })
      const weeksDue = dueWeeks({ now, timeZone, state, existingNotes: new Set(notes.weeks), launchId })
      if (!days.length && !weeksDue.length) return results
      const model = await modelTarget()
      if (model.skip) return [{ status: 'skipped', reason: model.skip }]
      const journal = days.length ? await readTurnJournal(vaultRoot, ctx).catch(() => []) : []
      for (const day of days) {
        if (controller.signal.aborted) return results
        results.push(await dreamDay(day, { target: model.target, journal, previous: state.days[day] }))
      }
      // Roll a week up only once none of its days is still waiting on a retry
      // that can actually happen: a failed day with a retry left AND still inside
      // the daily catch-up window. A day that fell out of the window is never
      // retried, so the week does not wait for it (it would wait forever).
      const window = new Set(closedDays(now, timeZone))
      const pending = new Set()
      for (const [day, entry] of Object.entries(state.days)) {
        if (entry?.status === 'failed' && (entry.failures || 0) < DREAM_MAX_FAILURES && window.has(day)) pending.add(day)
      }
      for (const result of results) {
        if (result.status === 'failed' && !result.final) pending.add(result.day)
        else pending.delete(result.day)
      }
      for (const week of weeksDue) {
        if (controller.signal.aborted) return results
        if (weekDays(week).some((day) => pending.has(day))) continue
        results.push(await dreamWeek(week, { target: model.target, previous: state.weeks[week] }))
      }
      await refreshWorkspaceIndex(now)
    } catch (error) {
      log.warn?.(`[a6 dream] ${error.message}`)
    }
    return results
  }

  return {
    launchId,
    timeZone,
    runDue,
    draftWeek,
    /** A6 is closing: abort a model call in flight and start nothing new. */
    stop() {
      controller.abort()
    },
  }
}
