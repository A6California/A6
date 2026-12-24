import { describe, expect, it } from 'vitest'
import { createSurfaceStore } from './surfaceStore.js'

/**
 * Regression: em-v2 used to fire-and-forget a pre-turn saveConversation while the agent
 * loop ran; if that write completed after the post-loop save, KV held stale history without
 * the current user turn.
 */
describe('surfaceStore saveConversation ordering', () => {
  it('concurrent tab saves keep both turns when reads raced on the same prefix', async () => {
    const kv = {
      data: new Map(),
      async get(key) {
        return this.data.get(key) ?? null
      },
      async set(key, value) {
        this.data.set(key, value)
      },
    }
    const store = createSurfaceStore(kv)
    const userId = 'u1'
    const surfaceId = 'home:default'

    const prior = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ]
    const turnA = [
      ...prior,
      { role: 'user', content: 'from tab A' },
      { role: 'assistant', content: 'reply A' },
    ]
    const turnB = [
      ...prior,
      { role: 'user', content: 'from tab B' },
      { role: 'assistant', content: 'reply B' },
    ]

    await store.saveConversation(userId, surfaceId, prior)
    await store.saveConversation(userId, surfaceId, turnA)
    await store.saveConversation(userId, surfaceId, turnB)

    const after = await store.getConversation(userId, surfaceId)
    expect(after.some((m) => m.content === 'from tab A')).toBe(true)
    expect(after.some((m) => m.content === 'from tab B')).toBe(true)
  })

  it('late stale write does not clobber a newer post-loop conversation', async () => {
    const kv = {
      data: new Map(),
      async get(key) {
        return this.data.get(key) ?? null
      },
      async set(key, value) {
        this.data.set(key, value)
      },
    }
    const store = createSurfaceStore(kv)
    const userId = 'u1'
    const surfaceId = 'home:default'

    const prior = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ]
    const completedTurn = [
      ...prior,
      { role: 'user', content: 'kept' },
      { role: 'assistant', content: 'reply' },
    ]

    let releaseCheckpoint
    const checkpointGate = new Promise((resolve) => {
      releaseCheckpoint = resolve
    })

    const checkpoint = (async () => {
      await checkpointGate
      await store.saveConversation(userId, surfaceId, prior)
    })()

    await store.saveConversation(userId, surfaceId, completedTurn)
    releaseCheckpoint()
    await checkpoint

    const after = await store.getConversation(userId, surfaceId)
    expect(after.some((m) => m.content === 'kept')).toBe(true)
  })

  it('sequential saves keep the latest conversation', async () => {
    const kv = {
      data: new Map(),
      async get(key) {
        return this.data.get(key) ?? null
      },
      async set(key, value) {
        this.data.set(key, value)
      },
    }
    const store = createSurfaceStore(kv)
    const userId = 'u1'
    const surfaceId = 'home:default'

    const prior = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }]
    const completedTurn = [
      ...prior,
      { role: 'user', content: 'kept' },
      { role: 'assistant', content: 'reply' },
    ]

    await store.saveConversation(userId, surfaceId, prior)
    await store.saveConversation(userId, surfaceId, completedTurn)

    const after = await store.getConversation(userId, surfaceId)
    expect(after.some((m) => m.content === 'kept')).toBe(true)
  })
})
