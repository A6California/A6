import { describe, expect, it } from 'vitest'
import { resolveIdentityCapabilityAccess } from '../../server/agent-v2/access/capabilityPolicy.js'
import { applySelectionToUserMessage, buildLocalSystemPrompt, buildSystemPrompt } from './localPrompt.js'
import { buildStoreState } from './store-state.js'

describe('local Em v2 prompt', () => {
  it('injects a scene graph and keeps v1 agent names out', () => {
    const storeState = buildStoreState({
      shapes: [
        { id: 'n1', type: 'note', x: 1920, y: 2400, w: 200, h: 120, props: { text: 'hello' } },
      ],
      camera: { x: 0, y: 0, z: 1 },
      selectedIds: ['n1'],
    })
    const { prompt, scene, sceneContext } = buildLocalSystemPrompt({
      storeState,
      capabilityAccess: resolveIdentityCapabilityAccess({ userEmail: 'local', userId: 'local' }),
    })
    expect(prompt).toMatch(/You are Em/)
    expect(prompt).toMatch(/Current scene/)
    expect(prompt).toMatch(/gridRef/)
    expect(prompt).toContain('n1')
    expect(prompt).not.toMatch(/Thought Partner/)
    expect(prompt).not.toMatch(/Canvas Agent/)
    expect(scene.shapeCount).toBe(1)
    expect(sceneContext.summaryComplete).toBe(true)
    expect(sceneContext.shapeCount).toBe(1)
  })

  it('keeps the stable half identical when the board, memory, task and notes change', () => {
    const a = buildLocalSystemPrompt({
      storeState: buildStoreState({ shapes: [{ id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 120, props: { text: 'alpha' } }] }),
    })
    const b = buildLocalSystemPrompt({
      memoryPrompt: '## Collaborator Context\n- Kiln firing on Tuesday',
      activeTaskPrompt: '## Active task\nGoal: three columns',
      notesPrompt: '## Notes\nflights',
      viewport: { x: 0, y: 0, width: 1400, height: 900 },
      storeState: buildStoreState({ shapes: [{ id: 'n2', type: 'note', x: 900, y: 0, w: 200, h: 120, props: { text: 'beta' } }] }),
    })
    expect(b.stablePrompt).toBe(a.stablePrompt)
    for (const moving of ['n1', 'n2', 'Kiln', 'Active task', 'flights', '## Current scene']) {
      expect(b.stablePrompt).not.toContain(moving)
    }
    expect(b.livePrompt).toContain('Kiln firing on Tuesday')
    expect(b.livePrompt).toContain('n2')
    expect(b.prompt).toBe(`${b.stablePrompt}\n\n${b.livePrompt}`)
  })

  it('keeps board honesty, viewport membership, and checking your work in the assembler', () => {
    const prompt = buildSystemPrompt({
      scene: {
        shapeCount: 2,
        page: { name: 'Home' },
        shapes: [
          { id: 's1', type: 'note', x: 120, y: 200, w: 160, h: 120, content: 'On' },
          { id: 's2', type: 'note', x: -2200, y: 100, w: 160, h: 120, content: 'Off' },
        ],
      },
      viewport: { x: 0, y: 0, width: 1400, height: 900 },
    })
    expect(prompt).toContain('The live board is the truth now. Chat, memory, and your own plan are history')
    expect(prompt).toContain('Viewport membership (authoritative')
    expect(prompt).toContain('On-screen now (1): On')
    expect(prompt).toContain('Off-screen now (1): Off')
    expect(prompt).toContain('If a change was sent but not confirmed, don\'t call it done.')
    expect(prompt).toContain('Never say "it looks right" or "I can see it" without looking')
  })

  it('prefixes the user turn with [SELECTED] so "this" is not ambiguous', () => {
    const storeState = buildStoreState({
      shapes: [
        {
          id: 'image-4LUebKLS12',
          type: 'image',
          x: 100,
          y: 100,
          w: 338,
          h: 600,
          meta: { visualSummary: 'A person peering over a tablet' },
        },
      ],
      selectedIds: ['image-4LUebKLS12'],
    })
    const { scene } = buildLocalSystemPrompt({
      storeState,
      capabilityAccess: resolveIdentityCapabilityAccess({ userEmail: 'local', userId: 'local' }),
    })
    const prefixed = applySelectionToUserMessage('can you describe this image?', scene)
    expect(prefixed).toContain('[SELECTED SHAPE')
    expect(prefixed).toContain('image-4LUebKLS12')
    expect(prefixed).toContain('A person peering over a tablet')
    expect(prefixed).toContain('do not ask for clarification')
    expect(prefixed).toContain('[In focus: they have this selected right now.')
    expect(prefixed).toMatch(/can you describe this image\?$/)
    expect(applySelectionToUserMessage('hello', { selectedShapes: [] })).toBe('hello')
  })
})
