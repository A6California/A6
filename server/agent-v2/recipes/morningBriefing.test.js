import { describe, expect, it, vi } from 'vitest'

vi.mock('../fetchers/index.js', () => ({
  searchWeb: vi.fn(async () => ({
    summary: 'AI labs are shifting toward agentic workflows.',
    keyPoints: [
      'Open model routing is becoming a default platform capability.',
      'Durable background agents are moving from experiments to product primitives.',
      'Teams are pairing generated imagery with sourced research.',
    ],
    sourceUrls: ['https://example.com/story'],
    results: [{ title: 'Agentic workflows move into production', url: 'https://example.com/story' }],
    images: ['https://example.com/hero.jpg'],
  })),
}))

import { morningBriefingRecipe } from './morningBriefing.js'

describe('morningBriefingRecipe', () => {
  it('returns provenance-stamped canvas ops for a briefing card', async () => {
    const result = await morningBriefingRecipe.runner({
      apiKey: 'test-key',
      job: {
        jobId: 'mj_test',
        createdAt: '2026-05-18T07:00:00.000Z',
        targetDate: '2026-05-18',
        params: { topic: 'AI news' },
      },
    })

    expect(result.summary).toBe('Agentic workflows move into production')
    expect(result.sourceUrls).toEqual(['https://example.com/story'])
    expect(result.ops.length).toBeGreaterThanOrEqual(2)
    expect(result.ops.every((op) => op.params.config.meta.source === 'recipe:morning-briefing')).toBe(true)
    expect(result.ops.some((op) => op.params.type === 'image')).toBe(true)
    expect(result.ops.some((op) => op.params.type === 'document')).toBe(true)
    expect(result.ops.some((op) => op.params.type === 'text' && String(op.params.config.content || '').includes('['))).toBe(false)
  })
})
