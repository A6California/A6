import { describe, expect, it } from 'vitest'
import { findMarkdownSkill } from './skillLoader.js'
import { getInlinedSkills } from './_registry.js'
import { matchMarkdownSkillFromUserText } from './skillMatch.js'
import { EM_PROFILES, skillToolsFor } from '../../../src/runtime/em-profiles.js'

describe('annotate skill', () => {
  it('loads from disk and bundled registry with find_text_anchors and find_image_visual_anchors companion tools', () => {
    const disk = findMarkdownSkill('annotate')
    expect(disk).toBeTruthy()
    expect(disk.id).toBe('annotate')
    const toolNames = (disk.tools || []).map((t) => t?.function?.name)
    expect(toolNames).toEqual(['find_text_anchors', 'find_image_visual_anchors'])

    const inlined = getInlinedSkills().find((s) => s.id === 'annotate')
    expect(inlined).toBeTruthy()

    const injected = skillToolsFor(EM_PROFILES.empowered, { companionTools: disk.tools, toolNames: disk.toolNames })
    expect(injected.map((t) => t.function.name)).toEqual(['find_text_anchors', 'find_image_visual_anchors'])
  })

  it('routes clear annotation requests to annotate without matching generic chat', () => {
    expect(matchMarkdownSkillFromUserText('Can you annotate this paragraph with highlights and margin notes?')?.skillId).toBe('annotate')
    expect(matchMarkdownSkillFromUserText('Mark up this text so I can see the thesis and gaps')?.skillId).toBe('annotate')
    expect(matchMarkdownSkillFromUserText('Give me a red-pen critique of this draft')?.skillId).toBe('annotate')
    expect(matchMarkdownSkillFromUserText('What do you think of this idea?')).toBeNull()
  })
})
