import { resolve } from 'node:path'
import { defaultVaultPath } from '../lib/paths.js'
import { createDreamer } from '../runtime/dreaming.js'
import { runFactHygiene, synthesizePlaybook } from '../runtime/dream-playbook.js'
import { reflectAsPartner } from '../runtime/dream-reflection.js'
import { DEFAULT_AUDIT_DAYS, harvestDreamSignals, inspectDreamStatus } from '../runtime/dream-signals.js'
import { rebuildWorkspaceIndex } from '../runtime/dream-workspace-index.js'
import { createVaultKv } from '../runtime/vault-kv.js'
import { revertPlaybook } from '../vault/dream-artifacts.js'

function pct(rate) {
  return `${Math.round((Number(rate) || 0) * 100)}%`
}

function usd(amount) {
  const n = Number(amount) || 0
  return `$${n.toFixed(n > 0 && n < 0.01 ? 4 : 3)}`
}

function clip(text, max = 90) {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function formatSummaryBlock(report) {
  const s = report.summary
  return [
    `A6 Dream Audit — last ${report.window.days} days (${report.window.from} to ${report.window.to}, ${report.window.timeZone})`,
    `Read-only deterministic scan (0 model calls, nothing written).`,
    '',
    'Summary',
    `  Turns: ${s.turns} across ${s.activeDays} active day(s) (${s.boardEditTurns} Em board-edit turns)`,
    `  Friction turns: ${s.frictionTurns} (${pct(s.frictionRate)}) · 👍 ${s.thumbsUp} · 👎 ${s.thumbsDown} · Runtime errors: ${s.errors}`,
    `  Saved skills: ${s.savedSkills} · Repeated workflow candidates: ${s.workflowCandidates}`,
  ]
}

function formatFrictionBreakdown(friction) {
  const lines = ['', 'Friction signals']
  const reasons = Object.entries(friction.countsByReason).sort((a, b) => b[1] - a[1])
  if (!reasons.length) {
    lines.push('  None detected in this window.')
    return lines
  }
  for (const [reason, count] of reasons) lines.push(`  - ${reason}: ${count}`)
  if (friction.topCorrections.length) {
    const items = friction.topCorrections.slice(0, 5).map((c) => `${c.name} (${c.fires}× / ${c.turns}t)`)
    lines.push(`  Loop corrections: ${items.join(', ')}`)
  }
  if (friction.topFrictionTools.length) {
    const items = friction.topFrictionTools.slice(0, 5).map((t) => `${t.tool} ${t.frictionTurns}/${t.totalTurns} (${pct(t.frictionRate)})`)
    lines.push(`  Tools on friction turns: ${items.join(', ')}`)
  }
  if (friction.topFrictionSkills.length) {
    const items = friction.topFrictionSkills.slice(0, 5).map((s) => `${s.id} ${s.frictionTurns}/${s.totalTurns} (${pct(s.frictionRate)})`)
    lines.push(`  Skills on friction turns: ${items.join(', ')}`)
  }
  return lines
}

function formatFrictionTurnLine(turn) {
  const extras = []
  if (turn.note) extras.push(`👎 "${clip(turn.note, 70)}"`)
  if (turn.followUpPreview) extras.push(`follow-up: "${clip(turn.followUpPreview, 60)}"`)
  if (turn.error) extras.push(`err: ${clip(turn.error, 60)}`)
  const tail = extras.length ? ` — ${extras.join(' · ')}` : ''
  const preview = turn.userPreview ? ` "${clip(turn.userPreview, 65)}"` : ''
  return `  - [${turn.day}] ${turn.surfaceId} (${turn.reasons.join(', ')})${preview}${tail}`
}

function formatTopTurns(friction) {
  if (!friction.topTurns.length && !friction.unmatchedDown.length) return []
  const lines = ['', `Highest-friction turns (top ${Math.min(8, friction.topTurns.length)})`]
  for (const turn of friction.topTurns.slice(0, 8)) lines.push(formatFrictionTurnLine(turn))
  if (friction.unmatchedDown.length) {
    lines.push(`  (${friction.unmatchedDown.length} older 👎 rating(s) outside retained turn journal)`)
  }
  return lines
}

function formatWorkflows(workflows) {
  const lines = ['', 'Repeated workflow candidates (>= 2 days, clean turns)']
  if (!workflows.length) {
    lines.push('  None yet.')
    return lines
  }
  for (const item of workflows.slice(0, 6)) {
    const skillTag = item.existingSkill ? ` [covered by skill: ${item.existingSkill}]` : ''
    lines.push(`  - "${item.label}" — ${item.count} turns across ${item.distinctDays} days${skillTag}`)
    if (item.samples[0]) lines.push(`      e.g. "${clip(item.samples[0], 85)}"`)
  }
  return lines
}

function sec(ms) {
  if (!Number.isFinite(ms)) return '—'
  return `${(ms / 1000).toFixed(1)}s`
}

function formatPerformanceBlock(perf) {
  if (!perf || perf.p50Ms == null) return []
  return [
    '',
    'Latency & depth (tracked apart from friction)',
    `  Turn time: p50 ${sec(perf.p50Ms)} · p90 ${sec(perf.p90Ms)} · max ${sec(perf.maxMs)}`,
    `  Deep turns (>= 8 rounds): ${perf.highRoundTurns} · Long quiet pauses (>= 30s): ${perf.slowQuietTurns}`,
  ]
}

function formatFactHygiene(hygiene) {
  const dropped = hygiene.collaboratorDroppedFacts > 0 ? `, ~${hygiene.collaboratorDroppedFacts} cut per turn` : ''
  const lines = [
    '',
    'Memory & fact hygiene',
    `  Active facts: ${hygiene.activeExplicit} explicit (${hygiene.collaboratorChars}/${hygiene.collaboratorBudget} chars${hygiene.collaboratorOverBudget ? ` — OVER BUDGET${dropped}` : ''}) · ${hygiene.activeReminders} reminders (${hygiene.remindersChars}/${hygiene.remindersBudget} chars${hygiene.remindersOverBudget ? ' — OVER BUDGET' : ''})`,
  ]
  if (hygiene.legacyInferred) lines.push(`  Legacy auto-extracted rows still active: ${hygiene.legacyInferred}`)
  if (hygiene.duplicatePairs.length) {
    lines.push(`  Near-duplicate fact pairs: ${hygiene.duplicatePairs.length}`)
    for (const pair of hygiene.duplicatePairs.slice(0, 3)) {
      lines.push(`    · (${pair.similarity}) "${clip(pair.a.text, 45)}" ↔ "${clip(pair.b.text, 45)}"`)
    }
  }
  if (hygiene.staleReminders.length) {
    lines.push(`  Stale reminders (>= 14d): ${hygiene.staleReminders.length}`)
    for (const r of hygiene.staleReminders.slice(0, 3)) {
      lines.push(`    · (${r.ageDays}d) "${clip(r.text, 70)}"`)
    }
  }
  return lines
}

function formatErrorsBlock(errors) {
  if (!errors.total) return []
  const lines = ['', `Runtime errors (${errors.total} total, ${errors.uniqueFingerprints} unique)`]
  for (const row of errors.top) {
    lines.push(`  - ${row.count}× ${row.type}: ${clip(row.message, 80)}`)
  }
  return lines
}

function formatDreamHealthBlock(dreaming) {
  const { notes, due, state, spend, tracesAvailable } = dreaming
  const lines = [
    '',
    'Dreaming health',
    `  Enabled: ${dreaming.enabled ? 'yes' : 'no (A6_DREAMING=0)'}${dreaming.modelOverride ? ` · model: ${dreaming.modelOverride}` : ''}`,
    `  Notes on disk: ${notes.days} daily (${notes.editedDays} edited, latest ${notes.latestDay || 'none'}) · ${notes.weeks} weekly (${notes.editedWeeks} edited, latest ${notes.latestWeek || 'none'})`,
    `  Due now: ${due.days.length} day(s)${due.days.length ? ` [${due.days.join(', ')}]` : ''} · ${due.weeks.length} week(s)${due.weeks.length ? ` [${due.weeks.join(', ')}]` : ''}`,
    `  Journaled runs: ${spend.runs} (ok ${spend.ok}, empty ${spend.empty}, kept ${spend.kept}, failed ${spend.failed}) · spend ${usd(spend.totalCostUsd)}`,
  ]
  const issues = state.failedDays.length + state.gaveUpDays.length + state.failedWeeks.length + state.gaveUpWeeks.length
  if (issues) {
    lines.push(`  Failures in state: ${state.failedDays.length} retrying day(s), ${state.gaveUpDays.length} gave-up day(s), ${state.failedWeeks.length} retrying week(s), ${state.gaveUpWeeks.length} gave-up week(s)`)
  }
  if (tracesAvailable) lines.push(`  Local Beta traces on disk: ${tracesAvailable}`)
  return lines
}

export function formatDreamAudit(report) {
  return [
    ...formatSummaryBlock(report),
    ...formatFrictionBreakdown(report.friction),
    ...formatTopTurns(report.friction),
    ...formatPerformanceBlock(report.performance),
    ...formatWorkflows(report.workflows),
    ...formatFactHygiene(report.factHygiene),
    ...formatErrorsBlock(report.errors),
    ...formatDreamHealthBlock(report.dreaming),
  ].join('\n')
}

export function formatDreamStatus(status) {
  const lines = [
    `A6 Dreaming Status (${status.timeZone})`,
    ...formatDreamHealthBlock(status).slice(2),
  ]
  if (status.recentRuns.length) {
    lines.push('', 'Recent dream runs')
    for (const run of status.recentRuns.slice(0, 6)) {
      const reason = run.reason ? ` (${run.reason})` : ''
      const cost = run.costUsd != null ? ` · ${usd(run.costUsd)}` : ''
      lines.push(`  - ${run.key} [${run.scope}] ${run.status}${reason} · ${run.sources} sources · ${run.chars} chars${cost}`)
    }
  }
  return lines.join('\n')
}

export function formatDreamRun(results) {
  if (!results.length) return 'Nothing due — all closed days and weeks are up to date.'
  if (results[0]?.status === 'skipped') {
    const reason = results[0].reason
    return reason === 'no-key'
      ? 'Skipped: add a model key in A6 Settings first.'
      : `Skipped (${reason || 'unavailable'}).`
  }
  const lines = [`Ran ${results.length} dream pass(es):`]
  for (const r of results) {
    const key = r.day || r.week || 'unknown'
    const scope = r.week ? 'week' : 'day'
    lines.push(`  - ${key} [${scope}] ${r.status}${r.final ? ' (gave up)' : ''}`)
  }
  return lines.join('\n')
}

export async function dreamAudit(vaultRoot, options = {}, ctx = {}) {
  return harvestDreamSignals({ vaultRoot, ctx, ...options })
}

export async function dreamStatus(vaultRoot, options = {}, ctx = {}) {
  return inspectDreamStatus({ vaultRoot, ctx, ...options })
}

export async function dreamRun(vaultRoot, { now = new Date(), timeZone } = {}, ctx = {}) {
  const dreamer = createDreamer({
    vaultRoot,
    ctx,
    kv: createVaultKv(vaultRoot, ctx),
    fetchImpl: ctx.dreamFetch || fetch,
    ...(timeZone ? { timeZone } : {}),
    log: { warn: () => {} },
  })
  return dreamer.runDue(now)
}

function parseDaysOption(args) {
  const eqIndex = args.findIndex((a) => a.startsWith('--days='))
  if (eqIndex >= 0) {
    const raw = args.splice(eqIndex, 1)[0].slice('--days='.length)
    return parsePositiveDays(raw)
  }
  const idx = args.indexOf('--days')
  if (idx === -1) return { days: DEFAULT_AUDIT_DAYS }
  const raw = args[idx + 1]
  args.splice(idx, 2)
  return parsePositiveDays(raw)
}

function parsePositiveDays(raw) {
  const n = Number(raw)
  if (!raw || !Number.isInteger(n) || n < 1 || n > 365) {
    return { error: '--days must be a whole number between 1 and 365' }
  }
  return { days: n }
}

function parseVaultFlag(args, cwd, env) {
  const eqIdx = args.findIndex((a) => a.startsWith('--vault='))
  if (eqIdx >= 0) {
    const value = args.splice(eqIdx, 1)[0].slice('--vault='.length)
    if (value) return resolve(cwd, value)
  }
  const idx = args.indexOf('--vault')
  if (idx >= 0) {
    const value = args[idx + 1]
    args.splice(idx, 2)
    if (value) return resolve(cwd, value)
  }
  if (env.A6_VAULT) return resolve(env.A6_VAULT)
  const positional = args.find((a) => !a.startsWith('-'))
  if (positional) return resolve(cwd, positional)
  return resolve(cwd, defaultVaultPath(env.HOME))
}

function takeBoolFlag(args, name) {
  const idx = args.indexOf(name)
  if (idx === -1) return false
  args.splice(idx, 1)
  return true
}

function formatDreamIndex(result) {
  const c = result.counts
  return [
    `Workspace index: ${result.status} (${c.projects} projects, ${c.dailies} recent daily boards, ${c.openThreads} open threads, ${c.skills} saved skills)`,
    result.status === 'dry-run' ? `\n${result.body}` : 'Saved to memory/workspace-index.md (mounted in canvas_bash at /canvases/memory/index.md).',
  ].join('\n')
}

function formatDreamPlaybook(result) {
  if (result.status === 'reverted') return `Reverted memory/em-playbook.md to previous version (${result.chars} chars).`
  if (result.status === 'no-backup') return 'No previous playbook backup to revert to.'
  if (result.status === 'kept-edited') return 'Kept your hand-edited memory/em-playbook.md unchanged.'
  if (result.status === 'no-signals') return 'No trusted preferences, 👎 notes, corrections, or multi-day workflows to synthesize yet.'
  if (result.status === 'skipped') {
    return result.reason === 'no-key' ? 'Skipped: add a model key in A6 Settings first.' : `Skipped (${result.reason}).`
  }
  if (result.status === 'failed') return `Playbook synthesis failed (${result.reason}).`
  const head = result.status === 'dry-run'
    ? `Playbook dry-run from ${result.signalCount} trusted signal(s) (not written):`
    : `Playbook ${result.status} from ${result.signalCount} trusted signal(s) → memory/em-playbook.md:`
  return `${head}\n\n${result.body || '(empty)'}`
}

function formatDreamHygiene(result) {
  const lines = [
    `Fact hygiene (${result.applied ? 'applied' : 'dry-run — pass --apply to archive'})`,
    `  Active facts: ${result.beforeActive} → ${result.afterActive} (${result.totalArchived} archived: ${result.duplicateArchives.length} duplicate, ${result.legacyArchives.length} legacy inferred)`,
  ]
  for (const item of [...result.duplicateArchives, ...result.legacyArchives].slice(0, 8)) {
    lines.push(`  - [${item.reason}] (${item.type || 'fact'}) "${clip(item.text, 75)}"`)
  }
  return lines.join('\n')
}

async function handleIndex({ folder, dryRun, json, write }) {
  const result = await rebuildWorkspaceIndex({ vaultRoot: folder, write: !dryRun })
  write(json ? JSON.stringify(result, null, 2) : formatDreamIndex(result))
  return 0
}

async function handlePlaybook({ folder, days, dryRun, revert, json, ctx, write }) {
  const result = revert
    ? await revertPlaybook(folder)
    : await synthesizePlaybook({ vaultRoot: folder, ctx, days, dryRun })
  write(json ? JSON.stringify(result, null, 2) : formatDreamPlaybook(result))
  return ['skipped', 'failed', 'no-backup'].includes(result.status) ? 1 : 0
}

async function handleHygiene({ folder, apply, json, ctx, write }) {
  const result = await runFactHygiene({ vaultRoot: folder, ctx, apply })
  write(json ? JSON.stringify(result, null, 2) : formatDreamHygiene(result))
  return 0
}

function formatDreamReflect(result) {
  if (result.status === 'no-signals') return 'No recent ratings, projects, open threads, or preferences to reflect on yet.'
  if (result.status === 'skipped') {
    return result.reason === 'no-key' ? 'Skipped: add a model key in A6 Settings first.' : `Skipped (${result.reason}).`
  }
  if (result.status === 'failed') return `Weekly reflection failed (${result.reason}).`
  const r = result.reflection || {}
  const lines = [
    `Thought-partner reflection dry-run from ${result.signalCount} signal(s) (read-only — nothing written or injected):`,
    '',
    `Where Em helped most:`,
    `  ${r.whereEmHelped || '(none)'}`,
    '',
    `One gentle lens to try next week:`,
    `  ${r.gentleHypothesis || '(none)'}`,
  ]
  if (r.evidence?.length) {
    lines.push('', 'Grounded in:')
    for (const item of r.evidence) lines.push(`  - ${item}`)
  }
  return lines.join('\n')
}

async function handleReflect({ folder, days, json, ctx, write }) {
  const result = await reflectAsPartner({ vaultRoot: folder, ctx, days })
  write(json ? JSON.stringify(result, null, 2) : formatDreamReflect(result))
  return ['skipped', 'failed'].includes(result.status) ? 1 : 0
}

const DREAM_USAGE = 'a6 dream audit [--days N] | status | run | index [--dry-run] | playbook [--dry-run|--revert] | hygiene [--apply] | reflect [--days N]   ([--json] [--vault dir])'

const DREAM_HANDLERS = {
  audit: async ({ folder, days, json, ctx, write }) => {
    const report = await dreamAudit(folder, { days }, ctx)
    write(json ? JSON.stringify(report, null, 2) : formatDreamAudit(report))
    return 0
  },
  status: async ({ folder, json, ctx, write }) => {
    const status = await dreamStatus(folder, {}, ctx)
    write(json ? JSON.stringify(status, null, 2) : formatDreamStatus(status))
    return 0
  },
  run: async ({ folder, json, ctx, write }) => {
    const results = await dreamRun(folder, {}, ctx)
    write(json ? JSON.stringify({ results }, null, 2) : formatDreamRun(results))
    return results[0]?.status === 'skipped' ? 1 : 0
  },
  index: handleIndex,
  playbook: handlePlaybook,
  hygiene: handleHygiene,
  reflect: handleReflect,
}

export async function runDreamCli(argv, io, ctx) {
  const args = [...argv]
  const sub = args.shift()
  const write = (s) => io.stdout.write(`${s}\n`)
  const err = (s) => io.stderr.write(`${s}\n`)
  const json = takeBoolFlag(args, '--json')
  const dryRun = takeBoolFlag(args, '--dry-run')
  const revert = takeBoolFlag(args, '--revert')
  const apply = takeBoolFlag(args, '--apply')
  const daysOpt = parseDaysOption(args)
  if (daysOpt.error) {
    err(daysOpt.error)
    return 1
  }
  const handler = DREAM_HANDLERS[sub]
  if (!handler) {
    err(DREAM_USAGE)
    return 1
  }
  const folder = parseVaultFlag(args, io.cwd, io.env)
  return handler({ folder, days: daysOpt.days, dryRun, revert, apply, json, ctx, write })
}
