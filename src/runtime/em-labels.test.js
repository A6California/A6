import { describe, expect, it } from 'vitest'
import { buildDatelineHtml } from '../../server/agent-v2/capabilities/research.js'
import { buildDailyUpdateCard } from '../../server/agent-v2/recipes/cardTemplate.js'
import { relabelOp, relabelOps, relabelText } from './em-labels.js'

function visibleText(ops) {
  return ops.map((op) => ['content', 'label', 'title', 'text'].map((field) => op.params?.config?.[field] || '').join(' ')).join(' ')
}

describe('em-labels', () => {
  it('the shared templates sign their work by A6', () => {
    const card = visibleText(buildDailyUpdateCard({
      recipeId: 'morning-briefing',
      layoutVariant: 'classic',
      title: 'Design Founder Briefing: craft',
      subtitle: 'Monday, Sep 28 - Design Founder - Daily briefing',
      headline: 'Craft is back',
      bullets: ['One signal'],
      createdAt: '2026-09-28T07:00:00Z',
    }))
    expect(card).toContain('Prepared by A6')
    expect(card).not.toMatch(/\bMuse\b/)

    expect(buildDatelineHtml({ title: 'Solar Sails', outputStyle: 'deep_dive', timestamp: '2026-09-27T12:00:00Z' }))
      .toMatch(/· Research by A6<\/p>$/)
  })

  it('renames the old bylines on jobs stored before the change', () => {
    const ops = [
      { opId: 'o1', actionType: 'create', params: { type: 'document', config: { content: '<p>Monday, Sep 28 - Design Founder - Muse Daily</p><p><em>Prepared by Muse — 7:00</em></p>' } } },
      { opId: 'o2', actionType: 'create', params: { type: 'document', config: { content: '<p class="a6-doc-meta">Sep 27, 2026 · Deep dive · Muse Research</p>' } } },
      { opId: 'o3', actionType: 'create', params: { type: 'document', config: { content: '<p><em>Extracted by Muse from paste transcript</em></p>' } } },
    ]
    const out = visibleText(relabelOps(ops))
    expect(out).toContain('Prepared by A6')
    expect(out).toContain('Monday, Sep 28 - Design Founder - Daily briefing')
    expect(out).toContain('· Research by A6')
    expect(out).toContain('Extracted by A6 from paste transcript')
    expect(out).not.toMatch(/\bMuse\b/)
  })

  it('renames the old user recipe subtitle', () => {
    expect(relabelText('Monday, Sep 28 - research brief - Muse recipe')).toBe('Monday, Sep 28 - research brief - Recipe by A6')
  })

  it('leaves ids, sources, routes and other text alone', () => {
    const op = {
      opId: 'o1',
      actionType: 'create',
      params: {
        type: 'document',
        config: {
          id: 'muse-card',
          className: 'Muse Daily',
          src: 'https://example.com/Muse Daily.png',
          meta: { source: 'recipe:muse-daily' },
          content: '<p>Notes on the Muse of history.</p>',
        },
      },
    }
    expect(relabelOp(op)).toBe(op)
    expect(relabelOp({ opId: 'o2', actionType: 'delete', params: { id: 'x' } })).toEqual({ opId: 'o2', actionType: 'delete', params: { id: 'x' } })
  })

  it('does not change the op it was given', () => {
    const op = { opId: 'o1', actionType: 'update', params: { type: 'frame', id: 'f', config: { label: 'Prepared by Muse' } } }
    const next = relabelOp(op)
    expect(next.params.config.label).toBe('Prepared by A6')
    expect(op.params.config.label).toBe('Prepared by Muse')
  })
})
