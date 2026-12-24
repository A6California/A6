import { describe, expect, it } from 'vitest'
import {
  CAPABILITY,
  canAccessSkill,
  filterAccessibleSkills,
  filterCompanionToolsForAccess,
} from './capabilityPolicy.js'

describe('Em capability policy', () => {
  it('uses one access object for protected skill visibility', () => {
    const skills = [
      { id: 'meeting-notes' },
      { id: 'recipe-authoring' },
      { id: 'capture-page' },
    ]
    const access = {
      [CAPABILITY.RECIPE_AUTHORING]: false,
      [CAPABILITY.CAPTURE_PAGES]: true,
    }

    expect(filterAccessibleSkills(skills, access).map(skill => skill.id)).toEqual([
      'meeting-notes',
      'capture-page',
    ])
    expect(canAccessSkill('meeting-notes', access)).toBe(true)
  })

  it('drops protected companion tools when access is revoked', () => {
    const schemas = [
      { function: { name: 'capture_page' } },
      { function: { name: 'check_in' } },
      { function: { name: 'custom_safe_tool' } },
    ]
    const filtered = filterCompanionToolsForAccess(schemas, {
      capturePages: false,
      checkIns: false,
    })

    expect(filtered.map(schema => schema.function.name)).toEqual(['custom_safe_tool'])
  })
})
