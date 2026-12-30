/**
 * Plain-text view of turn-journal rows: what Jev read, what Em saw and did.
 * Used by `npm run jev:watch`. Rows hold labels, counts and timings only,
 * never model text, so this prints nothing the journal does not already keep.
 * Lines beyond the core ones appear only when the row has something to say,
 * so old rows (without the newer fields) format as before.
 */

import { answerSpanMs } from './turn-quiet.js'

const FLOOR = 0.6

function pct(value) {
  if (typeof value !== 'number') return ''
  const mark = value < FLOOR ? ' – unsure' : ''
  return ` (${Math.round(value * 100)}%${mark})`
}

function read(label, confidence) {
  return label ? `${label}${pct(confidence)}` : '–'
}

function line(label, text) {
  return `  ${label.padEnd(9)}${text}`
}

function n(value) {
  return Number.isInteger(value) && value > 0 ? value : 0
}

/** 850 → "850 ms", 1234 → "1.2 s". */
function duration(ms) {
  if (!Number.isFinite(ms)) return '–'
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

function bytes(value) {
  if (!n(value)) return null
  return value < 1024 ? `${value} B` : `${Math.round(value / 1024)} KB`
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

/** "+2 added, 1 edited, 1 moved" – zero counts left out. */
function changeCounts(counts) {
  return [
    n(counts.added) && `+${counts.added} added`,
    n(counts.edited) && `${counts.edited} edited`,
    n(counts.moved) && `${counts.moved} moved`,
    n(counts.removed) && `${counts.removed} removed`,
    n(counts.connected) && `${counts.connected} connected`,
  ].filter(Boolean)
}

/** What changed on the board since Em's last reply. */
function sawLine(note) {
  if (!note) return null
  const changes = changeCounts(note)
  const parts = [`board: ${changes.length ? changes.join(', ') : 'no change'}`]
  if (note.selection) parts.push('selection')
  if (note.looking) parts.push('looking at area')
  return line('Saw', parts.join(' · '))
}

/** What the person changed while Em was working. */
function whileLine(note) {
  if (!note || !n(note.notes)) return null
  const changes = changeCounts(note)
  if (n(note.selection)) changes.push('selection')
  const what = changes.length ? changes.join(', ') : 'changes'
  return line('While', `you edited mid-turn: ${what} (${plural(note.notes, 'note')} to Em)`)
}

/** Em's edits from its last reply that did or did not reach the board. */
function editsLine(landed) {
  if (!landed || !n(landed.attempted)) return null
  const missing = n(landed.missing)
  const text = missing
    ? `last reply: ${missing} of ${landed.attempted} missing${landed.given ? ' (told Em)' : ''}`
    : `last reply: all ${landed.attempted} landed`
  return line('Edits', text)
}

/** Other boards touched recently, and whether Jev let Em see them. */
function elsewhereLine(note) {
  if (!note || !(n(note.boards) || n(note.yesterday))) return null
  const yesterday = n(note.yesterday) ? `, ${plural(note.yesterday, 'line')} of yesterday's chat` : ''
  const what = `${plural(n(note.boards), 'other board')}, ${plural(n(note.items), 'item')}${yesterday}`
  const why = note.reason === 'jev-doing' ? 'held: Jev read a board change' : note.reason === 'no-jev' ? 'Jev not back' : 'Jev read an open turn'
  return line('Others', `${what}   ${note.given ? 'given to Em' : 'not given'} (${why})`)
}

function glanceLine(glance) {
  if (!glance) return null
  const uses = [n(glance.auto) && `auto ${glance.auto}`, n(glance.tool) && `tool ${glance.tool}`].filter(Boolean)
  const trouble = [n(glance.refused) && `${glance.refused} refused`, n(glance.failed) && `${glance.failed} failed`].filter(Boolean)
  const parts = [
    `${uses.join(' · ') || 'none shown'}${trouble.length ? ` (${trouble.join(', ')})` : ''}`,
    bytes(glance.bytes),
    n(glance.renderMs) ? `${glance.renderMs} ms` : null,
    glance.keyIdsUsed ? 'Em used a tag id ✓' : null,
  ].filter(Boolean)
  return line('Glance', parts.join(' · '))
}

/** A turn sent from a comment pin on the board. */
function commentLine(comment) {
  if (!comment?.pin) return null
  return line('Comment', comment.anchored === 'shape' ? 'pinned on a shape (own thread)' : 'pinned on the board (own thread)')
}

function memoryLine(memory) {
  if (!memory) return null
  if (memory.error) return line('Memory', '✗ could not read memory')
  if (!n(memory.chars) && !memory.sections?.length) return null
  const from = memory.sections?.length ? ` from ${memory.sections.join(', ')}` : ''
  return line('Memory', [`${n(memory.chars).toLocaleString('en-US')} chars${from}`, memory.capped ? 'capped' : null].filter(Boolean).join(' · '))
}

function nodLine(nod) {
  if (!nod) return null
  const secs = (ms) => (Number.isFinite(ms) ? duration(ms) : '–')
  const real = Number.isFinite(nod.firstRealTextMs) ? ` · Em's first word ${secs(nod.firstRealTextMs)}` : ''
  if (nod.status === 'off') return line('Nod', 'off (A6_NOD=0)')
  if (nod.status === 'discarded') {
    return line('Nod', `discarded (${nod.source || 'none'}${Number.isFinite(nod.readyMs) ? `, ready ${secs(nod.readyMs)}` : ''})${real}`)
  }
  if (nod.status === 'retracted') {
    return line('Nod', `taken back ${secs(nod.shownMs)} (${nod.source || '–'}, ready ${secs(nod.readyMs)})${real}`)
  }
  const how = nod.status === 'fallback' ? 'fallback line' : 'shown'
  return line('Nod', `${how} ${secs(nod.shownMs)} (${nod.source || '–'}, ready ${secs(nod.readyMs)})${real}`)
}

/**
 * The quiet the person sat through: Em's own first word when the nod spoke
 * first, the longest stretch with no new words, and how long the answer took
 * to appear once it started (under a second reads as one block of text).
 */
function quietParts(row) {
  const own = row.nod?.status === 'shown' || row.nod?.status === 'fallback'
    ? row.nod.firstRealTextMs
    : null
  const span = answerSpanMs({
    firstRealTextMs: row.nod?.firstRealTextMs ?? null,
    firstContentMs: row.firstContentMs ?? null,
    lastContentMs: row.lastContentMs ?? null,
  })
  return [
    Number.isFinite(own) ? `Em's own ${duration(own)}` : null,
    Number.isFinite(row.longestQuietMs) ? `longest quiet ${duration(row.longestQuietMs)}` : null,
    Number.isFinite(span) ? `answer over ${duration(span)}` : null,
  ]
}

function timingLine(row, j) {
  const head = j
    ? `Jev ${j.jevMs ?? '–'} ms, waited ${j.waitMs ?? 0}/${j.budgetMs ?? '–'} ms${j.prefetch ? `, prefetch ${j.prefetch}` : ''}; turn ${row.ms ?? '–'} ms`
    : `turn ${row.ms ?? '–'} ms`
  const extra = [
    Number.isFinite(row.firstProgressMs) ? `first sign ${duration(row.firstProgressMs)}` : null,
    Number.isFinite(row.firstContentMs) ? `first word ${duration(row.firstContentMs)}` : null,
    ...quietParts(row),
    n(row.rounds) ? plural(row.rounds, 'round') : null,
    row.stopped ? 'stopped' : null,
  ].filter(Boolean)
  return line('Timing', [head, ...extra].join(' · '))
}

const SPLIT_LABELS = { deep_research: 'deep' }

/** {fast: .4, deliberate: .35} → "fast 40 · deliberate 35"; sorted, under 5% dropped. Empty when no split. */
function splitText(split) {
  if (!split || typeof split !== 'object') return ''
  return Object.entries(split)
    .filter(([, p]) => typeof p === 'number' && p >= 0.05)
    .sort((a, b) => b[1] - a[1])
    .map(([label, p]) => `${SPLIT_LABELS[label] || label} ${Math.round(p * 100)}`)
    .join(' · ')
}

function jevLines(j) {
  if (j.status === 'late' && !j.jevEffort) {
    return [line('Jev', `too late (budget ${j.budgetMs ?? '–'} ms) – nothing to show for this turn`)]
  }
  if (j.status === 'skipped') {
    // The loop logged that it started without Jev: no key, or the env switch.
    return [
      line('Jev', 'off (no OpenRouter key, or A6_JEV_PREFLIGHT=0)'),
      line('Effort', `${j.keywordEffort || '–'} (keywords only)   Em ran at: ${j.reasoningMode || '–'}`),
    ]
  }
  const effort = j.jevEffort
    ? `${j.keywordEffort || '–'} → Jev says ${read(j.jevEffort, j.confidence)}${j.applied ? '  ✓ used' : j.status === 'late' ? '  · arrived late, not used' : '  · not used'}`
    : `${j.keywordEffort || '–'} (Jev ${j.status})`
  const effortSplit = splitText(j.probabilities?.effort)
  const boardSplit = splitText(j.probabilities?.board)
  return [
    line('Posture', `${read(j.posture, j.postureConfidence)}   Movement ${read(j.movement, j.movementConfidence)}   (logged only)`),
    line('Board', `${read(j.board, j.boardConfidence)}${j.boardHeld ? `   held ${j.boardHeld} forced tool round(s)` : ''}${boardSplit ? `   split ${boardSplit}` : ''}`),
    line('Effort', `${effort}   Em ran at: ${j.reasoningMode || '–'}${effortSplit ? `   split ${effortSplit}` : ''}`),
    line('Intent', `${j.intent || '–'}   Skill ${j.skill || '–'}   (logged only)`),
  ]
}

export function formatJevTurn(row) {
  const time = new Date(row.at).toLocaleTimeString()
  const lines = [`${time}  "${row.userPreview || ''}"`]
  const j = row.jev
  // No `jev` on a turn row means the turn ended before Em's loop reported
  // back (it failed first). That says nothing about the key or the env switch.
  lines.push(...(j ? jevLines(j) : [line('Jev', 'not run for this turn')]))
  lines.push(...[
    commentLine(row.comment),
    sawLine(row.boardNote),
    whileLine(row.boardWhileWorking),
    editsLine(row.editsLanded),
    glanceLine(row.glance),
    elsewhereLine(row.elsewhere),
    memoryLine(row.memory),
    nodLine(row.nod),
  ].filter(Boolean))
  lines.push(timingLine(row, j))
  lines.push(line('Em did', `${row.tools?.length ? row.tools.join(', ') : 'talk only'}${row.ok === false ? `   ✗ ${row.error || 'failed'}` : ''}`))
  return lines.join('\n')
}

/** 850 → "850 chars", 1834 → "1.8k chars". */
function charCount(value) {
  const c = n(value)
  return c < 1000 ? `${c} chars` : `${(c / 1000).toFixed(1)}k chars`
}

/**
 * One line for a `kind: 'dream'` row (a daily or weekly note), e.g.
 * `Dreamed  2026-09-27 · 14 chats · 1.8k chars · $0.004`.
 */
export function formatDreamRow(row) {
  const what = row.scope === 'week' ? `week ${row.key || '?'}` : (row.key || '?')
  if (row.status === 'failed') return `Dream    ✗ ${what} not written${row.reason ? ` (${row.reason})` : ''}${row.final ? ' · gave up' : ''}`
  if (row.status === 'kept') return `Dreamed  ${what} · kept your edited note`
  if (row.status === 'empty') return `Dreamed  ${what} · nothing worth a note`
  const parts = [
    `Dreamed  ${what}`,
    row.scope === 'week' ? plural(n(row.days), 'day') : plural(n(row.chats), 'chat'),
    charCount(row.chars),
    typeof row.costUsd === 'number' ? `$${row.costUsd.toFixed(3)}` : null,
  ].filter(Boolean)
  return parts.join(' · ')
}

/**
 * Journal lines (JSONL strings) → the blocks the watcher prints. A turn row
 * starts a new block; a dream row is its own line. Per-turn `learn` rows from
 * older builds (per-turn extraction is off), other kinds and unreadable lines
 * are skipped.
 */
export function renderJournalLines(lines) {
  const out = []
  for (const text of lines) {
    let row
    try {
      row = JSON.parse(text)
    } catch {
      continue
    }
    if (!row || typeof row !== 'object') continue
    if (!row.kind) out.push(`\n${formatJevTurn(row)}`)
    else if (row.kind === 'dream') out.push(`\n${formatDreamRow(row)}`)
  }
  return out
}

/** Index of the line where the last `count` turn rows begin (dream rows ride along). */
export function lastTurnsStart(lines, count = 5) {
  let seen = 0
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!/"kind":/.test(lines[i]) && ++seen === count) return i
  }
  return 0
}
