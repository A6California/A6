import { describe, expect, it } from 'vitest'
import { DEFAULT_EM_PROFILE, EM_PROFILES, offProfileAnswer, profileOffers, resolveEmProfile, skillToolsFor, toolsForProfile } from './em-profiles.js'
import { needsApproval } from './bulk-approval.js'
import { buildTurnRecord } from './turn-journal.js'
import { findMarkdownSkill } from '../../server/agent-v2/skills/skillLoader.js'

const tool = (name) => ({ type: 'function', function: { name } })

describe('Em profiles', () => {
  it('is empowered unless the request or the server names another profile', () => {
    expect(resolveEmProfile({ env: {} }).id).toBe('empowered')
    expect(resolveEmProfile({ env: { A6_EM_PROFILE: 'skills' } }).id).toBe('skills')
    expect(resolveEmProfile({ requested: 'skills', env: { A6_EM_PROFILE: 'empowered' } }).id).toBe('skills')
    expect(resolveEmProfile({ requested: 'SKILLS ', env: {} }).id).toBe('skills')
    // classic, lean and bridge are gone: naming them gets the default.
    expect(resolveEmProfile({ requested: 'classic', env: {} }).id).toBe('empowered')
    expect(resolveEmProfile({ requested: 'lean', env: { A6_EM_PROFILE: 'bridge' } }).id).toBe('empowered')
    expect(resolveEmProfile({ requested: 'toString', env: { A6_EM_PROFILE: 'nope' } }).id).toBe('empowered')
  })

  it('skills offers its short list plus change_board, and nothing else', () => {
    const all = ['create_shape', 'update_shape', 'delete_shapes', 'observe_canvas', 'search_workspace', 'web_search', 'memory', 'canvas_bash', 'recipes', 'observe_canvas'].map(tool)
    const names = toolsForProfile(EM_PROFILES.skills, all).map((t) => t.function.name)
    expect(names).toEqual(['observe_canvas', 'web_search', 'memory', 'canvas_bash', 'change_board'])
  })

  it('skills answers a call to a tool it does not offer instead of running it', () => {
    const offered = ['observe_canvas', 'change_board']
    expect(offProfileAnswer(EM_PROFILES.skills, 'change_board', offered)).toBeNull()
    const answer = offProfileAnswer(EM_PROFILES.skills, 'create_shape', offered)
    expect(answer).toMatchObject({ code: 'tool_not_offered', confirmed: false })
    expect(answer.error).toMatch(/change_board/)
  })

  it('a refused tool sends Em to her own tools, and never names a profile', () => {
    const answer = offProfileAnswer(EM_PROFILES.skills, 'create_shape', ['observe_canvas', 'change_board'])
    expect(answer.error).toMatch(/Do the same work with your own tools/)
    expect(answer.error).not.toMatch(/\btrial\b|Classic|profile/i)
  })

  it('skills asks only before deleting several of the person\'s items', () => {
    const edits = { counts: { create: 0, update: 30, move: 24, delete: 0 } }
    const deletes = { counts: { create: 0, update: 0, move: 0, delete: 3 } }
    expect(needsApproval(edits)).toBe(true)
    expect(needsApproval(edits, EM_PROFILES.skills.approval)).toBe(false)
    expect(needsApproval(deletes, EM_PROFILES.skills.approval)).toBe(true)
    expect(needsApproval({ counts: { delete: 2 } }, EM_PROFILES.skills.approval)).toBe(false)
  })

  it('the journal row says which Em ran and how often it asked', () => {
    const row = buildTurnRecord({ ok: true, profile: 'skills', approvals: 2 })
    expect(row.profile).toBe('skills')
    expect(row.approvals).toBe(2)
    const plain = buildTurnRecord({ ok: true, profile: 'not a profile!', approvals: 0 })
    expect(plain.profile).toBeUndefined()
    expect(plain.approvals).toBeUndefined()
  })

  it('the skills profile unlocks a builder tool only when its skill is loaded', () => {
    const all = [...EM_PROFILES.skills.tools, 'execute_canvas_program'].map(tool)
    // Nothing extra in the per-turn list.
    expect(toolsForProfile(EM_PROFILES.skills, all).map((t) => t.function.name)).not.toContain('execute_canvas_program')
    const composeLayout = findMarkdownSkill('compose-layout')
    const available = [tool('execute_canvas_program'), tool('create_shape')]
    expect(skillToolsFor(EM_PROFILES.skills, { toolNames: composeLayout.toolNames, available }).map((t) => t.function.name)).toEqual(['execute_canvas_program'])
    expect(skillToolsFor(EM_PROFILES.skills, { toolNames: findMarkdownSkill('annotate').toolNames, available })).toEqual([])
  })

  it('a skill\'s own ```tools block is offered on the skills profile', () => {
    const readStyle = findMarkdownSkill('read-style')
    const companionTools = readStyle.tools
    const names = (list) => list.map((t) => t.function.name)
    expect(names(skillToolsFor(EM_PROFILES.skills, { companionTools }))).toEqual(names(companionTools))
  })

  it('a named tool the turn cannot offer stays off, and a tool is offered once', () => {
    const block = [tool('query_pathways')]
    const got = skillToolsFor(EM_PROFILES.skills, {
      companionTools: block,
      toolNames: ['query_pathways', 'reference_hunt', 'execute_canvas_program'],
      available: [tool('execute_canvas_program'), tool('query_pathways')],
    })
    expect(got.map((t) => t.function.name)).toEqual(['query_pathways', 'execute_canvas_program'])
  })
})

describe('the empowered profile (the default)', () => {
  it('is the default, and skills stays reachable by name as the control', () => {
    expect(DEFAULT_EM_PROFILE).toBe('empowered')
    expect(resolveEmProfile({ env: {} })).toBe(EM_PROFILES.empowered)
    expect(resolveEmProfile({ env: { A6_EM_PROFILE: 'empowered' } })).toBe(EM_PROFILES.empowered)
    expect(resolveEmProfile({ requested: ' Empowered', env: {} }).empowered).toBe(true)
    expect(resolveEmProfile({ env: { A6_EM_PROFILE: 'skills' } })).toBe(EM_PROFILES.skills)
    expect(EM_PROFILES.skills.empowered).toBeUndefined()
  })

  it('offers the same tools as skills, with a glance that has no preview caveat and more looks', () => {
    expect(profileOffers(EM_PROFILES.empowered)).toEqual(profileOffers(EM_PROFILES.skills))
    expect(EM_PROFILES.empowered).toMatchObject({ approval: 'deletes', skillTools: true })
    const all = [...EM_PROFILES.skills.tools, 'create_shape'].map(tool)
    const glance = (profile) => toolsForProfile(profile, all).find((t) => t.function.name === 'glance').function.description
    expect(glance(EM_PROFILES.skills)).toMatch(/simplified preview/)
    expect(glance(EM_PROFILES.empowered)).not.toMatch(/simplified preview|verify_visual/)
    expect(glance(EM_PROFILES.empowered)).toMatch(/Up to 6 per turn/)
    // observe_canvas keeps the skills shape.
    const observe = (profile) => toolsForProfile(profile, all).find((t) => t.function.name === 'observe_canvas')
    expect(observe(EM_PROFILES.empowered)).toBe(observe(EM_PROFILES.skills))
  })
})

// Em Policy P5: she knows what she can do. The soul and a profile's own lines
// name only tools that profile offers, so Em never reaches for one she lacks.
describe('Em knows her own tools (Em Policy P5)', () => {
  const TOOL_NAME = /\b[a-z]+(?:_[a-z]+)+\b|\bcompose[A-Z]\w*\b|\bapplyTemplate\w*\b/g
  // The canvas program's ops (composeRecipe, composeLayout, composeStyledPages, applyTemplate…).
  const COMPOSE_OP = /^(?:compose[A-Z]|applyTemplate)/
  const named = (text) => [...new Set(String(text).match(TOOL_NAME) || [])]
  // The one line that lists names Em may meet in older messages and says they are not here.
  const notHere = (text) => String(text).split('\n').filter((line) => !/are not available here/.test(line)).join('\n')
  // Words with an underscore that are not tool names.
  const NOT_TOOLS = new Set(['js_exec', 'skill_id'])

  it('the one-file prompt the skills profile reads names only tools it can reach, and no notes', async () => {
    const { buildLocalSystemPrompt } = await import('./localPrompt.js')
    const { discoverMarkdownSkills } = await import('../../server/agent-v2/skills/skillLoader.js')
    const profile = EM_PROFILES.skills
    const offers = profileOffers(profile)
    const { prompt, stablePrompt } = buildLocalSystemPrompt({
      storeState: { shapes: [], bindings: [] },
      capabilityAccess: { boardGlance: true },
      emProfile: profile.id,
      offers,
      skillTools: true,
      emPrompt: true,
    })
    const bySkill = new Set(discoverMarkdownSkills().flatMap((skill) => [...(skill.toolNames || []), ...(skill.tools || []).map((tool) => tool?.function?.name)]))
    const missing = named(notHere(prompt)).filter((name) => !offers.includes(name) && !NOT_TOOLS.has(name) && !bySkill.has(name) && !COMPOSE_OP.test(name))
    expect(missing).toEqual([])
    expect(stablePrompt).toMatch(/^## Who you are/)
    expect(stablePrompt).not.toMatch(/<!--|-->|\{\{/)
    expect(stablePrompt).toContain('When they ask you to check a source or its findings, open the source itself with `read_page`')
    expect(stablePrompt).toContain('You are Em, A6\'s thinking partner.')
  })

  it('the empowered prompt names only tools it can reach, has no notes, no dashes, and its own loop', async () => {
    const { buildLocalSystemPrompt } = await import('./localPrompt.js')
    const { discoverMarkdownSkills } = await import('../../server/agent-v2/skills/skillLoader.js')
    const profile = EM_PROFILES.empowered
    const offers = profileOffers(profile)
    const build = (emProfile, p) => buildLocalSystemPrompt({ storeState: { shapes: [], bindings: [] }, capabilityAccess: { boardGlance: true }, emProfile, offers: profileOffers(p), skillTools: true, emPrompt: true })
    const { prompt, stablePrompt } = build(profile.id, profile)
    const bySkill = new Set(discoverMarkdownSkills().flatMap((skill) => [...(skill.toolNames || []), ...(skill.tools || []).map((tool) => tool?.function?.name)]))
    const missing = named(notHere(prompt)).filter((name) => !offers.includes(name) && !NOT_TOOLS.has(name) && !bySkill.has(name) && !COMPOSE_OP.test(name))
    expect(missing).toEqual([])
    expect(stablePrompt).toMatch(/^## Who you are/)
    expect(stablePrompt).not.toMatch(/<!--|-->|\{\{/)
    // The generated skills list has its own dashes; the file itself has none.
    expect((await import('../../server/agent-v2/prompt/emPrompt.js')).readEmpoweredPromptFile()).not.toMatch(/—/)
    expect(stablePrompt).toContain('live board picture comes back with your edit')
    // Asked to check a source, Em reads it first (A6-639).
    expect(stablePrompt).toMatch(/`recall_research`/)
    expect(stablePrompt).toContain('When they ask you to check a source or its findings, open the source itself with `read_page`')
    // The control keeps its own file.
    expect(build('skills', EM_PROFILES.skills).stablePrompt).not.toContain('live board picture comes back with your edit')
  })
})
