import { describe, expect, it, vi } from 'vitest'
import { createSurfaceStore } from './surfaceStore.js'
import { handler as memory } from '../tools/memory.js'
import { factsToForget } from '../tools/forgetMemory.js'

function memoryKv() {
  const data = new Map()
  return {
    async get(key) { return data.get(key) ?? null },
    async set(key, value) { data.set(key, value); return 'OK' },
    async del(key) { data.delete(key) },
  }
}

async function storeWith(...contents) {
  const surfaceStore = createSurfaceStore(memoryKv())
  for (const content of contents) await surfaceStore.saveFact('u1', { content, type: 'preference', source: 'explicit_tool' })
  return surfaceStore
}

const forget = (surfaceStore, query) => memory({ action: 'forget', query }, { surfaceStore, userId: 'u1', sseWriter: { write: vi.fn() } })

describe('memory forget', () => {
  it('removes the fact that matches, and only that one', async () => {
    const surfaceStore = await storeWith('Team name is Falcon.', 'Likes short answers.')
    const result = await forget(surfaceStore, 'team name')
    expect(result).toMatchObject({ removed: 1, items: ['Team name is Falcon.'] })
    expect((await surfaceStore.getFacts('u1')).map((fact) => fact.content)).toEqual(['Likes short answers.'])
  })

  it('takes out only the matching sentence of a fact that holds several', async () => {
    const surfaceStore = await storeWith('Prefers short answers (max 2 sentences). Team name is Falcon.')
    const result = await forget(surfaceStore, 'Falcon')
    expect(result.removed).toBe(1)
    expect(result.kept).toEqual(['Prefers short answers (max 2 sentences).'])
    expect((await surfaceStore.getFacts('u1')).map((fact) => fact.content)).toEqual(['Prefers short answers (max 2 sentences).'])
  })

  it('removes nothing, and says so, when nothing matches', async () => {
    const surfaceStore = await storeWith('Likes short answers.')
    expect(await forget(surfaceStore, 'team name')).toMatchObject({ removed: 0 })
    expect(await surfaceStore.getFacts('u1')).toHaveLength(1)
  })

  it('refuses a query so loose that it reaches many facts', async () => {
    const surfaceStore = await storeWith('Likes red.', 'Likes blue.', 'Likes green.', 'Likes pink.')
    const result = await forget(surfaceStore, 'likes')
    expect(result.removed).toBe(0)
    expect(result.error).toContain('4 saved items match')
    expect(await surfaceStore.getFacts('u1')).toHaveLength(4)
  })

  it('needs a query', async () => {
    expect((await forget(await storeWith('x y.'), '  ')).error).toContain('query is required')
  })

  it('matches whole words, not parts of words', () => {
    expect(factsToForget([{ id: 'a', content: 'Teamwork matters.' }], 'team')).toEqual([])
  })
})
