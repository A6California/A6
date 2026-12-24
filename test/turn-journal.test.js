import { describe, expect, it, afterEach } from 'vitest'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { initVault } from '../src/commands/init.js'
import { doctor } from '../src/commands/doctor.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { vaultPaths } from '../src/lib/paths.js'
import {
  appendTurnJournal,
  buildTurnRecord,
  previewUserText,
  readTurnJournal,
  recordEmTurn,
  threadRelpath,
  turnJournalPath,
} from '../src/runtime/turn-journal.js'
import { rmTempRoot, tempCtx } from './helpers.js'

async function readSse(port, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  const events = text
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => {
      try { return JSON.parse(line.slice(6)) } catch { return { raw: line } }
    })
  return { status: res.status, events }
}

describe('turn journal', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  it('stores a preview and thread pointer, not the conversation', () => {
    const long = `${'cluster the sketches '.repeat(20)}end`
    const row = buildTurnRecord({
      surfaceId: 'home',
      userMessage: long,
      ok: true,
      tools: ['update_shape', 'update_shape'],
      rounds: 3,
      shapeCount: 12,
      historyCount: 5,
      ms: 842,
    })
    expect(row.thread).toBe('threads/home.jsonl')
    expect(row.tools).toEqual(['update_shape'])
    expect(row.userPreview.length).toBeLessThanOrEqual(previewUserText(long).length)
    expect(row.userPreview.endsWith('…')).toBe(true)
    expect(JSON.stringify(row)).not.toMatch(/role/)
    expect(row).not.toHaveProperty('conversation')
    expect(row).not.toHaveProperty('prompt')
    expect(threadRelpath('daily-2026-09-06')).toBe('threads/daily-2026-09-06.jsonl')
  })

  it('keeps only compact Jev diagnostics, never model text or errors', () => {
    const row = buildTurnRecord({
      jev: {
        status: 'upgrade', applied: true, keywordEffort: 'fast', jevEffort: 'deep_research',
        confidence: 0.93456, error: 'private request text', intent: 'private user text',
        arm: 'assist', modelEffort: 'high', waitMs: 217, budgetMs: 300, jevMs: 228, firstModelMs: 229,
        board: 'none', boardConfidence: 0.98765, boardHeld: 1,
      },
      reasoningMode: 'deep_research',
      firstProgressMs: 230,
      firstContentMs: 1250,
    })
    expect(row.jev).toEqual({
      status: 'upgrade', applied: true, keywordEffort: 'fast', jevEffort: 'deep_research',
      confidence: 0.935, reasoningMode: 'deep_research',
      arm: 'assist', modelEffort: 'high', waitMs: 217, budgetMs: 300, jevMs: 228, firstModelMs: 229,
      board: 'none', boardConfidence: 0.988, boardHeld: 1,
      intent: null, skill: null, posture: null, postureConfidence: null, movement: null, movementConfidence: null,
      probabilities: null,
    })
    expect(row.firstContentMs).toBe(1250)
    expect(row.firstProgressMs).toBe(230)
    expect(JSON.stringify(row)).not.toMatch(/private/)
  })

  it('journals the Jev split with known labels only, clamped to 2 decimals', () => {
    const row = buildTurnRecord({
      jev: {
        status: 'keep',
        probabilities: {
          effort: { fast: 0.301, deliberate: 0.339, deep_research: 0.36, 'private user text': 0.5 },
          board: { none: 1.4, look: -1, change: 'x' },
          skill: { anything: 1 },
          posture: 'bad',
        },
      },
    })
    expect(row.jev.probabilities).toEqual({
      effort: { fast: 0.3, deliberate: 0.34, deep_research: 0.36 },
      board: { none: 1, look: 0 },
    })
    expect(JSON.stringify(row)).not.toMatch(/private/)
    expect(buildTurnRecord({ jev: { status: 'keep' } }).jev.probabilities).toBeNull()
  })

  it('keeps the logged-only Jev reads as labels, never free text', () => {
    const row = buildTurnRecord({
      jev: {
        status: 'keep', intent: 'informational', skill: 'board-synthesis',
        posture: 'exploring', postureConfidence: 0.8123, movement: 'active', movementConfidence: 0.9,
      },
    })
    expect(row.jev).toMatchObject({
      intent: 'informational', skill: 'board-synthesis',
      posture: 'exploring', postureConfidence: 0.812, movement: 'active', movementConfidence: 0.9,
    })
    const bad = buildTurnRecord({
      jev: { status: 'keep', skill: 'Private User Text', posture: 'private', postureConfidence: 3, movement: 'lots' },
    })
    expect(bad.jev).toMatchObject({ skill: null, posture: null, postureConfidence: null, movement: null })
    expect(JSON.stringify(bad)).not.toMatch(/rivate/)
  })

  it('drops unknown board labels and bad counts', () => {
    const row = buildTurnRecord({
      jev: { status: 'keep', board: 'private user text', boardConfidence: 2, boardHeld: -1 },
    })
    expect(row.jev).toMatchObject({ board: null, boardConfidence: null, boardHeld: 0 })
  })

  it('logs the board note as counts only, and omits it when there was no mark', () => {
    const row = buildTurnRecord({
      boardNote: { given: true, added: 3, connected: 2, removed: -2, edited: 1.5, moved: 1, selection: true, looking: true, text: 'Ferry at 9' },
    })
    expect(row.boardNote).toEqual({ given: true, changes: 7, added: 3, connected: 2, removed: 0, edited: 0, moved: 1, selection: true, looking: true })
    expect(buildTurnRecord({})).not.toHaveProperty('boardNote')
  })

  it('logs the skills a turn loaded and who picked each, ids and known pickers only', () => {
    const row = buildTurnRecord({
      skills: [
        { id: 'meeting-notes', by: 'model' },
        { id: 'compose-layout', by: 'runtime' },
        { id: 'user', by: 'nudge' },
        { id: 'Not An Id!', by: 'model' },
        { id: 'connectors', by: 'someone' },
        { id: 'read-style', by: 'model', note: 'free text' },
      ],
    })
    expect(row.skills).toEqual([
      { id: 'meeting-notes', by: 'model' },
      { id: 'compose-layout', by: 'runtime' },
      { id: 'user', by: 'nudge' },
      { id: 'read-style', by: 'model' },
    ])
    expect(buildTurnRecord({})).not.toHaveProperty('skills')
    expect(buildTurnRecord({ skills: [] })).not.toHaveProperty('skills')
  })

  it('logs the critic verdict as fits and model only; its words stay in the trace', () => {
    const missed = buildTurnRecord({ critic: { fits: false, goal: 'a poster', produced: 'a note', next: 'compose it', model: 'google/gemini-3-flash-preview' } })
    expect(missed.critic).toEqual({ fits: false, model: 'google/gemini-3-flash-preview' })
    expect(JSON.stringify(missed)).not.toContain('a poster')
    expect(buildTurnRecord({ critic: { skipped: 'not-needed' } }).critic).toEqual({ skipped: 'not-needed' })
    expect(buildTurnRecord({ critic: { skipped: 'no-verdict' } }).critic).toEqual({ skipped: 'no-verdict' })
    expect(buildTurnRecord({ critic: { skipped: 'something else' } }).critic).toBeUndefined()
    expect(buildTurnRecord({}).critic).toBeUndefined()
  })

  it('logs how often each loop correction fired: names and whole counts only', () => {
    const row = buildTurnRecord({
      corrections: { board_change_round_forced: 2, board_check_line: 1, round_limit_reached: 0, 'Not A Name': 3, presence_look_forced: 1.5, earlier_work_note: 'twice' },
    })
    expect(row.corrections).toEqual({ board_change_round_forced: 2, board_check_line: 1 })
    // A turn the loop counted in which nothing fired is {}: not the same as a row with no counts.
    expect(buildTurnRecord({ corrections: {} }).corrections).toEqual({})
  })

  it('writes no corrections field for a turn without counts, and reads rows from before the field', async () => {
    expect(buildTurnRecord({})).not.toHaveProperty('corrections')
    expect(buildTurnRecord({ corrections: null })).not.toHaveProperty('corrections')
    expect(buildTurnRecord({ corrections: ['board_check_line'] })).not.toHaveProperty('corrections')
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await appendTurnJournal(t.vault, { ok: true, userMessage: 'an older turn' }, t.ctx)
    await appendTurnJournal(t.vault, { ok: true, userMessage: 'a counted turn', corrections: { board_check_line: 1 } }, t.ctx)
    const rows = await readTurnJournal(t.vault, t.ctx)
    expect(rows.map((row) => row.corrections)).toEqual([undefined, { board_check_line: 1 }])
  })

  it('logs changes seen while Em worked as counts only, and omits rounds with none', () => {
    const row = buildTurnRecord({
      boardWhileWorking: { notes: 1, added: 2, connected: 0, removed: 0, edited: 1, moved: -1, selection: 1, text: 'Ferry at 9' },
    })
    expect(row.boardWhileWorking).toEqual({ notes: 1, added: 2, connected: 0, removed: 0, edited: 1, moved: 0, selection: 1 })
    expect(buildTurnRecord({ boardWhileWorking: { notes: 0, added: 0 } })).not.toHaveProperty('boardWhileWorking')
    expect(JSON.stringify(row)).not.toContain('Ferry')
  })

  it('appends to app-data and never writes the journal into the vault', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await appendTurnJournal(t.vault, {
      surfaceId: 'home',
      userMessage: 'group the photos',
      ok: true,
      tools: ['observe_canvas'],
      shapeCount: 4,
    }, t.ctx)
    const file = turnJournalPath(t.vault, t.ctx)
    expect(file.startsWith(t.env.A6_APPDATA)).toBe(true)
    expect(existsSync(join(t.vault, 'muse-turns.jsonl'))).toBe(false)
    const rows = await readTurnJournal(t.vault, t.ctx)
    expect(rows).toHaveLength(1)
    expect(rows[0].userPreview).toBe('group the photos')
    expect(rows[0].thread).toBe('threads/home.jsonl')
    const report = await doctor(t.vault, {}, t.ctx)
    expect(report.museTurns).toBe(1)
    expect(report.museTurnsPath).toBe(file)
  })

  it('prunes old lines when the journal exceeds the cap', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const cap = 8
    for (let i = 0; i < cap + 3; i += 1) {
      await appendTurnJournal(t.vault, {
        surfaceId: 'home',
        userMessage: `turn ${i}`,
        ok: true,
      }, { ...t.ctx, maxTurnJournalLines: cap })
    }
    const rows = await readTurnJournal(t.vault, t.ctx)
    expect(rows.length).toBeLessThanOrEqual(cap)
    expect(rows.at(-1).userPreview).toBe(`turn ${cap + 2}`)
  })

  it('recordEmTurn swallows write failures', async () => {
    const row = await recordEmTurn('/no/such/vault', { ok: true }, {
      env: { A6_APPDATA: '/dev/null/not-a-dir' },
      platform: 'linux',
    })
    expect(row).toBeNull()
  })

  it('records a real Em turn next to the vault thread, without the chat body', async () => {
    // Jev's assist arm steers only the skills control; the empowered default never waits for it.
    const t = await tempCtx({ emProfile: 'skills' })
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    t.env.A6_JEV_WAIT_BUDGET_MS = '100'
    t.env.A6_JEV_EFFORT_ARM = 'assist'
    const seenReasoningModes = []
    const started = await startServer(t.vault, {
      ...t.ctx,
      skipVite: true,
      port: 0,
      jevFetch: async (_url, options) => {
        const request = JSON.parse(options.body)
        expect(request.state.selection_count).toBe(1)
        expect(request.state.selection_types).toBe('note')
        await new Promise((resolve) => setTimeout(resolve, 10))
        return {
          ok: true,
          json: async () => ({
            answers: {
              intent: { choice: 'mutation', confidence: 0.9 },
              skill: { choice: 'none', confidence: 0.9 },
              effort: { choice: 'deliberate', confidence: 0.9 },
            },
          }),
        }
      },
      llm: async ({ reasoningMode }) => {
        seenReasoningModes.push(reasoningMode)
        return { content: 'I will cluster the drawings.', toolCalls: [], streamed: false }
      },
    })
    clean.push(() => started.close())

    const stream = await readSse(started.port, '/api/muse/v2', {
      userMessage: 'cluster the drawings and photos',
      surfaceId: 'home',
      canvasContext: {
        selectedIds: ['n1'],
        selectedShapes: [
          { id: 'n1', type: 'note', x: 10, y: 10, w: 120, h: 80, props: { text: 'test' } },
        ],
        shapes: [
          { id: 'n1', type: 'note', x: 10, y: 10, w: 120, h: 80, props: { text: 'test' } },
        ],
      },
    })
    expect(stream.events.some((e) => e.type === 'done' && e.conversationPersisted)).toBe(true)
    expect(stream.events.find((e) => e.type === 'thinking')?.text)
      .toBe('Looking at your message and the canvas.')
    expect(stream.events.some((e) => e.type === 'thinking' && e.text === 'Taking a closer look.')).toBe(true)

    const journal = await readTurnJournal(t.vault, t.ctx)
    expect(journal).toHaveLength(1)
    expect(journal[0].ok).toBe(true)
    expect(journal[0].userPreview).toBe('cluster the drawings and photos')
    expect(journal[0].shapeCount).toBe(1)
    expect(journal[0].thread).toBe('threads/home.jsonl')
    expect(seenReasoningModes[0]).toBe('deliberate')
    expect(journal[0].jev).toMatchObject({
      status: 'upgrade', arm: 'assist', keywordEffort: 'fast', jevEffort: 'deliberate',
      reasoningMode: 'deliberate', applied: true, budgetMs: 100,
    })
    expect(journal[0].jev.waitMs).toBeGreaterThanOrEqual(0)
    expect(journal[0].jev.jevMs).toBeGreaterThanOrEqual(0)
    expect(journal[0].firstProgressMs).toBeGreaterThanOrEqual(0)
    expect(journal[0].firstContentMs).toBeGreaterThanOrEqual(0)
    expect(journal[0].lastContentMs).toBeGreaterThanOrEqual(journal[0].firstContentMs)
    expect(journal[0].longestQuietMs).toBeGreaterThanOrEqual(0)
    expect(JSON.stringify(journal[0])).not.toMatch(/I will cluster/)

    const thread = await readFile(join(vaultPaths(t.vault).threads, 'home.jsonl'), 'utf8')
    expect(thread).toMatch(/cluster the drawings and photos/)
    expect(thread).toMatch(/I will cluster the drawings/)
  })
})
