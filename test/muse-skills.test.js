import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { discoverMarkdownSkills } from '../server/agent-v2/skills/index.js'
import { rmTempRoot, tempCtx } from './helpers.js'

async function readSse(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  return text
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => {
      try { return JSON.parse(line.slice(6)) } catch { return { raw: line } }
    })
}

/** Start a local runtime whose model records every round it is asked for. */
async function startRecordingRuntime(clean, reply = 'Which items should I arrange?', { emProfile = null, env = {} } = {}) {
  const t = await tempCtx({ emProfile })
  Object.assign(t.env, env)
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
  const rounds = []
  const started = await startServer(t.vault, {
    ...t.ctx,
    skipVite: true,
    port: 0,
    jevFetch: async () => { throw new Error('offline') },
    llm: async ({ messages, tools, toolChoice }) => {
      rounds.push({
        messages: JSON.parse(JSON.stringify(messages)),
        toolNames: (tools || []).map((tool) => tool.function.name),
        toolChoice,
      })
      return typeof reply === 'function' ? reply(rounds.length) : { content: reply, toolCalls: [] }
    },
  })
  clean.push(() => started.close())
  return { port: started.port, rounds }
}

function forcedLoad(messages) {
  const call = messages
    .flatMap((message) => message.toolCalls || [])
    .find((toolCall) => toolCall.id === 'forced_load_skill_1')
  if (!call) return null
  const result = messages.find((message) => message.role === 'tool' && message.toolCallId === call.id)
  return {
    args: JSON.parse(call.function.arguments),
    result: result ? JSON.parse(result.content) : null,
  }
}

describe('local Em skills', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  it('offers the skill tools that work locally, including vault-backed image creation', async () => {
    const { port, rounds } = await startRecordingRuntime(clean, 'Hello.')
    await readSse(port, { userMessage: 'hi', surfaceId: 'home', canvasContext: { shapes: [] } })

    const { toolNames, messages } = rounds[0]
    expect(toolNames).toContain('load_skill')
    expect(toolNames).toContain('create_canvas_image')
    // The prompt lists the skills, so skills Em needs no list_skills tool.
    expect(toolNames).not.toContain('list_skills')

    // Every markdown skill the prompt lists is one load_skill can load,
    // image-generation included now that its tool runs locally.
    const prompt = messages[0].content
    const listed = discoverMarkdownSkills().filter((skill) => prompt.includes(`- **${skill.id}**: `))
    expect(listed.length).toBeGreaterThan(5)
    expect(listed.map((skill) => skill.id)).toContain('image-generation')
    expect(listed.map((skill) => skill.id)).toContain('research-report')
  })

  it('preloads a clearly matching built-in skill before the first model round', async () => {
    const { port, rounds } = await startRecordingRuntime(clean)
    const events = await readSse(port, {
      userMessage: 'Lay this out as a magazine-style three-column page',
      surfaceId: 'home',
      canvasContext: { shapes: [] },
    })

    expect(rounds.length).toBeGreaterThan(0)
    const loaded = forcedLoad(rounds[0].messages)
    expect(loaded?.args).toEqual({ skill_id: 'compose-layout' })
    expect(loaded.result.error).toBeUndefined()
    expect(loaded.result.instructions).toMatch(/# Compose layout/)
    expect(events.some((event) => event.type === 'tool_invoked' && event.name === 'load_skill' && event.success)).toBe(true)
    expect(events.find((event) => event.type === 'done')?.toolsUsed).toContain('load_skill')
  })

  it('preloads a user skill sent with the request', async () => {
    const { port, rounds } = await startRecordingRuntime(clean)
    await readSse(port, {
      userMessage: 'Run a weekly retro for this board',
      surfaceId: 'home',
      canvasContext: { shapes: [] },
      customSkills: [{
        name: 'weekly-retro',
        description: 'Triggers: weekly retro, retro this week',
        body: 'Ask what went well first.',
        enabled: true,
      }],
    })

    const loaded = forcedLoad(rounds[0].messages)
    expect(loaded?.args).toEqual({ skill_id: 'weekly-retro' })
    expect(loaded.result.instructions).toBe('Ask what went well first.')
    expect(rounds[0].messages[0].content).toContain('- **weekly-retro**: ')
  })

  it('does not preload a skill for small talk', async () => {
    const { port, rounds } = await startRecordingRuntime(clean, 'Hello.')
    const events = await readSse(port, { userMessage: 'hi', surfaceId: 'home', canvasContext: { shapes: [] } })

    for (const round of rounds) expect(forcedLoad(round.messages)).toBeNull()
    expect(events.some((event) => event.type === 'tool_invoked' && event.name === 'load_skill')).toBe(false)
  })

  it('refuses to load the hidden image-generation skill', async () => {
    const { executeSkillTool } = await import('../server/agent-v2/skills/index.js')
    const { resolveIdentityCapabilityAccess } = await import('../server/agent-v2/access/capabilityPolicy.js')
    const capabilityAccess = resolveIdentityCapabilityAccess({ userEmail: 'local', userId: 'local' })
    const result = await executeSkillTool(
      { name: 'load_skill', arguments: { skill_id: 'image-generation' } },
      { capabilityAccess, userSkills: [] },
    )
    expect(result.code).toBe('IMAGE_GENERATION_UNAVAILABLE')
  })

  it('offers background research and Editions now that the local runner exists', async () => {
    // Em reaches the research and Editions tools by loading their skill.
    const loads = ['deep-research', 'research-report', 'editions']
    const { port, rounds } = await startRecordingRuntime(clean, (n) => (n <= loads.length
      ? { content: '', toolCalls: [{ id: `load-${n}`, name: 'load_skill', arguments: { skill_id: loads[n - 1] } }] }
      : { content: 'Hello.', toolCalls: [] }), { emProfile: 'skills', env: { A6_EDITIONS: '1' } })
    // Pinned to the skills control: the schedules line checked below is in its prompt file (em-prompt.md).
    await readSse(port, { userMessage: 'hi', surfaceId: 'home', canvasContext: { shapes: [] } })

    expect(rounds[0].toolNames).toContain('web_search')
    expect(rounds[0].toolNames).toContain('manage_task')
    const last = rounds.at(-1).toolNames
    for (const name of ['enqueue_research_report_job', 'search_and_create_document', 'recall_research', 'editions']) {
      expect(last).toContain(name)
    }
    // Editions replace the legacy form recipes: their tools are not offered.
    for (const name of ['recipes', 'enable_recipe', 'draft_recipe', 'approve_recipe']) {
      expect(last).not.toContain(name)
    }

    const prompt = rounds[0].messages[0].content
    for (const id of ['deep-research', 'research-report', 'editions']) {
      expect(prompt).toContain(`- **${id}**: `)
    }
    for (const id of ['morning-briefing', 'recipe-authoring']) {
      expect(prompt).not.toContain(`- **${id}**: `)
    }
    expect(prompt).toContain('Schedules run only while A6 is open')
  })

  it('keeps background jobs on by default for hosts that have a runner', async () => {
    const { resolveIdentityCapabilityAccess, CAPABILITY } = await import('../server/agent-v2/access/capabilityPolicy.js')
    const { getCoreToolsForUser } = await import('../server/agent-v2/tools/index.js')
    const access = resolveIdentityCapabilityAccess({ userEmail: 'someone@example.com', userId: 'u1' })
    expect(access[CAPABILITY.BACKGROUND_JOBS]).toBe(true)
    const names = getCoreToolsForUser({ userEmail: 'someone@example.com', capabilityAccess: access }).map((t) => t.function.name)
    expect(names).toContain('enqueue_research_report_job')
  })
})
