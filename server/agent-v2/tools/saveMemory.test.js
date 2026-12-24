import { describe, expect, it, vi } from 'vitest'
import { createLivingWork } from '../living-work/index.js'
import { createSurfaceStore } from '../memory/surfaceStore.js'
import { handler } from './saveMemory.js'

function memoryKv() {
  const data = new Map()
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

describe('save_memory relationship contract', () => {
  it('marks a direct save distinctly and exposes it to collaborator context', async () => {
    const surfaceStore = createSurfaceStore(memoryKv())
    const sseWriter = { write: vi.fn() }

    await handler({ content: 'Prefers concise decision memos', type: 'preference' }, {
      surfaceStore,
      userId: 'u1',
      sseWriter,
    })

    const facts = await surfaceStore.getFacts('u1')
    expect(facts).toHaveLength(1)
    expect(facts[0]).toMatchObject({
      content: 'Prefers concise decision memos',
      type: 'preference',
      source: 'explicit_tool',
    })

    const context = await createLivingWork({ surfaceStore }).continueWork({
      userId: 'u1',
      surfaceId: 'harbor',
    })
    expect(context.relationshipContext?.text).toContain('Prefers concise decision memos')
    expect(sseWriter.write).toHaveBeenCalledWith(expect.objectContaining({ type: 'memory_saved' }))
  })
})
