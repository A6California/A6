import { LIVING_WORK_CONTEXT_PREAMBLE } from '../../server/agent-v2/living-work/projections.js'
import { eligibleRelationshipFacts } from '../../server/agent-v2/living-work/relationshipProjection.js'
import { rewriteBoardClaims } from '../../server/agent-v2/memory/optionAMilestone.js'
import { readPlaybook, readWorkspaceIndex, workspaceIndexToc } from '../vault/dream-artifacts.js'
import { listDreamNoteKeys, noteSections, readDreamNote } from '../vault/dream-notes.js'
import { machineTimeZone } from '../vault/schedules.js'
import { isoWeekKey, localDay, shiftDay, shortDay, weekDays } from './dream-days.js'
import { formatRecentVoiceGistText } from './voice-gist.js'

/**
 * Em's memory at the start of each turn, from vault files only.
 *
 * - Last week: the latest complete weekly note (`memory/weeks/`).
 * - This week so far: bullets from this week's daily notes, Monday up to
 *   (not including) yesterday. No model call.
 * - Yesterday: the latest daily note before today (`memory/days/`).
 * - Collaborator context: what the person asked Em to remember (explicit
 *   memory saves, or facts they approved).
 * - Reminders.
 *
 * Notes are read as they are on disk, so a note the person edited is what Em
 * sees. Nothing is extracted per turn any more: the daily and weekly dreams
 * (dreaming.js) write the notes in the background. The budget stays close to
 * what the old block used in practice. Only counts leave this module for the
 * turn journal — never memory text.
 */

export const MEMORY_RECALL_CHAR_BUDGET = 1_850
export const MEMORY_SECTION_CAPS = Object.freeze({
  week: 400,
  yesterday: 400,
  collaborator: 640,
  reminders: 220,
  playbook: 600,
  workspace_index: 320,
  voice: 220,
})
const SECTION_CAPS = MEMORY_SECTION_CAPS
const THIS_WEEK_MAX_BULLETS = 6
const THIS_WEEK_HEADING = '## This week so far (daily notes)'
/** A "yesterday" older than this is not worth the space. */
const YESTERDAY_MAX_AGE_DAYS = 7
const WEEKLY_MAX_AGE_DAYS = 14

// Open threads right after themes: when the cap bites, what is still open matters more than what recurred.
const WEEK_LINES = [
  ['themes', 'Themes'],
  ['open threads', 'Open'],
  ['in detail', 'Detail'],
  ['progress', 'Progress'],
  ['recurring', 'Recurring'],
  ['faded', 'Faded'],
]
const DAY_LINES = [
  ['what you worked on', 'Worked on'],
  ['open threads / follow-ups', 'Open'],
  ['details', 'Detail'],
  ['decisions', 'Decided'],
  ['things to remember', 'Remember'],
  ['energy / mode', 'Mode'],
]

/** Note text for Em: markdown links become their names and A6's own URLs drop out (Em has the board ids). */
function clean(text) {
  return String(text || '')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, name, url) => (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url) ? name : `${name} (${url})`))
    .replace(/\s+/g, ' ')
    .trim()
}

/** Keep whole lines until the cap; cut the last one on a word if nothing fits. */
function capLines(lines, cap) {
  const out = []
  let used = 0
  for (const line of lines) {
    if (used + line.length + 1 > cap) {
      if (!out.length) out.push(`${line.slice(0, Math.max(0, cap - 1)).replace(/\s+\S*$/, '')}…`)
      break
    }
    out.push(line)
    used += line.length + 1
  }
  return out.join('\n')
}

/** Known headings → compact "Label: a; b" lines. A note the person rewrote freely falls back to its text. */
export function condenseNote(body, labels) {
  const sections = noteSections(body)
  const lines = []
  for (const [heading, label] of labels) {
    const items = sections.get(heading)
    if (items?.length) lines.push(`${label}: ${items.map(clean).join('; ')}`)
  }
  if (lines.length) return lines
  const free = [...sections.values()].flat().map(clean).filter(Boolean)
  return free.length ? [free.join(' ')] : []
}

function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)
}

async function lastWeekSection(vaultRoot, { today, weeks }) {
  const thisWeek = isoWeekKey(today)
  const latestWeekly = [...weeks].reverse().find((week) => week < thisWeek
    && daysBetween(weekDays(week)[6], today) <= WEEKLY_MAX_AGE_DAYS)
  if (!latestWeekly) return null
  const note = await readDreamNote(vaultRoot, latestWeekly).catch(() => null)
  const lines = note ? condenseNote(note.body, WEEK_LINES) : []
  if (!lines.length) return null
  return { heading: `## Last week (${latestWeekly}, weekly note)`, text: capLines(lines, SECTION_CAPS.week) }
}

/**
 * This week's daily notes from Monday up to (not including) yesterday, with no
 * model call: their "What you worked on" and "Open threads" bullets, deduped,
 * most recent first, at most THIS_WEEK_MAX_BULLETS. Empty on Monday and Tuesday.
 * Returns bullet lines; the caller trims them to fit the budget.
 */
export async function thisWeekSoFarBullets(vaultRoot, { today, days, yesterdayKey }) {
  const thisWeek = weekDays(isoWeekKey(today))
  const earlier = days
    .filter((day) => thisWeek.includes(day) && day < today && day !== yesterdayKey && (!yesterdayKey || day < yesterdayKey))
    .sort()
    .reverse()
  const seen = new Set()
  const bullets = []
  for (const day of earlier) {
    const note = await readDreamNote(vaultRoot, day).catch(() => null)
    if (!note) continue
    const sections = noteSections(note.body)
    const weekday = shortDay(day).slice(0, 3)
    const items = [
      ...(sections.get('what you worked on') || []).map((item) => [item, weekday]),
      ...(sections.get('open threads / follow-ups') || []).map((item) => [item, `${weekday}, open`]),
    ]
    for (const [item, tag] of items) {
      const text = clean(item)
      const dedupe = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
      if (!text || seen.has(dedupe)) continue
      seen.add(dedupe)
      bullets.push(`- ${tag}: ${text.length > 140 ? `${text.slice(0, 139)}…` : text}`)
      if (bullets.length >= THIS_WEEK_MAX_BULLETS) return bullets
    }
  }
  return bullets
}

async function yesterdaySection(vaultRoot, { today, days }) {
  const key = [...days].reverse().find((day) => day < today && daysBetween(day, today) <= YESTERDAY_MAX_AGE_DAYS)
  if (!key) return { key: null, section: null }
  const note = await readDreamNote(vaultRoot, key).catch(() => null)
  const lines = note ? condenseNote(note.body, DAY_LINES) : []
  if (!lines.length) return { key, section: null }
  const label = key === shiftDay(today, -1) ? 'Yesterday' : 'Last active day'
  return {
    key,
    section: { heading: `## ${label} (${shortDay(key)}, daily note)`, text: capLines(lines, SECTION_CAPS.yesterday) },
  }
}

const INACTIVE = new Set(['dismissed', 'archived', 'inactive', 'excluded', 'rejected', 'deleted', 'disabled', 'superseded'])

/** Facts the person asked for: explicit saves and approved facts. Reminders go in their own section. */
export function explicitMemories(facts = []) {
  const explicit = (facts || []).filter((fact) => {
    if (!fact || fact.type === 'reminder') return false
    const source = String(fact.source || '').toLowerCase()
    const status = String(fact.status || 'active').toLowerCase()
    if (INACTIVE.has(status)) return false
    return ['user', 'explicit_tool'].includes(source) || status === 'approved' || fact.pinned === true
  })
  // Person facts in the shared projection's order first, then goals and notes, newest first.
  const person = eligibleRelationshipFacts(explicit)
  const rest = explicit
    .filter((fact) => ['goal', 'note'].includes(fact.type))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
  return [...person, ...rest]
}

function factLines(facts) {
  return facts.map((fact) => {
    const prefix = fact.type === 'preference' ? 'Preference: ' : fact.type === 'goal' ? 'Goal: ' : ''
    return `- ${prefix}${clean(fact.content ?? fact.text).slice(0, 200)}`
  })
}

function assemble(sections) {
  const notesLine = sections.some((s) => ['week', 'this_week', 'yesterday'].includes(s.name))
    ? '\nDaily and weekly notes summarize past days; they are not the live board. For detail, canvas_bash searches text across other boards and past conversations.'
    : ''
  const blocks = sections.map((section) => `${section.heading}\n${rewriteBoardClaims(section.text)}`)
  return `${LIVING_WORK_CONTEXT_PREAMBLE}${notesLine}\n\n${blocks.join('\n\n')}`
}

function playbookLines(body) {
  return String(body || '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^#\s/.test(line))
    .map(clean)
    .filter(Boolean)
}

async function agentArtifactSections(vaultRoot) {
  const [playbook, index] = await Promise.all([
    readPlaybook(vaultRoot).catch(() => null),
    readWorkspaceIndex(vaultRoot).catch(() => null),
  ])
  const out = []
  if (playbook?.body) {
    const lines = playbookLines(playbook.body)
    if (lines.length) {
      out.push({
        name: 'playbook',
        heading: '## Working Style (learned playbook)',
        text: capLines(lines, SECTION_CAPS.playbook),
      })
    }
  }
  if (index?.body) {
    out.push({
      name: 'workspace_index',
      heading: '## Workspace Map',
      text: workspaceIndexToc(index.body, SECTION_CAPS.workspace_index),
    })
  }
  return out
}

function trimMemorySections(sections, thisWeek, initialBullets) {
  let bullets = initialBullets
  let text = assemble(sections)
  let capped = false
  const drop = (name) => {
    const at = sections.findIndex((section) => section.name === name)
    if (at >= 0) sections.splice(at, 1)
  }
  if (text.length > MEMORY_RECALL_CHAR_BUDGET && sections.some((section) => section.name === 'voice')) {
    drop('voice')
    capped = true
    text = assemble(sections)
  }
  while (text.length > MEMORY_RECALL_CHAR_BUDGET && bullets.length) {
    bullets = bullets.slice(0, -1)
    thisWeek.text = bullets.join('\n')
    if (!bullets.length) drop('this_week')
    capped = true
    text = assemble(sections)
  }
  for (const name of ['week', 'yesterday']) {
    if (text.length <= MEMORY_RECALL_CHAR_BUDGET) break
    if (!sections.some((section) => section.name === name)) continue
    drop(name)
    capped = true
    text = assemble(sections)
  }
  return { text, capped }
}

function appendOptionalSections(sections, { remembered, reminders, voiceGist }) {
  if (remembered.length) {
    sections.push({
      name: 'collaborator',
      heading: '## Collaborator Context\nWhat they asked you to remember.',
      text: capLines(factLines(remembered), SECTION_CAPS.collaborator),
    })
  }
  if (reminders.length) {
    sections.push({
      name: 'reminders',
      heading: '## Reminders (from previous sessions)\nDo not act on them or announce them unless the current message asks.',
      text: capLines(reminders.slice(0, 5).map((fact) => `- ${clean(fact.content ?? fact.text).slice(0, 200)}`), SECTION_CAPS.reminders),
    })
  }
  if (voiceGist) {
    sections.push({
      name: 'voice',
      heading: '## Recent voice call\nBrief gist from a recent spoken session (not the live board).',
      text: voiceGist,
    })
  }
}

/**
 * @returns {Promise<{ text: string, stats: { chars: number, sections: string[], capped: boolean, error?: true } }>}
 */
export async function buildLocalMemoryPrompt({ vaultRoot, surfaceStore, userId = 'local', surfaceId = null, now = new Date(), timeZone = machineTimeZone(), ctx = {} }) {
  try {
    const today = localDay(now, timeZone)
    const skipVoiceGist = surfaceId === ''
    const [notes, facts, artifacts, voiceGist] = await Promise.all([
      listDreamNoteKeys(vaultRoot).catch(() => ({ days: [], weeks: [] })),
      surfaceStore ? surfaceStore.getFacts(userId).catch(() => []) : [],
      agentArtifactSections(vaultRoot),
      skipVoiceGist
        ? ''
        : formatRecentVoiceGistText(vaultRoot, { surfaceId, maxChars: SECTION_CAPS.voice, now: now.getTime() }, ctx).catch(() => ''),
    ])
    const yesterday = await yesterdaySection(vaultRoot, { today, days: notes.days })
    const lastWeek = await lastWeekSection(vaultRoot, { today, weeks: notes.weeks })
    const thisWeekBullets = await thisWeekSoFarBullets(vaultRoot, { today, days: notes.days, yesterdayKey: yesterday.key })
    const remembered = explicitMemories(facts)
    const reminders = (facts || []).filter((fact) => fact?.type === 'reminder' && !fact.executed)

    const sections = [...artifacts]
    if (lastWeek) sections.push({ name: 'week', ...lastWeek })
    const thisWeek = { name: 'this_week', heading: THIS_WEEK_HEADING, text: thisWeekBullets.join('\n') }
    if (thisWeekBullets.length) sections.push(thisWeek)
    if (yesterday.section) sections.push({ name: 'yesterday', ...yesterday.section })
    appendOptionalSections(sections, { remembered, reminders, voiceGist })
    if (!sections.length) return { text: '', stats: { chars: 0, sections: [], capped: false } }

    const { text, capped } = trimMemorySections(sections, thisWeek, thisWeekBullets)
    return { text, stats: { chars: text.length, sections: sections.map((s) => s.name), capped } }
  } catch {
    return { text: '', stats: { chars: 0, sections: [], capped: false, error: true } }
  }
}
