import { describe, it, expect } from 'vitest'
import {
  getSkillDirectoryPrompt,
  executeSkillTool,
  userSkillCollidesWithBuiltin,
  filterNonCollidingUserSkills,
  getVisibleSkillInventory,
} from './index.js'

describe('user skill vs built-in collision (A6-217)', () => {
  it('userSkillCollidesWithBuiltin detects built-in ids', () => {
    expect(userSkillCollidesWithBuiltin('staging-tray')).toBe(true)
    expect(userSkillCollidesWithBuiltin('Meeting Notes')).toBe(true)
    expect(userSkillCollidesWithBuiltin('standup-notes')).toBe(false)
  })

  it('filterNonCollidingUserSkills drops colliding enabled skills', () => {
    const filtered = filterNonCollidingUserSkills([
      { name: 'staging-tray', description: 'circle', enabled: true },
      { name: 'standup-notes', description: 'standup', enabled: true },
      { name: 'meeting-notes', description: 'custom', enabled: true },
      { name: 'disabled-ok', description: 'x', enabled: false },
    ])
    expect(filtered.map((s) => s.name)).toEqual(['standup-notes'])
  })

  it('getSkillDirectoryPrompt omits colliding user skills', () => {
    const prompt = getSkillDirectoryPrompt({
      userSkills: [
        {
          name: 'staging-tray',
          description: 'I will organize your selection into a circle.',
          enabled: true,
        },
        {
          name: 'standup-notes',
          description: 'When the user says standup',
          enabled: true,
        },
      ],
    })
    expect(prompt).toContain('standup-notes')
    expect(prompt).toContain('### User skills')
    // Built-in still listed under markdown skills
    expect(prompt).toMatch(/staging-tray/)
    // User colliding description must not appear
    expect(prompt).not.toContain('into a circle')
  })

  it('the visible inventory omits colliding user skills', () => {
    const inventory = getVisibleSkillInventory({
      userSkills: [
        { name: 'staging-tray', description: 'circle', enabled: true },
        { name: 'my-custom', description: 'custom', enabled: true },
      ],
    })
    expect(inventory.userAuthored).toEqual(['my-custom'])
    expect(inventory.builtIn).toContain('staging-tray')
  })
})
