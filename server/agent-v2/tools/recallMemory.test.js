import { describe, expect, it } from 'vitest'
import { handler, RECALL_TOP_N, schema } from './recallMemory.js'
import { handler as memoryHandler, schema as memorySchema } from './memory.js'

const NEEDLE = 'Todd notes from the Malcesine ferry'
const DISTRACTOR = 'pipeline analysis from last Tuesday used a 3-stage funnel'

function store() {
  return {
    async getFacts() {
      return [
        { id: 'f1', type: 'note', content: NEEDLE, pinned: true, importance: 80 },
        { id: 'f2', type: 'preference', content: 'Prefers short replies', importance: 20 },
        { id: 'f3', type: 'note', content: DISTRACTOR, importance: 10 },
        { id: 'f4', type: 'identity', content: 'Name is Mira' },
        { id: 'f5', type: 'goal', content: 'Ship the weekly letter' },
        { id: 'f6', type: 'note', content: 'Buy oat milk' },
        { id: 'f7', type: 'note', content: 'Call the designer' },
      ]
    },
    async getSurfaceContext() {
      return {
        episodes: [
          { summary: `Discussed ${NEEDLE}`, startedAt: Date.now() },
          { summary: DISTRACTOR, startedAt: Date.now() - 86400000 },
          { summary: 'Reworked the Riverlight deck', startedAt: Date.now() - 172800000 },
        ],
        meta: { tags: ['home'] },
      }
    },
  }
}

describe('recall_memory A0', () => {
  it('exposes query and a top-N cap of 5', () => {
    expect(schema.function.parameters.properties.query).toBeTruthy()
    expect(schema.function.parameters.required).toContain('query')
    expect(memorySchema.function.parameters.properties.query).toBeTruthy()
    expect(RECALL_TOP_N).toBe(5)
  })

  it('finds a specific fact and drops a distractor', async () => {
    const result = await handler({ query: 'Todd ferry', scope: 'all' }, {
      userId: 'u1',
      surfaceId: 'home',
      surfaceStore: store(),
    })
    const factText = (result.facts || []).map((f) => f.content).join('\n')
    expect(factText).toContain(NEEDLE)
    expect(factText).not.toContain(DISTRACTOR)
    expect(result.facts.length).toBeLessThanOrEqual(5)
    expect(result.episodes.length).toBeLessThanOrEqual(5)
    const episodeText = (result.episodes || []).map((e) => e.summary).join('\n')
    expect(episodeText).toContain('Todd')
    expect(episodeText).not.toContain(DISTRACTOR)
  })

  it('does not turn a missing query into a memory dump', async () => {
    const result = await handler({ scope: 'user' }, {
      userId: 'u1',
      surfaceId: 'home',
      surfaceStore: store(),
    })
    expect(result.error).toContain('query is required')
    expect(result.facts).toEqual([])
    expect(result.truncated).toBe(false)
    expect(result.episodes).toEqual([])
  })

  it('unified memory action recall forwards query', async () => {
    const result = await memoryHandler({ action: 'recall', query: 'Todd' }, {
      userId: 'u1',
      surfaceId: 'home',
      surfaceStore: store(),
    })
    expect(result.query).toBe('Todd')
    expect(result.facts.some((f) => f.content.includes('Todd'))).toBe(true)
  })
})
