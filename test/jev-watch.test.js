import { describe, expect, it } from 'vitest'
import { buildDreamRecord, buildTurnRecord } from '../src/runtime/turn-journal.js'
import { formatDreamRow, formatJevTurn, lastTurnsStart, renderJournalLines } from '../src/runtime/jev-watch.js'

const JEV = {
  status: 'keep', applied: false, keywordEffort: 'fast', jevEffort: 'fast', confidence: 1,
  waitMs: 276, budgetMs: 300, jevMs: 285, board: 'none', boardConfidence: 1,
}

describe('Jev watch view', () => {
  it('shows the read, the effort call, and what Em did', () => {
    const row = buildTurnRecord({
      userMessage: 'Should the onboarding start on an empty board? Weigh it with me.',
      ok: true, ms: 9000, tools: [], reasoningMode: 'deliberate',
      jev: {
        status: 'upgrade', applied: true, keywordEffort: 'fast', jevEffort: 'deliberate', confidence: 0.97,
        waitMs: 200, budgetMs: 300, jevMs: 210, board: 'none', boardConfidence: 0.9,
        intent: 'informational', skill: 'none',
        posture: 'shaping', postureConfidence: 0.55, movement: 'active', movementConfidence: 0.93,
      },
    })
    const text = formatJevTurn(row)
    expect(text).toContain('Posture  shaping (55% – unsure)   Movement active (93%)')
    expect(text).toContain('Board    none (90%)')
    expect(text).toContain('fast → Jev says deliberate (97%)  ✓ used   Em ran at: deliberate')
    expect(text).toContain('Intent   informational   Skill none')
    expect(text).toContain('Em did   talk only')
  })

  it('shows the effort and board split, sorted, dropping tiny shares', () => {
    const row = buildTurnRecord({
      userMessage: '10 modern pottery studios',
      ok: true, reasoningMode: 'fast',
      jev: {
        ...JEV, jevEffort: 'deep_research', confidence: 0.36,
        probabilities: {
          effort: { fast: 0.3, deliberate: 0.34, deep_research: 0.36 },
          board: { none: 0.6, look: 0.37, change: 0.03 },
        },
      },
    })
    const text = formatJevTurn(row)
    expect(text).toContain('split deep 36 · deliberate 34 · fast 30')
    expect(text).toContain('split none 60 · look 37')
    expect(text).not.toContain('change 3')
  })

  it('prints old rows without probabilities exactly as before', () => {
    const text = formatJevTurn(buildTurnRecord({ userMessage: 'hi', ok: true, reasoningMode: 'fast', jev: JEV }))
    expect(text).not.toContain('split')
  })

  it('says plainly when Jev was off or too late', () => {
    const off = formatJevTurn(buildTurnRecord({ userMessage: 'hi', ok: true, reasoningMode: 'fast', jev: { status: 'skipped', keywordEffort: 'fast' } }))
    expect(off).toContain('Jev      off (no OpenRouter key, or A6_JEV_PREFLIGHT=0)')
    expect(off).toContain('Effort   fast (keywords only)   Em ran at: fast')
    const late = buildTurnRecord({ userMessage: 'hi', ok: true, jev: { status: 'late', budgetMs: 300 } })
    expect(formatJevTurn(late)).toContain('too late (budget 300 ms)')
    const lateRead = buildTurnRecord({
      userMessage: 'weigh it with me', ok: true,
      jev: { status: 'late', keywordEffort: 'fast', jevEffort: 'deliberate', confidence: 0.99, jevMs: 330, budgetMs: 300 },
    })
    expect(formatJevTurn(lateRead)).toContain('Jev says deliberate (99%)  · arrived late, not used')
  })

  it('says "not run" – not "no key" – when a turn row has no Jev read, and still shows the failure', () => {
    const text = formatJevTurn(buildTurnRecord({ userMessage: 'hi', ok: false, error: 'provider said no', ms: 900 }))
    expect(text).toContain('Jev      not run for this turn')
    expect(text).not.toMatch(/no OpenRouter key|off/)
    expect(text).toContain('Timing   turn 900 ms')
    expect(text).toContain('Em did   talk only   ✗ provider said no')
  })

  it('formats an old row (no new fields) exactly as before', () => {
    const row = { at: '2026-09-27T19:32:58.000Z', userPreview: 'Happy Sunday', ok: true, ms: 2148, tools: [], jev: { ...JEV, reasoningMode: 'fast' } }
    const lines = formatJevTurn(row).split('\n').slice(1)
    expect(lines).toEqual([
      '  Posture  –   Movement –   (logged only)',
      '  Board    none (100%)',
      '  Effort   fast → Jev says fast (100%)  · not used   Em ran at: fast',
      '  Intent   –   Skill –   (logged only)',
      '  Timing   Jev 285 ms, waited 276/300 ms; turn 2148 ms',
      '  Em did   talk only',
    ])
  })

  it('shows what Em saw on the board, and "no change" when nothing changed', () => {
    const saw = formatJevTurn(buildTurnRecord({
      userMessage: 'tidy this', ok: true, jev: JEV,
      boardNote: { given: true, added: 2, moved: 1, connected: 1, selection: true, looking: true },
    }))
    expect(saw).toContain('Saw      board: +2 added, 1 moved, 1 connected · selection · looking at area')
    const still = formatJevTurn(buildTurnRecord({ userMessage: 'hi', ok: true, jev: JEV, boardNote: { given: false } }))
    expect(still).toContain('Saw      board: no change')
    expect(formatJevTurn(buildTurnRecord({ userMessage: 'hi', ok: true, jev: JEV }))).not.toContain('Saw')
  })

  it('shows mid-turn edits and edits from the last reply that did not land', () => {
    const text = formatJevTurn(buildTurnRecord({
      userMessage: 'did that work?', ok: true, jev: JEV,
      boardWhileWorking: { notes: 1, added: 1, moved: 2 },
      editsLanded: { given: true, attempted: 2, confirmed: 1, missing: 1 },
    }))
    expect(text).toContain('While    you edited mid-turn: +1 added, 2 moved (1 note to Em)')
    expect(text).toContain('Edits    last reply: 1 of 2 missing (told Em)')
    const allIn = formatJevTurn(buildTurnRecord({ userMessage: 'ok', ok: true, jev: JEV, editsLanded: { given: false, attempted: 3, confirmed: 3, missing: 0 } }))
    expect(allIn).toContain('Edits    last reply: all 3 landed')
    const none = formatJevTurn(buildTurnRecord({ userMessage: 'ok', ok: true, jev: JEV, editsLanded: { given: false, attempted: 0 }, boardWhileWorking: { notes: 0 } }))
    expect(none).not.toMatch(/Edits|While/)
  })

  it('shows glances, memory, first word, rounds and stop', () => {
    const text = formatJevTurn(buildTurnRecord({
      userMessage: 'what does this look like?', ok: true, jev: JEV, ms: 6400,
      firstProgressMs: 420, firstContentMs: 1210, rounds: 3, stopped: true,
      glance: { auto: 1, tool: 1, refused: 1, bytes: 14 * 1024, renderMs: 62, keyIdsUsed: true },
      memory: { chars: 1240, sections: ['week', 'yesterday', 'collaborator'], capped: true },
      tools: ['board_glance'],
    }))
    expect(text).toContain('Glance   auto 1 · tool 1 (1 refused) · 14 KB · 62 ms · Em used a tag id ✓')
    expect(text).toContain('Memory   1,240 chars from week, yesterday, collaborator · capped')
    expect(text).toContain('Timing   Jev 285 ms, waited 276/300 ms; turn 6400 ms · first sign 420 ms · first word 1.2 s · 3 rounds · stopped')
    expect(text).toContain('Em did   board_glance')
    expect(formatJevTurn(buildTurnRecord({ userMessage: 'hi', ok: true, jev: JEV, memory: { chars: 0, sections: [] } }))).not.toContain('Memory')
    expect(formatJevTurn(buildTurnRecord({ userMessage: 'hi', ok: true, jev: JEV, memory: { error: true } }))).toContain('Memory   ✗ could not read memory')
  })

  it('shows the quiet: Em\'s own first word, longest quiet and how long the answer took to appear', () => {
    const text = formatJevTurn(buildTurnRecord({
      userMessage: 'is messaging worth it?', ok: true, jev: JEV, ms: 21554, rounds: 1,
      firstProgressMs: 336, firstContentMs: 1500, longestQuietMs: 18700, lastContentMs: 21200,
      nod: { status: 'shown', source: 'model', readyMs: 1450, shownMs: 1500, firstRealTextMs: 20200 },
    }))
    expect(text).toContain("first word 1.5 s · Em's own 20.2 s · longest quiet 18.7 s · answer over 1.0 s · 1 round")
    const noNod = formatJevTurn(buildTurnRecord({
      userMessage: 'hi', ok: true, jev: JEV, firstContentMs: 900, longestQuietMs: 900, lastContentMs: 2400,
      nod: { status: 'discarded', source: 'model', readyMs: 800, firstRealTextMs: 900 },
    }))
    expect(noNod).toContain('first word 900 ms · longest quiet 900 ms · answer over 1.5 s')
    expect(noNod).not.toContain("Em's own")
  })

  it('shows the nod: shown, fallback, discarded and off; none on old rows', () => {
    const row = (nod) => formatJevTurn(buildTurnRecord({ userMessage: 'hi', ok: true, jev: JEV, nod }))
    expect(row({ status: 'shown', source: 'model', readyMs: 1100, shownMs: 4000, firstRealTextMs: 31200 }))
      .toContain("Nod      shown 4.0 s (model, ready 1.1 s) · Em's first word 31.2 s")
    expect(row({ status: 'fallback', source: 'fixed', readyMs: 4000, shownMs: 6000, firstRealTextMs: null }))
      .toContain('Nod      fallback line 6.0 s (fixed, ready 4.0 s)')
    expect(row({ status: 'discarded', source: 'model', readyMs: 900, shownMs: null, firstRealTextMs: 2100 }))
      .toContain("Nod      discarded (model, ready 900 ms) · Em's first word 2.1 s")
    expect(row({ status: 'retracted', source: 'model', readyMs: 1000, shownMs: 2500, firstRealTextMs: 3100 }))
      .toContain("Nod      taken back 2.5 s (model, ready 1.0 s) · Em's first word 3.1 s")
    expect(row({ status: 'off' })).toContain('Nod      off (A6_NOD=0)')
    expect(row(null)).not.toContain('Nod')
  })

  it('shows the elsewhere note: given or held, and why; counts only in the journal', () => {
    const row = (elsewhere) => formatJevTurn(buildTurnRecord({ userMessage: 'hi', ok: true, jev: JEV, elsewhere }))
    expect(row({ given: true, reason: 'jev-open', boards: 2, items: 5 }))
      .toContain('Others   2 other boards, 5 items   given to Em (Jev read an open turn)')
    expect(row({ given: false, reason: 'jev-doing', boards: 1, items: 1 }))
      .toContain('Others   1 other board, 1 item   not given (held: Jev read a board change)')
    expect(row(null)).not.toContain('Others')
    const rec = buildTurnRecord({ userMessage: 'hi', ok: true, elsewhere: { given: true, reason: 'no-jev', boards: 1, items: 3, text: 'secret' } })
    expect(rec.elsewhere).toEqual({ given: true, reason: 'no-jev', boards: 1, items: 3 })
  })

  it('records that yesterday\'s chat came along, even with no other board, so a miss is not read as "never looked"', () => {
    const rec = buildTurnRecord({ userMessage: 'hi', ok: true, jev: JEV, elsewhere: { given: true, reason: 'no-jev', boards: 0, items: 0, yesterday: 2 } })
    expect(rec.elsewhere).toEqual({ given: true, reason: 'no-jev', boards: 0, items: 0, yesterday: 2 })
    expect(formatJevTurn(rec)).toContain('2 lines of yesterday\'s chat   given to Em')
  })

  it('keeps only labels and timings for the nod, never text', () => {
    const rec = buildTurnRecord({ userMessage: 'hi', ok: true, nod: { status: 'shown', source: 'model', readyMs: 1100.4, shownMs: 4000, firstRealTextMs: null, line: 'secret words' } })
    expect(rec.nod).toEqual({ status: 'shown', source: 'model', readyMs: 1100, shownMs: 4000, firstRealTextMs: null })
    expect(buildTurnRecord({ userMessage: 'hi', ok: true, nod: { status: 'bogus' } }).nod).toBeUndefined()
  })

  it('formats dream rows as one line: daily, weekly, kept, failed', () => {
    const day = buildDreamRecord({ scope: 'day', key: '2026-09-27', status: 'ok', chats: 14, chars: 1834, costUsd: 0.0041, promptTokens: 5200, completionTokens: 420 })
    expect(formatDreamRow(day)).toBe('Dreamed  2026-09-27 · 14 chats · 1.8k chars · $0.004')
    const week = buildDreamRecord({ scope: 'week', key: '2026-W39', status: 'ok', days: 6, chars: 2100, costUsd: 0.006 })
    expect(formatDreamRow(week)).toBe('Dreamed  week 2026-W39 · 6 days · 2.1k chars · $0.006')
    expect(formatDreamRow(buildDreamRecord({ scope: 'day', key: '2026-09-26', status: 'kept' }))).toBe('Dreamed  2026-09-26 · kept your edited note')
    expect(formatDreamRow(buildDreamRecord({ scope: 'day', key: '2026-09-25', status: 'failed', reason: 'parse-truncated' }))).toBe('Dream    ✗ 2026-09-25 not written (parse-truncated)')
    // Counts only: no free text survives into the row.
    expect(buildDreamRecord({ scope: 'day', key: 'Sept 27th', status: 'ok', reason: 'the model said: pottery' })).toMatchObject({ key: null, reason: null })
  })

  it('renders journal lines: turns as blocks, dream rows on their own, old learn rows and junk skipped', () => {
    const turn = JSON.stringify(buildTurnRecord({ userMessage: 'hi', ok: true, jev: JEV }))
    const learn = JSON.stringify({ v: 1, kind: 'learn', status: 'ok', facts: 1, ms: 300 })
    const dream = JSON.stringify(buildDreamRecord({ scope: 'day', key: '2026-09-27', status: 'ok', chats: 3, chars: 900, costUsd: 0.002 }))
    const other = JSON.stringify({ kind: 'something-else' })
    const out = renderJournalLines([turn, learn, dream, 'not json', other, turn])
    expect(out).toHaveLength(3)
    expect(out[0].startsWith('\n')).toBe(true)
    expect(out.join('\n')).not.toMatch(/Learned/)
    expect(out[1]).toBe('\nDreamed  2026-09-27 · 3 chats · 900 chars · $0.002')
    expect(out[2]).toContain('"hi"')
    expect(lastTurnsStart([turn, dream, turn, learn, turn], 2)).toBe(2)
    expect(lastTurnsStart([turn, dream], 5)).toBe(0)
  })
})
