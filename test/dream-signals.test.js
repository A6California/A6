import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.js'
import { dreamRun, formatDreamAudit, formatDreamRun, formatDreamStatus } from '../src/commands/dream.js'
import { initVault } from '../src/commands/init.js'
import { recordError } from '../src/lib/error-journal.js'
import { appDataPaths, vaultPaths } from '../src/lib/paths.js'
import { isBoardEditTool } from '../src/runtime/dream-sources.js'
import {
  analyzeFactHygiene,
  extractWorkflowTokens,
  harvestDreamSignals,
  inspectDreamStatus,
  resolveFeedbackRatings,
} from '../src/runtime/dream-signals.js'
import { appendTurnJournal, recordDream } from '../src/runtime/turn-journal.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { writeDreamNote } from '../src/vault/dream-notes.js'
import { writeJsonl } from '../src/vault/memory.js'
import { appendFeedbackLog } from '../server/local-stubs/feedbackLogStore.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const OSLO = 'Europe/Oslo'
const clean = []
afterEach(async () => {
  while (clean.length) await clean.pop()()
})

async function makeVault() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  return t
}

function makeIo(cwd, env) {
  let out = ''
  let err = ''
  return {
    cwd,
    env,
    stdout: { write: (s) => { out += s } },
    stderr: { write: (s) => { err += s } },
    read: () => ({ out, err }),
  }
}

describe('board edit tool matching', () => {
  it('recognizes empowered and legacy board-edit tools while ignoring read-only tools', () => {
    expect(isBoardEditTool('change_board')).toBe(true)
    expect(isBoardEditTool('canvas_bash_apply')).toBe(true)
    expect(isBoardEditTool('create_canvas_image')).toBe(true)
    expect(isBoardEditTool('mind_map')).toBe(true)
    expect(isBoardEditTool('canvas_bash')).toBe(false)
    expect(isBoardEditTool('observe_canvas')).toBe(false)
    expect(isBoardEditTool('glance')).toBe(false)
    expect(isBoardEditTool('web_search')).toBe(false)
  })
})

describe('feedback resolution', () => {
  it('merges follow-up notes onto thumbs-down ratings and drops cleared ratings', () => {
    const resolved = resolveFeedbackRatings([
      { messageId: 'm1', sessionId: 'home', turnId: '11111111-1111-4111-8111-111111111111', verdict: 'down', reaction: 'down', on: true, timestamp: '2026-11-20T10:00:00Z' },
      { messageId: 'm1', sessionId: 'home', turnId: '11111111-1111-4111-8111-111111111111', verdict: 'down', reaction: 'down', on: true, note: 'Cards overlapped the frame', timestamp: '2026-11-20T10:00:20Z' },
      { messageId: 'm2', sessionId: 'home', verdict: 'down', reaction: 'down', on: true, timestamp: '2026-11-20T11:00:00Z' },
      { messageId: 'm2', sessionId: 'home', verdict: 'cleared', reaction: 'down', on: false, timestamp: '2026-11-20T11:00:05Z' },
      { messageId: 'm3', sessionId: 'home', verdict: 'up', reaction: 'up', on: true, timestamp: '2026-11-20T12:00:00Z' },
    ])
    expect(resolved.thumbsDown).toBe(1)
    expect(resolved.thumbsUp).toBe(1)
    expect(resolved.cleared).toBe(1)
    expect(resolved.active.find((r) => r.messageId === 'm1')?.note).toBe('Cards overlapped the frame')
  })
})

describe('deterministic Stage-1 dream signal harvester', () => {
  it('harvests friction turns, follow-up corrections, heavy re-edits, workflows, fact hygiene, errors, and dream status', async () => {
    const t = await makeVault()
    const now = new Date('2026-11-30T10:00:00Z')
    const turnDownId = '11111111-1111-4111-8111-111111111111'
    const turnUpId = '22222222-2222-4222-8222-222222222222'
    const feedbackPath = appDataPaths(t.vault, t.ctx.env, t.ctx.platform).feedback

    // Day 1: clean workflow occurrence #1 + 👍 (proactive skill_preload must NOT count as friction)
    await appendTurnJournal(t.vault, {
      turnId: turnUpId,
      surfaceId: 'daily-2026-11-24',
      userMessage: 'Summarize my Monday standup notes into three priority cards on the board',
      ok: true,
      profile: 'empowered',
      tools: ['change_board'],
      corrections: { skill_preload: 1 },
      rounds: 2,
      ms: 2400,
      now: new Date('2026-11-24T09:00:00Z'),
    }, t.ctx)

    // Day 2: friction turn — thumbs_down, edits_missing, loop_corrections, glance_failed + deep/slow performance signals
    await appendTurnJournal(t.vault, {
      turnId: turnDownId,
      surfaceId: 'project-launch',
      userMessage: 'Arrange the timeline frames into two clean columns',
      ok: true,
      profile: 'empowered',
      tools: ['change_board', 'glance'],
      skills: [{ id: 'compose-layout', by: 'model' }],
      editsLanded: { given: true, attempted: 4, confirmed: 2, missing: 2 },
      corrections: { skill_preload: 1, unconfirmed_claim: 2 },
      glance: { auto: 1, failed: 1 },
      rounds: 8,
      longestQuietMs: 32_500,
      ms: 35_000,
      now: new Date('2026-11-25T14:00:00Z'),
    }, t.ctx)

    // Immediate follow-up on same surface: heavy manual re-edit + explicit user correction phrase
    await appendTurnJournal(t.vault, {
      surfaceId: 'project-launch',
      userMessage: 'No, that overlapped the header and was way too cramped',
      ok: true,
      profile: 'empowered',
      tools: ['change_board'],
      boardNote: { given: true, removed: 3, edited: 2, moved: 1 },
      rounds: 1,
      ms: 1500,
      now: new Date('2026-11-25T14:03:00Z'),
    }, t.ctx)

    // Day 3: failed + stopped turn
    await appendTurnJournal(t.vault, {
      surfaceId: 'home',
      userMessage: 'Research pricing benchmarks for ceramics studios',
      ok: false,
      stopped: true,
      error: 'request aborted',
      profile: 'empowered',
      tools: ['web_search'],
      rounds: 2,
      ms: 9000,
      now: new Date('2026-11-26T11:00:00Z'),
    }, t.ctx)

    // Day 4: clean workflow occurrence #2 (matches Day 1 across >= 2 distinct days!)
    await appendTurnJournal(t.vault, {
      surfaceId: 'daily-2026-11-27',
      userMessage: 'Summarize my standup meeting notes into three priority cards on the board',
      ok: true,
      profile: 'empowered',
      tools: ['change_board'],
      rounds: 2,
      ms: 2100,
      now: new Date('2026-11-27T09:15:00Z'),
    }, t.ctx)

    // Greetings / short turns should never become workflow candidates
    await appendTurnJournal(t.vault, { surfaceId: 'home', userMessage: 'thanks!', ok: true, profile: 'empowered', now: new Date('2026-11-24T12:00:00Z') }, t.ctx)
    await appendTurnJournal(t.vault, { surfaceId: 'home', userMessage: 'thanks!', ok: true, profile: 'empowered', now: new Date('2026-11-27T12:00:00Z') }, t.ctx)

    // Feedback rows: 👎 with note + 👍 + unmatched older 👎
    await appendFeedbackLog({
      messageId: 'msg-down-1',
      sessionId: 'project-launch',
      turnId: turnDownId,
      kind: 'rating',
      verdict: 'down',
      reaction: 'down',
      on: true,
      note: 'Frames overlapped and two cards vanished',
    }, { path: feedbackPath, now: () => new Date('2026-11-25T14:01:00Z') })
    await appendFeedbackLog({
      messageId: 'msg-up-1',
      sessionId: 'daily-2026-11-24',
      turnId: turnUpId,
      kind: 'rating',
      verdict: 'up',
      reaction: 'up',
      on: true,
    }, { path: feedbackPath, now: () => new Date('2026-11-24T09:02:00Z') })
    await appendFeedbackLog({
      messageId: 'msg-orphan-down',
      sessionId: 'home',
      kind: 'rating',
      verdict: 'down',
      reaction: 'down',
      on: true,
      note: 'Older reply outside turn journal',
    }, { path: feedbackPath, now: () => new Date('2026-11-22T09:00:00Z') })

    // Facts: duplicate pair, stale reminder, legacy inferred row, and enough explicit facts to trigger over-budget (> 640 chars)
    await writeJsonl(vaultPaths(t.vault).facts, [
      { id: 'f1', type: 'preference', source: 'explicit_tool', content: 'Prefer concise plain prose replies without bulleted lists or bold headings', createdAt: '2026-11-01T10:00:00Z' },
      { id: 'f2', type: 'preference', source: 'explicit_tool', content: 'Prefer concise plain prose replies without bulleted lists and bold headings', createdAt: '2026-11-10T10:00:00Z' },
      { id: 'f3', type: 'goal', source: 'explicit_tool', content: 'Ship the autumn release with clean navigation, clear visual hierarchy, and reliable local backup across all beta testers', createdAt: '2026-11-12T10:00:00Z' },
      { id: 'f4', type: 'identity', source: 'explicit_tool', content: 'Design founder working on spatial thinking tools and local-first creative software', createdAt: '2026-11-14T10:00:00Z' },
      { id: 'f4b', type: 'goal', source: 'explicit_tool', content: 'Prepare the spring studio retrospective with clear photographs, firing logs, and glaze recipes across stoneware tests', createdAt: '2026-11-15T10:00:00Z' },
      { id: 'f4c', type: 'note', source: 'explicit_tool', content: 'Keep design critiques grounded in concrete layout craft, typography contrast, spacing rhythm, and honest trade-offs', createdAt: '2026-11-16T10:00:00Z' },
      { id: 'f4d', type: 'note', source: 'explicit_tool', content: 'Use metric units (millimeters, grams, Celsius) across studio recipes, kiln schedules, and packaging notes', createdAt: '2026-11-17T10:00:00Z' },
      { id: 'f5', type: 'reminder', source: 'explicit_tool', content: 'Follow up with kiln technician about glaze schedule', executed: false, createdAt: '2026-11-01T10:00:00Z' },
      { id: 'f6', type: 'preference', source: 'turn_processor', content: 'Legacy inferred preference', createdAt: '2026-10-01T10:00:00Z' },
    ])

    // Runtime error
    recordError(t.vault, { type: 'TypeError', message: 'Cannot read property x of undefined', source: 'runtime' }, t.ctx, new Date('2026-11-28T10:00:00Z'))

    // Dream note (one unedited, one hand-edited) + dream journal row + local trace file
    await writeDreamNote(t.vault, '2026-11-28', { meta: { a6: 'daily-note', date: '2026-11-28' }, body: '# Sat\n\n## What you worked on\n- Layout polish' })
    await writeFile(join(vaultPaths(t.vault).memory, 'days', '2026-11-27.md'), '# Edited by hand\n\nMy own words\n')
    await recordDream(t.vault, { scope: 'day', key: '2026-11-28', status: 'ok', sources: 4, chars: 320, ms: 900, promptTokens: 800, completionTokens: 150, costUsd: 0.002 }, t.ctx)
    const traceDir = appDataPaths(t.vault, t.ctx.env, t.ctx.platform).traces
    await mkdir(traceDir, { recursive: true })
    await writeFile(join(traceDir, 'trace-1.json'), '{}')

    const report = await harvestDreamSignals({ vaultRoot: t.vault, ctx: t.ctx, days: 14, now, timeZone: OSLO })

    expect(report.summary.turns).toBe(7)
    expect(report.summary.boardEditTurns).toBe(4)
    expect(report.summary.thumbsUp).toBe(1)
    expect(report.summary.thumbsDown).toBe(2)
    expect(report.summary.errors).toBe(1)

    // Hard friction detectors all fired on the right turns (latency/depth kept separate)
    expect(report.friction.countsByReason).toEqual({
      thumbs_down: 2,
      edits_missing: 1,
      loop_corrections: 1,
      glance_failed: 1,
      heavy_user_reedit: 1,
      follow_up_correction: 1,
      turn_failed: 1,
      user_stopped: 1,
    })
    expect(report.performance.highRoundTurns).toBe(1)
    expect(report.performance.slowQuietTurns).toBe(1)
    expect(report.performance.maxMs).toBe(35_000)
    expect(report.friction.topTurns[0].turnId).toBe(turnDownId)
    expect(report.friction.topTurns[0].note).toBe('Frames overlapped and two cards vanished')
    expect(report.friction.topTurns[0].followUpPreview).toContain('overlapped the header')
    expect(report.friction.topTurns[0].reedit).toEqual({ removed: 3, edited: 2, moved: 1 })
    expect(report.friction.topCorrections).toEqual([{ name: 'unconfirmed_claim', fires: 2, turns: 1 }])
    expect(report.friction.topFrictionTools.some((item) => item.tool === 'change_board')).toBe(true)
    expect(report.friction.topFrictionSkills).toEqual([{ id: 'compose-layout', frictionTurns: 1, totalTurns: 1, frictionRate: 1 }])
    expect(report.friction.unmatchedDown).toHaveLength(1)

    // Multi-day clean workflow candidate detected; greetings excluded
    expect(report.workflows).toHaveLength(1)
    expect(report.workflows[0].distinctDays).toBe(2)
    expect(report.workflows[0].count).toBe(2)
    expect(report.workflows[0].label).toContain('standup')

    // Fact hygiene
    expect(report.factHygiene.duplicatePairs).toHaveLength(1)
    expect(report.factHygiene.staleReminders).toHaveLength(1)
    expect(report.factHygiene.collaboratorOverBudget).toBe(true)
    expect(report.factHygiene.collaboratorDroppedFacts).toBeGreaterThan(0)
    expect(report.factHygiene.legacyInferred).toBe(1)

    // Dreaming health
    expect(report.dreaming.notes.days).toBe(2)
    expect(report.dreaming.notes.editedDays).toBe(1)
    expect(report.dreaming.spend.runs).toBe(1)
    expect(report.dreaming.spend.totalCostUsd).toBe(0.002)
    expect(report.dreaming.tracesAvailable).toBe(1)
    expect(report.dreaming.due.days).toContain('2026-11-29')

    // Human-readable formatter covers every section cleanly
    const text = formatDreamAudit(report)
    expect(text).toContain('A6 Dream Audit')
    expect(text).toContain('Friction signals')
    expect(text).toContain('Repeated workflow candidates')
    expect(text).toContain('OVER BUDGET')
    expect(text).toContain('Dreaming health')
  })

  it('handles an empty vault cleanly without writing any files', async () => {
    const t = await makeVault()
    const report = await harvestDreamSignals({ vaultRoot: t.vault, ctx: t.ctx, now: new Date('2026-11-30T10:00:00Z'), timeZone: OSLO })
    expect(report.summary.turns).toBe(0)
    expect(report.friction.frictionTurns).toBe(0)
    expect(report.workflows).toEqual([])
    expect(report.factHygiene.duplicatePairs).toEqual([])
    expect(report.errors.total).toBe(0)
    expect(formatDreamStatus(report.dreaming)).toContain('A6 Dreaming Status')
  })

  it('tracks failed and gave-up entries from dream:state in inspectDreamStatus', async () => {
    const t = await makeVault()
    const kv = createVaultKv(t.vault, t.ctx)
    await kv.set('dream:state', {
      days: {
        '2026-11-28': { status: 'failed', failures: 1, reason: 'timeout' },
        '2026-11-27': { status: 'gave-up', failures: 2, reason: 'http-500' },
      },
      weeks: {},
    })
    const status = await inspectDreamStatus({ vaultRoot: t.vault, ctx: t.ctx, now: new Date('2026-11-30T10:00:00Z'), timeZone: OSLO })
    expect(status.state.failedDays).toEqual([{ key: '2026-11-28', reason: 'timeout', failures: 1 }])
    expect(status.state.gaveUpDays).toEqual([{ key: '2026-11-27', reason: 'http-500', failures: 2 }])
  })
})

describe('a6 dream CLI', () => {
  it('runs a6 dream audit and status in text and --json modes', async () => {
    const t = await makeVault()
    await appendTurnJournal(t.vault, {
      surfaceId: 'home',
      userMessage: 'Build a diagram',
      ok: false,
      error: 'tool failed',
      tools: ['change_board'],
      now: new Date(),
    }, t.ctx)

    const auditIo = makeIo(t.root, t.env)
    expect(await runCli(['dream', 'audit', '--days', '7', '--json', '--vault', t.vault], auditIo)).toBe(0)
    const audit = JSON.parse(auditIo.read().out)
    expect(audit.window.days).toBe(7)
    expect(audit.summary.turns).toBe(1)
    expect(audit.friction.countsByReason.turn_failed).toBe(1)

    // tempCtx sets A6_DREAMING=0 by default; check both off and on
    const statusOffIo = makeIo(t.root, t.env)
    expect(await runCli(['dream', 'status', '--json', '--vault', t.vault], statusOffIo)).toBe(0)
    expect(JSON.parse(statusOffIo.read().out).enabled).toBe(false)

    const statusOnIo = makeIo(t.root, { ...t.env, A6_DREAMING: '1' })
    expect(await runCli(['dream', 'status', '--json', '--vault', t.vault], statusOnIo)).toBe(0)
    expect(JSON.parse(statusOnIo.read().out).enabled).toBe(true)

    const textAuditIo = makeIo(t.root, t.env)
    expect(await runCli(['dream', 'audit', '--days=7', `--vault=${t.vault}`], textAuditIo)).toBe(0)
    expect(textAuditIo.read().out).toContain('turn_failed: 1')

    const positionalIo = makeIo(t.root, t.env)
    expect(await runCli(['dream', 'status', '--json', t.vault], positionalIo)).toBe(0)
    expect(JSON.parse(positionalIo.read().out).notes.days).toBe(0)

    const badDaysIo = makeIo(t.root, t.env)
    expect(await runCli(['dream', 'audit', '--days', '0', '--vault', t.vault], badDaysIo)).toBe(1)
    expect(badDaysIo.read().err).toContain('--days')

    const usageIo = makeIo(t.root, t.env)
    expect(await runCli(['dream'], usageIo)).toBe(1)
    expect(usageIo.read().err).toContain('a6 dream audit')
  })

  it('runs a6 dream run and reports skipped when no model key is set', async () => {
    const t = await makeVault()
    const runIo = makeIo(t.root, t.env)
    expect(await runCli(['dream', 'run', '--vault', t.vault], runIo)).toBe(1)
    expect(runIo.read().out).toContain('add a model key')

    expect(formatDreamRun([])).toContain('Nothing due')
    expect(formatDreamRun([{ day: '2026-11-29', status: 'ok' }])).toContain('2026-11-29 [day] ok')

    // With a mocked fetch and key, dreamRun executes due days cleanly
    const results = await dreamRun(t.vault, { now: new Date('2026-11-30T10:00:00Z'), timeZone: OSLO }, {
      ...t.ctx,
      env: { ...t.ctx.env, A6_OPENROUTER_API_KEY: 'test-key' },
      dreamFetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }),
      }),
    })
    expect(results.length).toBeGreaterThan(0)
    expect(results.every((r) => r.status === 'empty')).toBe(true)
  })
})

describe('fact hygiene and token helpers', () => {
  it('preserves words ending in -ss and avoids mangling -es endings', () => {
    const tokens = extractWorkflowTokens('Search across all boards for meeting notes and frames')
    expect(tokens).toContain('across')
    expect(tokens).toContain('note')
    expect(tokens).toContain('frame')
    expect(tokens).not.toContain('acros')
  })

  it('ignores inactive facts and detects exact duplicates', () => {
    const nowMs = Date.parse('2026-11-30T00:00:00Z')
    const out = analyzeFactHygiene([
      { id: 'a', type: 'note', source: 'user', status: 'active', content: 'Always use plain prose in Em replies' },
      { id: 'b', type: 'note', source: 'user', status: 'active', content: 'Always use plain prose in Em replies' },
      { id: 'c', type: 'note', source: 'user', status: 'dismissed', content: 'Always use plain prose in Em replies' },
    ], nowMs)
    expect(out.activeCount).toBe(2)
    expect(out.duplicatePairs).toHaveLength(1)
    expect(out.duplicatePairs[0].similarity).toBe(1)
  })
})
