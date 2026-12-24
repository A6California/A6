import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { rmTempRoot, tempCtx } from './helpers.js'

async function readSse(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return (await res.text())
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => { try { return JSON.parse(line.slice(6)) } catch { return { raw: line } } })
}

/**
 * A model that loads one skill, then calls one tool the skill declares, then stops.
 * Records the tool names offered each round and the answer to that call.
 */
async function startScriptedRuntime(clean, { skillId, call }) {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
  const rounds = []
  const started = await startServer(t.vault, {
    ...t.ctx,
    skipVite: true,
    port: 0,
    jevFetch: async () => { throw new Error('offline') },
    llm: async ({ messages, tools }) => {
      rounds.push({ messages: JSON.parse(JSON.stringify(messages)), toolNames: (tools || []).map((tool) => tool.function.name) })
      if (rounds.length === 1) return { content: '', toolCalls: [{ id: 'load-1', name: 'load_skill', arguments: { skill_id: skillId } }] }
      if (rounds.length === 2) return { content: '', toolCalls: [{ id: 'use-1', name: call, arguments: {} }] }
      return { content: 'Done.', toolCalls: [] }
    },
  })
  clean.push(() => started.close())
  return { port: started.port, rounds }
}

const answerTo = (rounds, id) => {
  const message = rounds.at(-1).messages.find((m) => m.role === 'tool' && m.toolCallId === id)
  return message ? JSON.parse(message.content) : null
}

describe('a skill declares its own tools', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  const run = async (emProfile, skillId, call) => {
    const { port, rounds } = await startScriptedRuntime(clean, { skillId, call })
    await readSse(port, { userMessage: 'hello there', surfaceId: 'home', canvasContext: { shapes: [] }, emProfile })
    return rounds
  }

  it('skills profile: a tool named in the SKILL.md frontmatter is offered after load and runs', async () => {
    const rounds = await run('skills', 'compose-layout', 'execute_canvas_program')
    expect(rounds[0].toolNames).not.toContain('execute_canvas_program')
    expect(rounds[1].toolNames).toContain('execute_canvas_program')
    expect(answerTo(rounds, 'use-1')?.code).not.toBe('tool_not_offered')
  })

  it('skills profile: a tool from the SKILL.md ```tools block is offered after load and runs', async () => {
    const rounds = await run('skills', 'read-style', 'read_style')
    expect(rounds[0].toolNames).not.toContain('read_style')
    expect(rounds[1].toolNames).toContain('read_style')
    expect(answerTo(rounds, 'use-1')?.code).not.toBe('tool_not_offered')
  })

  it.each([
    ['mind-maps', 'read_map'],
    ['mind-maps', 'mind_map'],
    ['research-report', 'search_and_create_document'],
    ['deep-research', 'enqueue_research_report_job'],
  ])('skills profile: %s brings %s for the turn', async (skillId, call) => {
    const rounds = await run('skills', skillId, call)
    expect(rounds[0].toolNames).not.toContain(call)
    expect(rounds[1].toolNames).toContain(call)
    expect(answerTo(rounds, 'use-1')?.code).not.toBe('tool_not_offered')
  })

  it('skills profile: a tool the skill does not bring is still refused', async () => {
    const rounds = await run('skills', 'read-style', 'create_shape')
    expect(rounds[1].toolNames).not.toContain('create_shape')
    expect(answerTo(rounds, 'use-1')?.code).toBe('tool_not_offered')
  })
})
