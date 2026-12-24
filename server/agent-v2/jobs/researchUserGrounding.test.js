import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../memory/contextBuilder.js', () => ({
  buildMemoryContext: vi.fn(async () => ({
    identity: '- Atlas is the user\'s personal knowledge topology — not a product suite.',
    reminders: null,
    agentNotes: '- Keep Atlas distinct from Atlassian.',
    conversationSummary: 'User: Research Atlas as I describe it on the board.',
  })),
}))

import {
  USER_GROUNDING_CHAR_BUDGET,
  USER_DEFINITION_WINS_INSTRUCTION,
  GROUNDING_SECTION_PRIORITY,
  applyGroundingBudget,
  assembleUserGrounding,
  buildGroundingSections,
  formatUserGroundingForPrompt,
  extractCanvasGroundingFromStoreState,
  extractMemoryGroundingSections,
  captureResearchUserGrounding,
} from './researchUserGrounding.js'
import { createEmJob, deriveSearchSubject, buildResearchQueries } from './museJobStore.js'
import { buildMemoryContext } from '../memory/contextBuilder.js'

describe('research user grounding — budget', () => {
  it('drops lower-priority sections whole when over budget', () => {
    const focused = 'F'.repeat(1800)
    const memory = 'M'.repeat(1200)
    const overview = 'O'.repeat(2000)
    const sections = buildGroundingSections({
      focusedCanvas: focused,
      memoryFacts: memory,
      boardOverview: overview,
    })
    const result = applyGroundingBudget(sections, 3200)

    expect(result.included[0]).toBe('focused_canvas')
    expect(result.included).toContain('memory_facts')
    expect(result.dropped).toContain('board_overview')
    expect(result.text).toContain(focused)
    expect(result.text).not.toContain(overview)
  })

  it('is deterministic: same inputs → same included/dropped order', () => {
    const sections = buildGroundingSections({
      focusedCanvas: 'Atlas is a personal knowledge topology.',
      memoryFacts: 'User builds Atlas as a spatial memory system.',
      agentNotes: 'Do not confuse with Atlassian Atlas.',
      conversation: 'User asked for a deep dive on Atlas.',
      boardOverview: 'shape-1 [note] "misc"',
    })
    const a = applyGroundingBudget(sections, USER_GROUNDING_CHAR_BUDGET)
    const b = applyGroundingBudget(sections, USER_GROUNDING_CHAR_BUDGET)
    expect(a.included).toEqual(b.included)
    expect(a.dropped).toEqual(b.dropped)
    expect(a.text).toBe(b.text)
  })

  it('priority order matches GROUNDING_SECTION_PRIORITY', () => {
    expect(GROUNDING_SECTION_PRIORITY).toEqual([
      'focused_canvas',
      'memory_facts',
      'agent_notes',
      'conversation',
      'board_overview',
    ])
    const ids = buildGroundingSections({
      focusedCanvas: 'a',
      memoryFacts: 'b',
      agentNotes: 'c',
      conversation: 'd',
      boardOverview: 'e',
    }).map((s) => s.id)
    expect(ids).toEqual(GROUNDING_SECTION_PRIORITY)
  })

  it('never splits mid-section when dropping for budget', () => {
    const definition = 'Atlas is a spatial memory lattice connecting notes, episodes, and projects.'
    const sections = buildGroundingSections({
      focusedCanvas: definition,
      memoryFacts: 'X'.repeat(5000),
    })
    const result = applyGroundingBudget(sections, 800)
    expect(result.included).toEqual(['focused_canvas'])
    expect(result.dropped).toContain('memory_facts')
    expect(result.text).toContain(definition)
  })
})

describe('formatUserGroundingForPrompt', () => {
  it('includes the user-definition-wins instruction', () => {
    const out = formatUserGroundingForPrompt({ text: 'Atlas is a personal topology.' })
    expect(out).toContain(USER_DEFINITION_WINS_INSTRUCTION)
    expect(out).toContain('Atlas is a personal topology.')
    expect(out).toMatch(/do not silently substitute/i)
    expect(out).toMatch(/thesis of this report MUST be consistent/i)
  })

  it('returns empty string for legacy / missing grounding', () => {
    expect(formatUserGroundingForPrompt(null)).toBe('')
    expect(formatUserGroundingForPrompt(undefined)).toBe('')
    expect(formatUserGroundingForPrompt({})).toBe('')
    expect(formatUserGroundingForPrompt({ text: '   ' })).toBe('')
  })
})

describe('canvas + memory extraction', () => {
  it('extracts focused shape content and overview previews', () => {
    const storeState = {
      shapes: {
        'shape:atlas': {
          id: 'shape:atlas',
          type: 'note',
          x: 0,
          y: 0,
          props: {
            content:
              'Atlas: a personal knowledge topology that links notes, episodes, and project canvases into one spatial memory. Not Atlassian.',
          },
        },
        'shape:other': {
          id: 'shape:other',
          type: 'note',
          x: 100,
          y: 0,
          props: { content: 'Unrelated shopping list' },
        },
      },
      selectedIds: ['shape:atlas'],
      camera: { x: 0, y: 0, zoom: 1 },
      currentPageId: 'page-1',
      pages: { 'page-1': { name: 'Page 1' } },
    }
    const { focusedCanvas, boardOverview } = extractCanvasGroundingFromStoreState(storeState)
    expect(focusedCanvas).toMatch(/personal knowledge topology/)
    expect(focusedCanvas).not.toMatch(/shopping list/)
    expect(boardOverview).toMatch(/shape:other/)
  })

  it('pulls identity and notes from memory context', () => {
    const mem = extractMemoryGroundingSections({
      identity: '- Atlas is my system',
      agentNotes: '- private meaning',
      conversationSummary: 'User: deep dive Atlas',
    })
    expect(mem.memoryFacts).toContain('Atlas is my system')
    expect(mem.agentNotes).toContain('private meaning')
    expect(mem.conversation).toContain('deep dive Atlas')
  })
})

describe('captureResearchUserGrounding', () => {
  beforeEach(() => {
    buildMemoryContext.mockClear()
  })

  it('captures board + memory into a budgeted userGrounding record', async () => {
    const grounding = await captureResearchUserGrounding({
      userId: 'u1',
      surfaceId: 's1',
      surfaceStore: {
        getSurfaceContext: async () => ({ conversation: [], episodes: [], meta: {} }),
        getFacts: async () => [],
      },
      getStoreState: () => ({
        shapes: {
          'shape:1': {
            id: 'shape:1',
            type: 'note',
            props: {
              content:
                'Atlas is the founder\'s personal knowledge topology — a spatial memory of notes and projects, unrelated to Atlassian Atlas.',
            },
          },
        },
        selectedIds: ['shape:1'],
        camera: { x: 0, y: 0, zoom: 1 },
        currentPageId: 'page-1',
        pages: { 'page-1': { name: 'Page 1' } },
      }),
    })

    expect(grounding).toBeTruthy()
    expect(grounding.text).toMatch(/personal knowledge topology/)
    expect(grounding.text).toMatch(/Keep Atlas distinct/)
    expect(grounding.charBudget).toBe(USER_GROUNDING_CHAR_BUDGET)
    expect(grounding.included.length).toBeGreaterThan(0)
    expect(grounding.chars).toBeLessThanOrEqual(USER_GROUNDING_CHAR_BUDGET + 80)
  })

  it('returns null when nothing is available', async () => {
    const grounding = await captureResearchUserGrounding({})
    expect(grounding).toBeNull()
  })
})

describe('createEmJob — persist userGrounding without leaking into search', () => {
  it('persists userGrounding on the job record', async () => {
    const saved = []
    const kv = {
      set: async (_key, job) => {
        saved.push(job)
      },
      rpush: async () => 1,
    }
    const userGrounding = assembleUserGrounding({
      focusedCanvas: 'Atlas is a personal knowledge topology.',
      memoryFacts: '- Prefers private definitions over public ones.',
    })
    const job = await createEmJob(kv, {
      userId: 'u1',
      surfaceId: 's1',
      topic: 'Atlas knowledge systems',
      title: 'Atlas as personal topology',
      userGrounding,
    })

    expect(job.userGrounding.text).toContain('personal knowledge topology')
    expect(saved[0].userGrounding.text).toContain('personal knowledge topology')
    // Must not appear in search queries
    for (const q of job.researchQueries) {
      expect(q).not.toContain('personal knowledge topology')
      expect(q).not.toContain('Prefers private definitions')
    }
    expect(job.searchSubject).not.toContain('personal knowledge topology')
  })

  it('loads and steps fine when userGrounding is absent (legacy jobs)', async () => {
    const kv = {
      set: async () => {},
      rpush: async () => 1,
      get: async () => null,
    }
    const job = await createEmJob(kv, {
      userId: 'u1',
      surfaceId: 's1',
      topic: 'edge computing',
      title: 'Edge Computing 2026',
    })
    expect(job.userGrounding).toBeUndefined()
    expect(job.researchQueries.length).toBeGreaterThan(0)
    // deriveSearchSubject path unchanged
    expect(deriveSearchSubject(job.topic, job.title)).toBe(job.topic)
  })

  it('never feeds grounding text into deriveSearchSubject / buildResearchQueries', () => {
    const groundingText =
      'Atlas is a personal knowledge topology linking notes and episodes. Do not use the Atlassian meaning.'
    const topic = 'Atlas systems research'
    const title = 'Atlas'
    const subject = deriveSearchSubject(topic, title)
    const queries = buildResearchQueries(topic, { title, focusAreas: ['architecture'] })
    expect(subject).not.toContain('personal knowledge topology')
    expect(queries.join(' ')).not.toContain('personal knowledge topology')
    expect(queries.join(' ')).not.toContain(groundingText)
  })
})
