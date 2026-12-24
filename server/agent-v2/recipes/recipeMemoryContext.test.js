import { describe, expect, it, vi } from 'vitest'
import { loadRecipeComposeMemory, previousWorkFromMemory } from './recipeMemoryContext.js'

vi.mock('../memory/contextBuilder.js', () => ({
  buildMemoryContext: vi.fn(async () => ({
    identity: 'Design founder',
    crossSurface: '- **project-a** (2026-05-18): explored layout',
    recentEpisodes: '- **2026-05-18**: sketched flows',
    agentNotes: 'Prefer Monocle tone',
  })),
}))

describe('recipeMemoryContext', () => {
  it('merges identity, cross-surface, and on-surface episodes', async () => {
    const surfaceStore = {
      getSurfaceContext: vi.fn(async () => ({
        episodes: [
          { summary: 'User sketched onboarding', startedAt: Date.now(), origin: 'turn' },
          { summary: 'Old briefing', startedAt: Date.now() - 1, origin: 'recipe:morning-briefing' },
        ],
      })),
      getFacts: vi.fn(async () => ({})),
    }
    const { digest, onSurfaceNotes } = await loadRecipeComposeMemory({
      surfaceStore,
      userId: 'u1',
      surfaceId: 'daily-2026-05-19',
    })
    expect(digest).toContain('Design founder')
    expect(digest).toContain('other canvases')
    expect(onSurfaceNotes).toContain('onboarding')
    expect(onSurfaceNotes).not.toContain('Old briefing')
    expect(surfaceStore.getSurfaceContext).toHaveBeenCalledTimes(1)
    expect(digest).not.toContain('sketched flows')
  })

  it('falls back when digest empty', () => {
    expect(previousWorkFromMemory({ digest: '', fallback: 'Prior thread' })).toBe('Prior thread')
  })
})
