import { describe, expect, it } from 'vitest'
import { CAPABILITY_MAP, buildToolMapPrompt, capabilitiesFor } from './toolMap.js'
import { buildSystemPrompt } from '../../../src/runtime/localPrompt.js'
import { getCoreToolsForUser } from '../tools/index.js'

describe('tool map', () => {
  it('states the planning rule and every capability once', () => {
    const prompt = buildToolMapPrompt()
    expect(prompt).toContain('not from the words used')
    for (const c of CAPABILITY_MAP) expect(prompt).toContain(`| ${c.id} |`)
  })

  it('sits in Em\'s system prompt as the capability table, before the skills list', () => {
    const prompt = buildSystemPrompt({ offers: ['change_board', 'web_search', 'load_skill'], skillTools: true })
    const table = prompt.indexOf('| capability | takes | gives | how |')
    expect(table).toBeGreaterThan(0)
    expect(prompt.indexOf('- **compose-layout**: ')).toBeGreaterThan(table)
  })

  it('offers reading a style on every turn, not only after a skill loads', () => {
    const names = getCoreToolsForUser({ userEmail: 'local' }).map(t => t.function.name)
    expect(names).toEqual(expect.arrayContaining(['read_style', 'list_styles', 'execute_canvas_program']))
  })

  it('keeps only the rows a profile can run (Em Policy P5)', () => {
    expect(capabilitiesFor(null)).toBe(CAPABILITY_MAP)
    const lean = capabilitiesFor(['change_board', 'glance', 'web_search', 'capture_page', 'create_canvas_image', 'load_skill'])
    expect(lean.map(c => c.id)).toEqual(['picture', 'look', 'web-search', 'page-capture', 'notes'])
    expect(lean.find(c => c.id === 'notes').use).toBe('`change_board`')
    const skills = capabilitiesFor(['change_board', 'glance', 'load_skill'], { skillTools: true })
    expect(skills.map(c => c.id)).toEqual(['read-style', 'styled-pages', 'live-layout', 'template-page', 'diagram', 'look', 'research-document', 'notes'])
  })
})
