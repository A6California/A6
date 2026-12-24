import { describe, expect, it } from 'vitest'
import { createSurfaceStore } from './surfaceStore.js'

function memoryKv(entries) {
  const data = new Map(entries)
  return {
    async get(key) {
      return data.get(key) ?? null
    },
    async set(key, value) {
      data.set(key, value)
      return 'OK'
    },
  }
}

describe('surfaceStore cross-surface episode archive', () => {
  it('returns bounded, attributed episodes and excludes the active surface', async () => {
    const kv = memoryKv([
      ['user-surfaces:u1', [
        { surfaceId: 'harbor', surfaceLabel: 'Harbor Studio', lastUpdated: '2026-09-04' },
        { surfaceId: 'project-11111111-2222-4333-8444-555555555555', surfaceLabel: 'Canvas sync id' },
        { surfaceId: 'mismatched', surfaceLabel: 'Stale index id' },
        { surfaceId: 'northwind', surfaceLabel: 'Northwind Field Guide', lastUpdated: '2026-09-03' },
      ]],
      ['surface:u1:harbor', {
        surfaceId: 'harbor',
        episodes: [{ id: 'current', summary: 'Harbor Studio board work', startedAt: 10 }],
        meta: {},
      }],
      ['surface:u1:northwind', {
        surfaceId: 'northwind',
        episodes: [
          { id: 'p2', origin: 'watcher', summary: 'Second trail-map pass', startedAt: 8, evidence: ['two cards'], toolResults: ['private'] },
          { id: 'p1', summary: 'First trail-map pass', startedAt: 5 },
        ],
        meta: {},
      }],
      ['surface:u1:mismatched', {
        surfaceId: 'actual-other-surface',
        episodes: [{ id: 'bad', summary: 'Must not inherit stale provenance', startedAt: 99 }],
        meta: {},
      }],
    ])
    const result = await createSurfaceStore(kv).getEpisodesAcrossSurfaces('u1', {
      excludeSurfaceId: 'harbor',
      surfaceLimit: 10,
      episodeLimit: 10,
    })

    expect(result.map((episode) => episode.id)).toEqual(['p2', 'p1'])
    expect(result[0]).toEqual({
      id: 'p2',
      surfaceId: 'northwind',
      surfaceLabel: 'Northwind Field Guide',
      summary: 'Second trail-map pass',
      startedAt: 8,
      origin: 'watcher',
      evidence: ['two cards'],
    })
    expect(JSON.stringify(result)).not.toContain('private')
  })
})
