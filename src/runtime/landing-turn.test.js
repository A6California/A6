import { describe, expect, it } from 'vitest'
import {
  buildLandingNote,
  holdLandingContent,
  isQuietLanding,
  landedReportText,
  landingEligible,
  landingPersistHistory,
  landingRequest,
  landingTurnMode,
  LANDING_QUIET,
} from './landing-turn.js'

const job = (over = {}) => ({
  jobId: 'mj_1',
  userId: 'local',
  surfaceId: 'project-board-20',
  jobType: 'research',
  status: 'done',
  title: 'Youth and Tech Laws',
  topic: 'youth online safety laws',
  focusAreas: ['US laws', 'EU laws'],
  createdAt: '2026-12-19T15:51:15.000Z',
  delivery: { finishedAt: '2026-12-19T15:53:00.000Z' },
  canvasQueue: [{ opId: 'o1', actionType: 'create', params: { type: 'document', config: { content: '<h1>Youth</h1><p>New York &amp; California.</p>' } } }],
  ...over,
})

describe('landing turn', () => {
  it('is off unless the flag is set; bare is its own arm', () => {
    expect(landingTurnMode({})).toBe(null)
    expect(landingTurnMode({ A6_EM_LANDING_TURN: '0' })).toBe(null)
    expect(landingTurnMode({ A6_EM_LANDING_TURN: '1' })).toBe('rule')
    expect(landingTurnMode({ A6_EM_LANDING_TURN: 'bare' })).toBe('bare')
  })

  it('reads a landing request and defaults to own', () => {
    expect(landingRequest({})).toBe(null)
    expect(landingRequest({ landing: { jobId: ' mj_1 ' } })).toEqual({ jobId: 'mj_1', mode: 'own' })
    expect(landingRequest({ landing: { jobId: 'mj_1', mode: 'fold' } })).toEqual({ jobId: 'mj_1', mode: 'fold' })
  })

  it('gives a landing only to finished work Em started on this board, once', () => {
    expect(landingEligible(job(), 'project-board-20')).toBe(true)
    expect(landingEligible(job({ status: 'failed' }), 'project-board-20')).toBe(true)
    expect(landingEligible(job(), 'other')).toBe(false)
    expect(landingEligible(job({ status: 'running' }), 'project-board-20')).toBe(false)
    for (const jobType of ['recipe', 'edition', 'capture', 'check-in', 'watcher']) {
      expect(landingEligible(job({ jobType }), 'project-board-20')).toBe(false)
    }
    expect(landingEligible(job({ delivery: { landingAt: 'x' } }), 'project-board-20')).toBe(false)
    expect(landingEligible(job({ delivery: { discardedAt: 'x' } }), 'project-board-20')).toBe(false)
  })

  it('puts the report text and the rule in the note', () => {
    expect(landedReportText(job())).toContain('New York & California.')
    const own = buildLandingNote({ job: job(), now: new Date('2026-12-19T15:54:00.000Z') })
    expect(own).toContain('No message from the person')
    expect(own).toContain('It ran for about 2 min.')
    expect(own).toContain(LANDING_QUIET)
    const bare = buildLandingNote({ job: job(), style: 'bare' })
    expect(bare).not.toContain(LANDING_QUIET)
    const fold = buildLandingNote({ job: job(), mode: 'fold' })
    expect(fold).toContain('Answer their message first')
    const failed = buildLandingNote({ job: job({ status: 'failed', error: 'no sources' }) })
    expect(failed).toContain('It did not finish: no sources.')
    expect(failed).not.toContain('What landed')
  })

  it('treats an empty or (quiet) reply as quiet', () => {
    expect(isQuietLanding('')).toBe(true)
    expect(isQuietLanding('(quiet)')).toBe(true)
    expect(isQuietLanding(' quiet. ')).toBe(true)
    expect(isQuietLanding('It landed short.')).toBe(false)
  })

  it('holds the words until done, and drops a quiet reply', () => {
    const sent = []
    const sse = holdLandingContent({ write: (event) => sent.push(event), end: () => {} })
    sse.write({ type: 'thinking', text: 'x' })
    sse.write({ type: 'content', content: '(qui' })
    sse.write({ type: 'content', content: 'et)' })
    sse.write({ type: 'done' })
    expect(sent).toEqual([{ type: 'thinking', text: 'x' }, { type: 'done', landing: true, landingQuiet: true }])

    const spoken = []
    const sse2 = holdLandingContent({ write: (event) => spoken.push(event), end: () => {} })
    sse2.write({ type: 'content', content: 'It fell ' })
    sse2.write({ type: 'content', content: 'short.' })
    sse2.write({ type: 'done' })
    expect(spoken).toEqual([{ type: 'content', content: 'It fell short.' }, { type: 'done', landing: true }])
  })

  it('saves only Em\u2019s reply on her own landing, and nothing when quiet', () => {
    const base = [{ role: 'user', content: 'hi' }]
    const persisted = [...base, { role: 'user', content: 'NOTE' }, { role: 'assistant', content: 'It fell short.' }]
    const own = { mode: 'own' }
    expect(landingPersistHistory(persisted, own, 1, 'It fell short.')).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'It fell short.', landing: true },
    ])
    expect(landingPersistHistory(persisted, own, 1, '(quiet)')).toBe(null)
    expect(landingPersistHistory(persisted, { mode: 'fold' }, 1, 'x')).toBe(persisted)
    expect(landingPersistHistory(persisted, null, 1, 'x')).toBe(persisted)
  })
})
