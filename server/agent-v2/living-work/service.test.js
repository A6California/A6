import { describe, expect, it, vi } from 'vitest'
import { createLivingWork } from './service.js'
import { formatLivingWorkForPrompt } from './projections.js'

function createStore({ surface, facts = [], portrait = null, workspace = [] } = {}) {
  return {
    getSurfaceContext: vi.fn(async () => surface || { conversation: [], episodes: [], meta: {} }),
    getFacts: vi.fn(async () => facts),
    getPortrait: vi.fn(async () => portrait),
    getEpisodesAcrossSurfaces: vi.fn(async () => workspace),
    addEpisode: vi.fn(async (_userId, _surfaceId, episode) => episode),
  }
}

describe('Living Work service', () => {
  it('separates current-surface work from person-level context', async () => {
    const store = createStore({
      surface: {
        conversation: [],
        episodes: [{ id: 'ep_harbor', summary: 'Refined the Harbor Studio interview.', startedAt: 9 }],
        meta: {},
      },
      facts: [
        { id: 'explicit', type: 'preference', content: 'Prefers concise trade-offs', source: 'user' },
        { id: 'project', type: 'goal', content: 'Finish Northwind field notes', source: 'user' },
        { id: 'single', type: 'identity', content: 'Always thinks in sketches', source: 'turn_processor' },
      ],
    })

    const context = await createLivingWork({ surfaceStore: store }).continueWork({
      userId: 'u1',
      surfaceId: 'harbor',
    })
    const prompt = formatLivingWorkForPrompt(context)

    expect(prompt).toContain('## Current Surface Continuity')
    expect(prompt).toContain('Harbor Studio interview')
    expect(prompt).toContain('## Collaborator Context')
    expect(prompt).toContain('Prefers concise trade-offs')
    expect(prompt).not.toContain('Northwind')
    expect(prompt).not.toContain('sketches')
    expect(store.getEpisodesAcrossSurfaces).not.toHaveBeenCalled()
  })

  it('quarantines watcher-only interpretation from always-on continuation', async () => {
    const store = createStore({
      surface: {
        conversation: [],
        episodes: [{ id: 'epw_bad', origin: 'watcher', summary: 'A timeline sketch appeared.', startedAt: 9 }],
        meta: {},
      },
    })
    const context = await createLivingWork({ surfaceStore: store }).continueWork({
      userId: 'u1',
      surfaceId: 'harbor',
    })
    expect(context.workContext).toBeNull()
    expect(formatLivingWorkForPrompt(context)).not.toContain('timeline sketch')
  })

  it('keeps a new surface free of other-surface work', async () => {
    const store = createStore({
      surface: { conversation: [], episodes: [], meta: {} },
      workspace: [{ id: 'other', surfaceId: 'northwind', summary: 'Built a timeline sketch', startedAt: 8 }],
    })
    const context = await createLivingWork({ surfaceStore: store }).continueWork({
      userId: 'u1',
      surfaceId: 'new-surface',
    })
    expect(context.workContext).toBeNull()
    expect(context.crossSurface).toBeNull()
    expect(store.getEpisodesAcrossSurfaces).not.toHaveBeenCalled()
  })

  it('connects to other surfaces deliberately and returns provenance', async () => {
    const store = createStore({
      surface: {
        conversation: [],
        episodes: [{ id: 'current', summary: 'Harbor Studio interview', startedAt: 10 }],
        meta: { label: 'Harbor Studio' },
      },
      workspace: [
        {
          id: 'northwind-1',
          surfaceId: 'northwind',
          surfaceLabel: 'Northwind Field Guide',
          summary: 'Compared trail-map notes',
          startedAt: 8,
          origin: 'turn',
        },
        {
          id: 'finance-1',
          surfaceId: 'finance',
          surfaceLabel: 'Finance',
          summary: 'Modeled runway',
          startedAt: 7,
          origin: 'turn',
        },
      ],
    })
    const result = await createLivingWork({ surfaceStore: store }).connectWork({
      userId: 'u1',
      surfaceId: 'harbor',
      query: 'trail-map notes',
      scope: 'workspace',
    })

    expect(result.matches).toHaveLength(1)
    expect(result.matches[0]).toMatchObject({
      kind: 'work_event',
      eventId: 'northwind-1',
      surfaceId: 'northwind',
      surfaceLabel: 'Northwind Field Guide',
      source: 'turn',
    })
    expect(result.matches[0].score).toBeGreaterThan(0)
    expect(result.excludedSurfaceId).toBe('harbor')
    expect(store.getSurfaceContext).not.toHaveBeenCalled()
  })

  it('keeps current-surface and workspace queries distinct', async () => {
    const store = createStore({
      surface: {
        conversation: [],
        episodes: [{ id: 'current', summary: 'Harbor hiring notes', startedAt: 10 }],
        meta: { label: 'Harbor Studio' },
      },
      workspace: [{ id: 'other', surfaceId: 'hiring', summary: 'Harbor hiring notes', startedAt: 8 }],
    })
    const livingWork = createLivingWork({ surfaceStore: store })
    const current = await livingWork.connectWork({
      userId: 'u1', surfaceId: 'harbor', query: 'hiring notes', scope: 'current_surface',
    })
    expect(current.matches.map((match) => match.surfaceId)).toEqual(['harbor'])
    expect(store.getEpisodesAcrossSurfaces).not.toHaveBeenCalled()

    const workspace = await livingWork.connectWork({
      userId: 'u1', surfaceId: 'harbor', query: 'hiring notes', scope: 'workspace',
    })
    expect(workspace.matches.map((match) => match.surfaceId)).toEqual(['hiring'])
  })

  it('uses the current surface label for deliberate recall', async () => {
    const store = createStore({
      surface: {
        conversation: [],
        episodes: [{ id: 'current', summary: 'Refined interview questions', startedAt: 10 }],
        meta: { label: 'Harbor Studio brief' },
      },
    })
    const result = await createLivingWork({ surfaceStore: store }).connectWork({
      userId: 'u1', surfaceId: 'harbor', query: 'Harbor Studio', scope: 'current_surface',
    })
    expect(result.matches).toHaveLength(1)
    expect(result.matches[0].surfaceLabel).toBe('Harbor Studio brief')
  })

  it('rechecks workspace exclusion and skips empty events at the facade', async () => {
    const store = createStore({
      workspace: [
        { id: 'wrong', surfaceId: 'harbor', summary: 'Harbor hiring notes', startedAt: 10 },
        { id: 'empty', surfaceId: 'northwind', surfaceLabel: 'Northwind Field Guide', summary: '   ', startedAt: 9 },
        { id: 'other', surfaceId: 'hiring', summary: 'Harbor hiring notes', startedAt: 8 },
      ],
    })
    const result = await createLivingWork({ surfaceStore: store }).connectWork({
      userId: 'u1', surfaceId: 'harbor', query: 'Harbor hiring notes', scope: 'workspace',
    })
    expect(result.matches.map((match) => match.eventId)).toEqual(['other'])
  })

  it('validates scope on every work write and fixes the event origin', async () => {
    const store = createStore()
    const livingWork = createLivingWork({ surfaceStore: store })

    await livingWork.recordObservation({
      userId: 'u1',
      surfaceId: 'harbor',
      episode: { id: 'epw_1', summary: 'A bounded observation', startedAt: 9, origin: 'turn' },
    })
    expect(store.addEpisode).toHaveBeenCalledWith('u1', 'harbor', expect.objectContaining({
      id: 'epw_1',
      origin: 'watcher',
    }))

    await expect(livingWork.recordWorkEvent({
      userId: 'u1',
      surfaceId: 'harbor',
      event: { surfaceId: 'northwind', summary: 'Wrong room' },
    })).rejects.toThrow('does not match')
    expect(store.addEpisode).toHaveBeenCalledTimes(1)

    await livingWork.recordWorkEvent({
      userId: 'u1',
      surfaceId: 'harbor',
      event: { summary: 'Still bounded', startedAt: 'not-a-time', origin: 'turn' },
    })
    expect(store.addEpisode).toHaveBeenLastCalledWith('u1', 'harbor', expect.objectContaining({
      startedAt: expect.any(Number),
    }))
    await expect(livingWork.recordWorkEvent({
      userId: 'u1',
      surfaceId: 'harbor',
      event: { summary: 'Unknown writer', origin: 'mystery' },
    })).rejects.toThrow()
  })

  it('does not inject a stored portrait when no eligible facts remain', async () => {
    const store = createStore({
      portrait: { text: 'Stale invented claim from old KV cache.', source: 'dream', updatedAt: 1 },
      facts: [{
        id: 'dismissed',
        type: 'preference',
        content: 'Prefers long narrative reports',
        source: 'user',
        status: 'dismissed',
      }],
    })
    const context = await createLivingWork({ surfaceStore: store }).continueWork({
      userId: 'u1', surfaceId: 'harbor',
    })
    const prompt = formatLivingWorkForPrompt(context)
    expect(context.relationshipContext).toBeNull()
    expect(context.portrait).toBeNull()
    expect(prompt).not.toContain('Collaborator Context')
    expect(prompt).not.toContain('Stale invented claim')
    expect(prompt).not.toContain('Prefers long narrative reports')
  })

  it('keeps new explicit facts authoritative over a stored portrait', async () => {
    const store = createStore({
      portrait: { text: 'Alex likes long narrative reports.', source: 'dream', updatedAt: 1 },
      facts: [{
        id: 'corrected',
        type: 'preference',
        content: 'Prefers concise decision memos',
        source: 'explicit_tool',
        createdAt: '2026-09-04T00:00:00Z',
      }],
    })
    const context = await createLivingWork({ surfaceStore: store }).continueWork({
      userId: 'u1', surfaceId: 'harbor',
    })
    expect(context.portraitSource).toBe('projected')
    expect(context.portrait).toContain('Explicit collaborator context')
    expect(context.portrait).toContain('Prefers concise decision memos')
    expect(context.portrait).not.toContain('Alex likes long narrative reports')
  })

  it('validates person scope before reading collaborator context', async () => {
    const store = createStore()
    await expect(createLivingWork({ surfaceStore: store }).knowCollaborator({ userId: '' })).rejects.toThrow()
    expect(store.getFacts).not.toHaveBeenCalled()
  })
})
