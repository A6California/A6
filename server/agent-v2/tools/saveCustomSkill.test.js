import { describe, it, expect, vi } from 'vitest'
import { handler } from './saveCustomSkill.js'

describe('saveCustomSkill tool', () => {
  it('rejects duplicate names before calling the client bridge', async () => {
    const saveCustomSkill = vi.fn()
    const ctx = {
      customSkills: [{ name: 'my-skill' }],
      clientBridge: { saveCustomSkill },
    }
    const r = await handler(
      {
        name: 'my-skill',
        description: 'When the user wants a test',
        instructions: '## Do\n- one thing',
      },
      ctx
    )
    expect(r.error).toMatch(/already exists/)
    expect(saveCustomSkill).not.toHaveBeenCalled()
  })

  it('rejects duplicate when LLM uses spaces but stored skill uses hyphens (matches client normalize)', async () => {
    const saveCustomSkill = vi.fn()
    const ctx = {
      customSkills: [{ name: 'my-skill' }],
      clientBridge: { saveCustomSkill },
    }
    const r = await handler(
      {
        name: 'my skill',
        description: 'When the user wants a test',
        instructions: '## Do\n- one thing',
      },
      ctx
    )
    expect(r.error).toMatch(/already exists/)
    expect(saveCustomSkill).not.toHaveBeenCalled()
  })

  it('rejects names that collide with a built-in skill id', async () => {
    const saveCustomSkill = vi.fn()
    const ctx = { customSkills: [], clientBridge: { saveCustomSkill } }
    const r = await handler(
      {
        name: 'meeting-notes',
        description: 'When the user wants custom meeting notes',
        instructions: '## Do\n- something else',
      },
      ctx
    )
    expect(r.error).toMatch(/reserved for the built-in "meeting-notes"/)
    expect(saveCustomSkill).not.toHaveBeenCalled()
  })

  it('rejects staging-tray built-in collision (spaces normalize to hyphens)', async () => {
    const saveCustomSkill = vi.fn()
    const ctx = { customSkills: [], clientBridge: { saveCustomSkill } }
    const r = await handler(
      {
        name: 'Staging Tray',
        description: 'When organizing',
        instructions: '## Circle\nDo a circle',
      },
      ctx
    )
    expect(r.error).toMatch(/reserved for the built-in "staging-tray"/)
    expect(saveCustomSkill).not.toHaveBeenCalled()
  })

  it('rejects when at max skills (server-side mirror of client cap)', async () => {
    const saveCustomSkill = vi.fn()
    const customSkills = Array.from({ length: 20 }, (_, i) => ({ name: `skill-${i}` }))
    const ctx = { customSkills, clientBridge: { saveCustomSkill } }
    const r = await handler(
      {
        name: 'one-more',
        description: 'Never used',
        instructions: 'N/A',
      },
      ctx
    )
    expect(r.error).toMatch(/Maximum 20 skills/)
    expect(saveCustomSkill).not.toHaveBeenCalled()
  })

  it('calls the bridge and returns saved on success', async () => {
    const ctx = {
      customSkills: [],
      clientBridge: {
        saveCustomSkill: vi.fn(async () => ({ name: 'new-one' })),
      },
    }
    const r = await handler(
      {
        name: 'new-one',
        description: 'When testing',
        instructions: '## Run\nHello',
      },
      ctx
    )
    expect(r.saved).toBe(true)
    expect(r.name).toBe('new-one')
    expect(ctx.clientBridge.saveCustomSkill).toHaveBeenCalledWith({
      name: 'new-one',
      description: 'When testing',
      instructions: '## Run\nHello',
    })
  })

  it('propagates errors from the client bridge', async () => {
    const ctx = {
      customSkills: [],
      clientBridge: {
        saveCustomSkill: vi.fn(async () => ({ error: 'Use only lowercase letters' })),
      },
    }
    const r = await handler(
      { name: 'Bad_Name', description: 'd', instructions: 'i' },
      ctx
    )
    expect(r.error).toBe('Use only lowercase letters')
  })
})
