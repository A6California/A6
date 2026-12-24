import { describe, expect, it } from 'vitest'
import { buildEmPrompt, readEmPromptFile, readEmpoweredPromptFile } from '../server/agent-v2/prompt/emPrompt.js'
import { CORE_TOOLS, getCoreToolsForUser } from '../server/agent-v2/tools/index.js'
import { resolveIdentityCapabilityAccess } from '../server/agent-v2/access/capabilityPolicy.js'
import { parseGridRef } from '../src/lib/grid-ref.js'
import {
  appendTrace,
  describeBoardAction,
  describeThinkingTrace,
} from '../src/services/museBoardAction.js'

describe('Em opinions on v2', () => {
  // The local opinions (shape routing, grid, canvas_bash, plan, memory) live in the prompt files now.
  const PROMPTS = { skills: buildEmPrompt(), empowered: buildEmPrompt({ text: readEmpoweredPromptFile() }) }

  it('ships one Em prompt without a TP/CA split', () => {
    for (const [id, prompt] of Object.entries(PROMPTS)) {
      expect(prompt, id).toMatch(/You are Em, A6's thinking partner/)
      expect(prompt, id).not.toMatch(/\bMuse\b/)
      expect(prompt, id).not.toMatch(/Thought Partner|Canvas Agent/)
      expect(prompt, id).not.toMatch(/verify_visual/)
      expect(prompt, id).toContain('manage_task')
    }
    expect(PROMPTS.skills).toMatch(/12 × 12 grid of 480px cells/)
    expect(PROMPTS.skills).toMatch(/gridRef/)
    expect(PROMPTS.empowered).toMatch(/12 by 12 grid of 480px cells/)
  })

  it('keeps hosted companion tools off for the local user', () => {
    const names = CORE_TOOLS.map((tool) => tool.function.name)
    expect(names).toContain('observe_canvas')
    expect(names).not.toContain('verify_visual')
    expect(names).not.toContain('canvas_bash')
    const access = resolveIdentityCapabilityAccess({ userEmail: 'local', userId: 'local' })
    const visible = getCoreToolsForUser({ userEmail: 'local', capabilityAccess: access })
      .map((tool) => tool.function.name)
    expect(visible).not.toContain('file_linear_issue')
    expect(visible).not.toContain('query_pathways')
  })

  it('says where memory really lives and how to see or delete it', () => {
    const memory = readEmPromptFile()
    expect(memory).toContain("A6's daily and weekly notes live in the vault's memory folder until deleted")
    expect(memory).toContain('`a6 memory` in Terminal')
    // There is no Settings → Memory page in A6 local (src/settings/registry.js).
    expect(memory).not.toMatch(/Settings → Memory/)
  })

  it('shares the 12×12 grid language', () => {
    expect(parseGridRef('E-6')?.address).toBe('E-6')
    expect(parseGridRef('M-1')).toBeNull()
  })

  it('names board actions so the sidebar is not chat-only', () => {
    expect(describeBoardAction({
      actionType: 'create_shape',
      params: { type: 'note', gridRef: 'E-6' },
    })).toBe('Placing note at E-6')
    expect(describeBoardAction({ actionType: 'observe_canvas' })).toBe('Reading the board')
    expect(describeBoardAction({ actionType: 'manipulate' })).toBe('Updating the board')
    expect(describeBoardAction({ actionType: 'unknown_tool_xyz' })).toBe('Working on the board')
    expect(describeBoardAction({ actionType: 'unknown_tool_xyz' })).not.toContain('unknown_tool_xyz')
  })

  it('keeps thinking traces human and drops engineer telemetry', () => {
    expect(describeThinkingTrace({ text: 'Scanning the canvas.' })).toBe('Scanning the canvas.')
    expect(describeThinkingTrace({ text: 'Using manipulate.' })).toBe('Updating the board')
    expect(describeThinkingTrace({ text: 'Intent: mutation' })).toBe('')
    expect(appendTrace(['Looking at an image'], 'Looking at an image')).toEqual(['Looking at an image'])
    expect(appendTrace(['Looking at an image'], 'Editing a shape on the board'))
      .toEqual(['Looking at an image', 'Editing a shape on the board'])
  })
})
