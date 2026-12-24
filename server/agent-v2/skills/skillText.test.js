import { describe, expect, it } from 'vitest'
import { discoverMarkdownSkills } from './skillLoader.js'
import { executeSkillTool, getSkillDirectoryPrompt, getSkillListPrompt } from './index.js'

// Tools local Em never has; a skill must not teach them.
const RETIRED_CHANGE_TOOLS = /`(create_shape|update_shape|delete_shapes|connect_shapes|edit_shape_content|place_relative|pack_in_region|process_meeting_notes)`/

// Every local profile changes the board through change_board, so a skill has one text.
describe('skill text', () => {
  it('no built-in skill keeps per-profile blocks', () => {
    for (const skill of discoverMarkdownSkills()) {
      expect(skill.body, skill.id).not.toMatch(/<!--\s*\/?(classic|lean)\s*-->/)
    }
  })

  it('no built-in skill names a retired change tool', () => {
    for (const skill of discoverMarkdownSkills()) {
      expect(skill.body, skill.id).not.toMatch(RETIRED_CHANGE_TOOLS)
    }
  })

  it('load_skill returns the skill body and the change_board note', async () => {
    const loaded = await executeSkillTool({ name: 'load_skill', arguments: { skill_id: 'staging-tray' } }, { userEmail: 'local' })
    expect(loaded.instructions).toContain('change_board')
    expect(loaded.instructions).not.toContain('`update_shape`')
    expect(loaded.note).toContain('change_board')
  })

  it('the skill list names an id once when it is the name, and beside the name when it differs', () => {
    const list = getSkillListPrompt({ userEmail: 'local' })
    expect(list).toContain('- **compose-layout**: ')
    expect(list).not.toContain('(`compose-layout`)')
    for (const skill of discoverMarkdownSkills().filter((s) => s.name !== s.id)) {
      if (list.includes(`- **${skill.name}**`)) expect(list).toContain(`- **${skill.name}** (\`${skill.id}\`): `)
    }
  })

  it('the skill directory names change_board', () => {
    expect(getSkillDirectoryPrompt({ userEmail: 'local' })).toContain('**change_board**')
  })
})
