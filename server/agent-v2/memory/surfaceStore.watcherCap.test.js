import { describe, it, expect } from 'vitest'
import { createSurfaceStore } from './surfaceStore.js'

function memoryKv() {
  const store = new Map()
  return {
    store,
    async get(key) {
      return store.get(key) ?? null
    },
    async set(key, value) {
      store.set(key, value)
      return 'OK'
    },
  }
}

describe('surfaceStore watcher episode cap', () => {
  it('keeps only the 8 newest watcher-origin episodes', async () => {
    const kv = memoryKv()
    const store = createSurfaceStore(kv)
    const base = Date.now()
    for (let i = 0; i < 10; i++) {
      await store.addEpisode('u1', 's1', {
        id: `epw_${i}`,
        origin: 'watcher',
        summary: `watcher ${i}`,
        startedAt: base + i * 1000,
        endedAt: base + i * 1000 + 100,
      })
    }
    const surface = await store.getSurfaceContext('u1', 's1')
    const watchers = surface.episodes.filter((e) => e.origin === 'watcher')
    expect(watchers.length).toBe(8)
    expect(watchers.some((e) => e.summary === 'watcher 0')).toBe(false)
    expect(watchers.some((e) => e.summary === 'watcher 9')).toBe(true)
  })
})
