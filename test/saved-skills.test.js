import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { memoryExport, memoryLs, memoryRm } from '../src/commands/memory.js'
import { vaultPaths } from '../src/lib/paths.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import {
  buildSavedSkillRecord,
  mergeUserSkills,
  normalizeSavedSkill,
  readSavedSkills,
} from '../src/runtime/saved-skills.js'
import { startServer } from '../src/runtime/serve.js'
import { streamEm } from '../src/services/museLocalClient.js'
import { executeSkillTool, getSkillDirectoryPrompt } from '../server/agent-v2/skills/index.js'
import { buildUserRoutingSkills } from '../server/agent-v2/skills/skillMatch.js'
import { readJsonl } from '../src/vault/memory.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const STANDUP = {
  name: 'standup',
  description: 'Makes a standup board. Use when the user says "standup".',
  instructions: '## Standup\nMake three notes: Yesterday, Today, Blockers.',
}

async function writeSkills(vault, rows) {
  await writeFile(vaultPaths(vault).skills, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
}

async function readSse(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return (await res.text())
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => { try { return JSON.parse(line.slice(6)) } catch { return {} } })
}

function forcedLoad(messages) {
  const call = messages
    .flatMap((message) => message.toolCalls || [])
    .find((toolCall) => toolCall.id === 'forced_load_skill_1')
  if (!call) return null
  const result = messages.find((message) => message.role === 'tool' && message.toolCallId === call.id)
  return { args: JSON.parse(call.function.arguments), result: result ? JSON.parse(result.content) : null }
}

async function startRuntime(clean, llm) {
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
    llm: async (args) => {
      rounds.push({
        messages: JSON.parse(JSON.stringify(args.messages)),
        toolNames: (args.tools || []).map((tool) => tool.function.name),
      })
      return llm ? llm(args, rounds.length) : { content: 'Done.', toolCalls: [] }
    },
  })
  clean.push(() => started.close())
  return { t, port: started.port, rounds }
}

describe('saved skill records', () => {
  it('turns an old record (instructions, no enabled) into a loadable skill', async () => {
    const skill = normalizeSavedSkill({
      id: 'skill-1', name: 'Weekly Retro', description: 'Retro', instructions: 'Ask what went well.',
      createdAt: '2026-09-01T00:00:00Z',
    })
    expect(skill).toEqual({
      id: 'skill-1', name: 'weekly-retro', description: 'Retro', body: 'Ask what went well.', tools: null, enabled: true,
    })
    const prompt = getSkillDirectoryPrompt({ userSkills: [skill] })
    expect(prompt).toContain('(`weekly-retro`)')
    await expect(Promise.resolve(executeSkillTool({ name: 'load_skill', arguments: { skill_id: 'weekly-retro' } }, { userSkills: [skill] })))
      .resolves.toMatchObject({ instructions: 'Ask what went well.' })
  })

  it('keeps enabled:false, caps sizes, and drops records with no name or body', () => {
    expect(normalizeSavedSkill({ name: 'x', body: 'y', enabled: false }).enabled).toBe(false)
    const big = normalizeSavedSkill({ name: 'big', description: 'd'.repeat(900), body: 'b'.repeat(20000) })
    expect(big.description).toHaveLength(500)
    expect(big.body).toHaveLength(16000)
    expect(normalizeSavedSkill({ name: '', body: 'y' })).toBeNull()
    expect(normalizeSavedSkill({ name: 'x', instructions: '  ' })).toBeNull()
    expect(normalizeSavedSkill({ name: 'bad/name', body: 'y' })).toBeNull()
    expect(normalizeSavedSkill(null)).toBeNull()
  })

  it('merges with the first list winning by id and by name', () => {
    const merged = mergeUserSkills(
      [{ id: 'a', name: 'standup', body: 'vault' }],
      [{ id: 'a', name: 'other', body: 'client' }, { id: 'b', name: 'standup', body: 'client' }, { id: 'c', name: 'extra', body: 'c' }],
    )
    expect(merged.map((s) => [s.id, s.body])).toEqual([['a', 'vault'], ['c', 'c']])
  })

  it('validates new records and refuses a built-in id', async () => {
    const t = await tempCtx()
    try {
      await initVault(t.vault, t.ctx)
      expect(await buildSavedSkillRecord(t.vault, { ...STANDUP, name: 'staging-tray' }))
        .toMatchObject({ error: expect.stringMatching(/reserved for the built-in "staging-tray"/) })
      expect((await buildSavedSkillRecord(t.vault, { ...STANDUP, instructions: '' })).error).toMatch(/Instructions/)
      const built = await buildSavedSkillRecord(t.vault, { ...STANDUP, name: 'Daily Standup' })
      expect(built.record).toMatchObject({ name: 'daily-standup', body: STANDUP.instructions, enabled: true })
      expect(built.record.instructions).toBeUndefined()
      await writeSkills(t.vault, [built.record])
      expect((await buildSavedSkillRecord(t.vault, { ...STANDUP, name: 'daily standup' })).error).toMatch(/already exists/)
    } finally {
      await rmTempRoot(t.root)
    }
  })
})

describe('local Em reads saved skills from the vault', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  it('lists a vault skill in Em\'s prompt, loads its body, and preloads it on a matching request', async () => {
    const { t, port, rounds } = await startRuntime(clean)
    await writeSkills(t.vault, [
      { id: 'skill-old', name: 'standup', description: STANDUP.description, instructions: STANDUP.instructions },
      { id: 'skill-off', name: 'quiet-skill', description: 'Never shown', body: 'Hidden.', enabled: false },
      { id: 'skill-clash', name: 'staging-tray', description: 'Clash', body: 'Mine.' },
    ])

    await readSse(port, { userMessage: 'standup', surfaceId: 'home', canvasContext: { shapes: [] } })

    const prompt = rounds[0].messages[0].content
    expect(prompt).toContain('- **standup**: ')
    expect(prompt).not.toContain('quiet-skill')
    expect(prompt).not.toContain('Mine.')
    const loaded = forcedLoad(rounds[0].messages)
    expect(loaded?.args).toEqual({ skill_id: 'standup' })
    expect(loaded.result.instructions).toBe(STANDUP.instructions)
    expect(loaded.result.note).toMatch(/User-authored/)
  })

  it('lets load_skill fetch a vault skill and refuses a disabled one', async () => {
    let round = 0
    const { t, port, rounds } = await startRuntime(clean, () => {
      round += 1
      if (round === 1) {
        return { content: '', toolCalls: [
          { id: 'l1', name: 'load_skill', arguments: { skill_id: 'team-check-in' } },
          { id: 'l2', name: 'load_skill', arguments: { skill_id: 'quiet-skill' } },
        ] }
      }
      return { content: 'Done.', toolCalls: [] }
    })
    await writeSkills(t.vault, [
      { id: 's1', name: 'team-check-in', description: 'Check-in', instructions: 'Ask how everyone is.' },
      { id: 's2', name: 'quiet-skill', description: 'Off', body: 'Hidden.', enabled: false },
    ])
    await readSse(port, { userMessage: 'hello there', surfaceId: 'home', canvasContext: { shapes: [] } })

    const tools = rounds[1].messages.filter((m) => m.role === 'tool')
    expect(JSON.parse(tools.find((m) => m.toolCallId === 'l1').content).instructions).toBe('Ask how everyone is.')
    expect(JSON.parse(tools.find((m) => m.toolCallId === 'l2').content).error).toMatch(/Unknown skill/)
  })

  it('the vault copy wins over a stale copy sent with the request', async () => {
    const { t, port, rounds } = await startRuntime(clean)
    await writeSkills(t.vault, [{ id: 's1', ...STANDUP }])
    await readSse(port, {
      userMessage: 'standup',
      surfaceId: 'home',
      canvasContext: { shapes: [] },
      customSkills: [{ id: 's1', name: 'standup', description: STANDUP.description, body: 'Stale.', enabled: true }],
    })
    expect(forcedLoad(rounds[0].messages).result.instructions).toBe(STANDUP.instructions)
  })

  it('refuses to save a skill that reuses a built-in id', async () => {
    const { t, port } = await startRuntime(clean)
    const res = await fetch(`http://127.0.0.1:${port}/api/memory`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'skills', record: { ...STANDUP, name: 'staging-tray' } }),
    })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/reserved/)
    expect(await readSavedSkills(t.vault)).toEqual([])
  })

  it('save_custom_skill in one turn → writes skills/<slug>.md, next turn loads it; legacy memory ls/rm/export still work', async () => {
    let turn = 0
    let saveSent = false
    const { t, port, rounds } = await startRuntime(clean, () => {
      if (turn === 1 && !saveSent) {
        saveSent = true
        return { content: '', toolCalls: [{ id: 'save-1', name: 'save_custom_skill', arguments: STANDUP }] }
      }
      return { content: 'Done.', toolCalls: [] }
    })

    // Drive the real app client: relative fetches go to the test runtime.
    const realFetch = globalThis.fetch
    globalThis.fetch = (url, init) => realFetch(
      typeof url === 'string' && url.startsWith('/') ? `http://127.0.0.1:${port}${url}` : url,
      init,
    )
    const events = []
    const editor = { store: { getState: () => ({ shapes: {}, selectedIds: [] }) } }
    try {
      turn = 1
      await streamEm({ message: 'Save this as a skill for my standups', surfaceId: 'home', editor, onEvent: (e) => events.push(e) })
      turn = 2
      const before = rounds.length
      await streamEm({ message: 'standup', surfaceId: 'home', editor })

      const saved = events.find((e) => e.type === 'tool_invoked' && e.name === 'save_custom_skill')
      expect(saved?.success).toBe(true)
      const md = await readFile(join(vaultPaths(t.vault).skillsDir, 'standup.md'), 'utf8')
      expect(md).toContain('name: standup')
      expect(md).toContain(STANDUP.instructions)

      const next = rounds[before]
      expect(next.messages[0].content).toContain('- **standup**: ')
      expect(forcedLoad(next.messages)?.result.instructions).toBe(STANDUP.instructions)
    } finally {
      globalThis.fetch = realFetch
    }

    // Legacy memory/skills.jsonl ls/rm/export continue working independently.
    await writeSkills(t.vault, [{ id: 'legacy-1', name: 'legacy-skill', description: 'Legacy', body: 'Old body.' }])
    const listed = await memoryLs(t.vault, 'skills', t.ctx)
    expect(listed).toHaveLength(1)
    expect((await memoryExport(t.vault)).skills[0].name).toBe('legacy-skill')
    expect(await memoryRm(t.vault, listed[0].id, t.ctx)).toBe(1)
    expect((await readSavedSkills(t.vault)).map((s) => s.name)).toEqual(['standup'])
  })
})
