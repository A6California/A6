import { describe, expect, it } from 'vitest'
import {
  eligibleRelationshipFacts,
  projectRelationshipContext,
} from './relationshipProjection.js'

const NOW = '2026-09-05T12:00:00.000Z'

describe('relationshipProjection', () => {
  it('keeps explicit person facts first and promotes repeated inferred evidence', () => {
    const facts = [
      { id: 'goal', type: 'goal', source: 'user', content: 'Ship the launch' },
      { id: 'inferred-once', type: 'preference', source: 'turn_processor', content: 'Likes visual comparison', surfaceId: 's1' },
      { id: 'inferred-repeat', type: 'preference', source: 'turn_processor', content: 'Uses comparison before committing', evidence: [{ surfaceId: 's1' }, { surfaceId: 's2' }] },
      { id: 'explicit', type: 'identity', source: 'user', content: 'Works as a product designer' },
    ]

    expect(eligibleRelationshipFacts(facts).map((fact) => fact.id)).toEqual(['explicit', 'inferred-repeat'])
  })

  it('allows approved inferred facts without requiring two scopes', () => {
    const [fact] = eligibleRelationshipFacts([
      { id: 'approved', type: 'preference', source: 'turn_processor', status: 'approved', content: 'Prefers concise working notes' },
    ])
    expect(fact.id).toBe('approved')
  })

  it('treats a legacy user pin as approval', () => {
    const [fact] = eligibleRelationshipFacts([
      { id: 'pinned', type: 'preference', source: 'turn_processor', pinned: true, content: 'Prefers direct critique' },
    ])
    expect(fact.id).toBe('pinned')
  })

  it('does not count one observation twice when it carries session and surface IDs', () => {
    expect(eligibleRelationshipFacts([
      {
        id: 'one-observation',
        type: 'preference',
        source: 'turn_processor',
        sessionId: 'session-1',
        surfaceId: 'session-1',
        content: 'Uses visual comparison before deciding',
      },
    ])).toEqual([])
  })

  it('excludes inactive, non-person, board, and posture content', () => {
    const facts = [
      { id: 'dismissed', type: 'identity', source: 'user', status: 'dismissed', content: 'A person' },
      { id: 'archived', type: 'identity', source: 'user', status: 'archived', content: 'An old identity' },
      { id: 'inactive', type: 'preference', source: 'user', active: false, content: 'Another preference' },
      { id: 'board', type: 'identity', source: 'user', content: 'The sticky is on the board' },
      { id: 'posture', type: 'preference', source: 'user', content: 'Exploring mode is active' },
      { id: 'project-name', type: 'identity', source: 'user', content: 'Building Project Phoenix' },
      { id: 'current-project', type: 'preference', source: 'user', content: 'My current project is Phoenix' },
      { id: 'current-posture', type: 'identity', source: 'user', content: 'Currently deciding between a launch and a retreat' },
      { id: 'reminder', type: 'reminder', source: 'user', content: 'Follow up tomorrow' },
      { id: 'valid', type: 'preference', source: 'user', content: 'Prefers direct questions' },
    ]
    expect(eligibleRelationshipFacts(facts).map((fact) => fact.id)).toEqual(['valid'])
  })

  it('produces a bounded, source-aware record with deterministic diff metadata', () => {
    const facts = [
      { id: 'b', type: 'preference', source: 'user', content: 'Prefers short drafts', importance: 0.8 },
      { id: 'a', type: 'identity', source: 'explicit_tool', content: 'Is a writer', importance: 0.7 },
    ]
    const record = projectRelationshipContext({ facts, now: NOW, charCap: 1000 })
    expect(record).toMatchObject({
      version: 1,
      revision: 1,
      generatedAt: NOW,
      sourceIds: ['b', 'a'],
      sourceCount: 2,
      reason: 'deterministic_fact_projection',
      diff: { addedIds: ['b', 'a'], removedIds: [], retainedIds: [] },
    })
    expect(record.text).toContain('Explicit collaborator context:')
    expect(record.text).toContain('Is a writer')
    expect(record.text.length).toBeLessThanOrEqual(1000)
  })

  it('is idempotent when the same facts are projected again', () => {
    const facts = [{ id: 'a', type: 'identity', source: 'user', content: 'Is a writer' }]
    const first = projectRelationshipContext({ facts, now: NOW })
    const second = projectRelationshipContext({
      facts,
      previousPortrait: first,
      now: '2026-09-06T12:00:00.000Z',
    })
    expect(second).toEqual({ ...first, reason: 'unchanged', diff: { addedIds: [], removedIds: [], retainedIds: ['a'] } })
  })

  it('is independent of input fact order', () => {
    const facts = [
      { id: 'b', type: 'preference', source: 'user', content: 'Prefers short drafts', importance: 0.8 },
      { id: 'a', type: 'identity', source: 'user', content: 'Is a writer', importance: 0.8 },
    ]
    expect(projectRelationshipContext({ facts, now: NOW }))
      .toEqual(projectRelationshipContext({ facts: facts.slice().reverse(), now: NOW }))
  })

  it('treats a stored portrait as a prior view, not as an authority', () => {
    const record = projectRelationshipContext({
      facts: [{ id: 'new', type: 'preference', source: 'user', content: 'Prefers sketches' }],
      previousPortrait: {
        text: 'Invented claim from an old projection',
        sourceIds: ['old'],
        revision: 8,
        generatedAt: NOW,
      },
      now: NOW,
    })
    expect(record.text).not.toContain('Invented claim')
    expect(record.sourceIds).toEqual(['new'])
    expect(record.revision).toBe(9)
    expect(record.diff).toEqual({ addedIds: ['new'], removedIds: ['old'], retainedIds: [] })
  })
})
