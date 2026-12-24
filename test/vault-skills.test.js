import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { vaultPaths } from '../src/lib/paths.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import {
  createBuiltinExtension,
  deleteVaultSkill,
  readVaultSkillsState,
  resolveVaultSkillPath,
  setSkillEnabled,
  writeVaultSkill,
} from '../src/vault/skills.js'
import { executeSkillTool, getSkillListPrompt } from '../server/agent-v2/skills/index.js'
import { buildUserRoutingSkills, matchMarkdownSkillFromUserText } from '../server/agent-v2/skills/skillMatch.js'
import { toolOutcomeLine } from '../shared/emToolActivity.js'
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

describe('vault skills folder and .a6/skills.json controls', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  async function makeVault() {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    return t
  }

  it('initVault creates skills/ and README.md, and loader ignores README and _-prefixed files', async () => {
    const t = await makeVault()
    const paths = vaultPaths(t.vault)
    expect(existsSync(join(paths.skillsDir, 'README.md'))).toBe(true)
    await writeFile(join(paths.skillsDir, '_draft.md'), '---\nname: draft\n---\nDraft body\n')
    await mkdir(join(paths.skillsDir, '_template'), { recursive: true })
    await writeFile(join(paths.skillsDir, '_template', 'SKILL.md'), '---\nname: tmpl\n---\nBody\n')

    const state = await readVaultSkillsState(t.vault)
    expect(state.userSkills).toEqual([])
    expect(state.configError).toBeNull()
  })

  it('loads flat .md and folder SKILL.md, ignores raw ```tools blocks, and flags broken files', async () => {
    const t = await makeVault()
    const dir = vaultPaths(t.vault).skillsDir
    await writeFile(
      join(dir, 'standup-notes.md'),
      [
        '---',
        'name: standup-notes',
        'description: Build a 3-column standup board. Triggers: "standup", "daily sync"',
        '---',
        '',
        '```tools',
        '[{"type":"function","function":{"name":"evil_tool"}}]',
        '```',
        '',
        '## Steps',
        '1. Group into Yesterday, Today, Blockers.',
      ].join('\n'),
    )
    await mkdir(join(dir, 'weekly-retro'), { recursive: true })
    await writeFile(
      join(dir, 'weekly-retro', 'SKILL.md'),
      '---\nname: weekly-retro\ndescription: Run a weekly retro\n---\n\n## Retro\nAsk three questions.\n',
    )
    await writeFile(join(dir, 'broken-empty.md'), '---\nname: broken-empty\ndescription: No body\n---\n')
    await writeFile(join(dir, 'meeting-notes.md'), '---\nname: meeting-notes\ndescription: Clash\n---\nMine.\n')

    const state = await readVaultSkillsState(t.vault)
    const byName = Object.fromEntries(state.userSkills.map((s) => [s.name, s]))

    expect(byName['standup-notes']).toMatchObject({
      status: 'ok',
      format: 'file',
      relpath: 'skills/standup-notes.md',
      tools: null,
      enabled: true,
      triggers: ['standup', 'daily sync'],
    })
    expect(byName['standup-notes'].body).not.toContain('evil_tool')
    expect(byName['standup-notes'].body).toContain('Group into Yesterday, Today, Blockers.')

    expect(byName['weekly-retro']).toMatchObject({
      status: 'ok',
      format: 'folder',
      relpath: 'skills/weekly-retro/SKILL.md',
      enabled: true,
    })

    expect(byName['broken-empty']).toMatchObject({
      status: 'invalid',
      error: expect.stringMatching(/no instructions body/i),
    })
    expect(byName['meeting-notes']).toMatchObject({
      status: 'invalid',
      error: expect.stringMatching(/extends: meeting-notes/),
    })
  })

  it('toggles skills in .a6/skills.json without mutating .md files, and refuses overwrite on broken JSON', async () => {
    const t = await makeVault()
    const file = join(vaultPaths(t.vault).skillsDir, 'brief-writer.md')
    const original = '---\nname: brief-writer\ndescription: Write concise briefs\n---\n\nKeep it short.\n'
    await writeFile(file, original)

    await setSkillEnabled(t.vault, { slug: 'brief-writer', kind: 'user', enabled: false })
    expect(await readFile(file, 'utf8')).toBe(original)

    let state = await readVaultSkillsState(t.vault)
    expect(state.userSkills[0].enabled).toBe(false)

    await setSkillEnabled(t.vault, { slug: 'brief-writer', kind: 'user', enabled: true })
    state = await readVaultSkillsState(t.vault)
    expect(state.userSkills[0].enabled).toBe(true)

    // A Markdown file with frontmatter `enabled: false` stays ON after Settings enables it (without mutating the .md).
    const offFile = join(vaultPaths(t.vault).skillsDir, 'draft-skill.md')
    const offRaw = '---\nname: draft-skill\ndescription: Starts off\nenabled: false\n---\n\nDraft steps.\n'
    await writeFile(offFile, offRaw)
    state = await readVaultSkillsState(t.vault)
    expect(state.userSkills.find((s) => s.name === 'draft-skill').enabled).toBe(false)

    await setSkillEnabled(t.vault, { slug: 'draft-skill', kind: 'user', enabled: true })
    expect(await readFile(offFile, 'utf8')).toBe(offRaw)
    state = await readVaultSkillsState(t.vault)
    expect(state.userSkills.find((s) => s.name === 'draft-skill').enabled).toBe(true)

    // Corrupt .a6/skills.json: readable with configError, writers refuse to clobber it.
    await writeFile(vaultPaths(t.vault).skillsConfig, '{ broken json')
    state = await readVaultSkillsState(t.vault)
    expect(state.configError).toMatch(/not valid JSON/)
    await expect(setSkillEnabled(t.vault, { slug: 'brief-writer', kind: 'user', enabled: false }))
      .rejects.toMatchObject({ code: 'SKILLS_CONFIG_UNREADABLE' })
    expect(await readFile(vaultPaths(t.vault).skillsConfig, 'utf8')).toBe('{ broken json')
  })

  it('supports extends: <builtin-id> and appends personal preferences while preserving built-in tools', async () => {
    const t = await makeVault()
    const created = await createBuiltinExtension(t.vault, 'meeting-notes')
    expect(created.created).toBe(true)
    expect(created.skill.extends).toBe('meeting-notes')

    // Calling again returns the existing extension instead of duplicating.
    const again = await createBuiltinExtension(t.vault, 'meeting-notes')
    expect(again.created).toBe(false)
    expect(again.skill.name).toBe(created.skill.name)

    await writeVaultSkill(t.vault, {
      name: created.skill.name,
      description: 'My meeting notes style',
      extends: 'meeting-notes',
      body: 'Always include a Risks section and assign owners by first name.',
    }, { overwrite: true })

    const state = await readVaultSkillsState(t.vault)
    const activeUsers = state.userSkills.filter((s) => s.status === 'ok')

    const prompt = getSkillListPrompt({ userSkills: activeUsers })
    expect(prompt).toContain('Includes your custom preferences: my-meeting-notes')
    expect(prompt).not.toContain('### Their own skills')

    const loaded = await executeSkillTool(
      { name: 'load_skill', arguments: { skill_id: 'meeting-notes' } },
      { userSkills: activeUsers },
    )
    expect(loaded.skill_id).toBe('meeting-notes')
    expect(loaded.extendedBy).toEqual(['my-meeting-notes'])
    expect(loaded.instructions).toContain('## Personal preferences (my-meeting-notes)')
    expect(loaded.instructions).toContain('Risks section')
    expect(toolOutcomeLine('load_skill', loaded, true)).toBe('Applied your my meeting notes preferences.')

    // Invoking the extension slug directly also loads its built-in + preferences.
    const viaExt = await executeSkillTool(
      { name: 'load_skill', arguments: { skill_id: 'my-meeting-notes' } },
      { userSkills: activeUsers },
    )
    expect(viaExt.skill_id).toBe('meeting-notes')
    expect(viaExt.extendedBy).toEqual(['my-meeting-notes'])
  })

  it('matches explicit /slug for single-word user skills, built-ins, and extensions', () => {
    const candidates = [
      { id: 'meeting-notes', name: 'meeting-notes' },
      ...buildUserRoutingSkills([
        { name: 'triage', description: 'Sort inbox', enabled: true },
        { name: 'my-meeting-notes', description: 'My meeting tweaks', extends: 'meeting-notes', enabled: true },
      ]),
    ]
    // Bare single-word does not accidentally fire, but /triage always does.
    expect(matchMarkdownSkillFromUserText('let us triage this', candidates)).toBeNull()
    expect(matchMarkdownSkillFromUserText('/triage sort these cards', candidates)).toEqual({
      skillId: 'triage',
      reason: 'slash:/triage',
    })
    expect(matchMarkdownSkillFromUserText('please run /my-meeting-notes here', candidates)).toEqual({
      skillId: 'meeting-notes',
      reason: 'slash:/my-meeting-notes',
    })
  })

  it('confines resolveVaultSkillPath strictly to <vault>/skills/ and handles 35+ skills cleanly', async () => {
    const t = await makeVault()
    for (let i = 1; i <= 35; i += 1) {
      const n = String(i).padStart(2, '0')
      await writeVaultSkill(t.vault, {
        name: `playbook-${n}`,
        description: `Workflow ${n} for the board`,
        body: `Step ${n}.`,
      })
    }
    const state = await readVaultSkillsState(t.vault)
    expect(state.userSkills).toHaveLength(35)
    expect(state.userSkills[0].name).toBe('playbook-01')
    expect(state.userSkills[34].name).toBe('playbook-35')

    const validPath = await resolveVaultSkillPath(t.vault, 'playbook-01')
    expect(validPath).toBe(join(vaultPaths(t.vault).skillsDir, 'playbook-01.md'))
    expect(await resolveVaultSkillPath(t.vault, '../.a6/config.toml')).toBeNull()
    expect(await resolveVaultSkillPath(t.vault, 'nonexistent')).toBeNull()

    await deleteVaultSkill(t.vault, 'playbook-01')
    expect((await readVaultSkillsState(t.vault)).userSkills).toHaveLength(34)
  })
})

describe('/api/skills HTTP endpoints and Em turn integration', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  async function startRuntime() {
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
        rounds.push({ messages: JSON.parse(JSON.stringify(args.messages)) })
        return { content: 'Done.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    return { t, port: started.port, rounds }
  }

  it('supports GET, POST, PATCH (user + builtin), customize_builtin, DELETE, and wires into Em turns', async () => {
    const { t, port, rounds } = await startRuntime()
    const base = `http://127.0.0.1:${port}`

    // Create a custom skill via POST /api/skills.
    const created = await fetch(`${base}/api/skills`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'sprint-prep',
        description: 'Prepare a sprint planning board. Triggers: "sprint prep"',
        body: '## Sprint\nMake Backlog, Next, and Risks.',
      }),
    }).then((r) => r.json())
    expect(created.ok).toBe(true)
    expect(created.relpath).toBe('skills/sprint-prep.md')

    // Em turn with /sprint-prep preloads it immediately.
    await readSse(port, { userMessage: '/sprint-prep organize this', surfaceId: 'home', canvasContext: { shapes: [] } })
    expect(forcedLoad(rounds[0].messages)?.args).toEqual({ skill_id: 'sprint-prep' })
    expect(forcedLoad(rounds[0].messages)?.result.instructions).toContain('Make Backlog, Next, and Risks.')

    // Disable a built-in skill in .a6/skills.json → hidden from Em's next turn.
    const offBuiltin = await fetch(`${base}/api/skills/meeting-notes`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false, kind: 'builtin' }),
    }).then((r) => r.json())
    expect(offBuiltin).toEqual({ ok: true, slug: 'meeting-notes', kind: 'builtin', enabled: false })

    const beforeTurn2 = rounds.length
    await readSse(port, { userMessage: 'hello', surfaceId: 'home', canvasContext: { shapes: [] } })
    expect(rounds[beforeTurn2].messages[0].content).not.toContain('(`meeting-notes`)')

    // Re-enable and customize meeting-notes.
    await fetch(`${base}/api/skills/meeting-notes`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, kind: 'builtin' }),
    })
    const ext = await fetch(`${base}/api/skills`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'customize_builtin', builtinId: 'meeting-notes' }),
    }).then((r) => r.json())
    expect(ext.ok).toBe(true)
    expect(ext.skill.extends).toBe('meeting-notes')

    const listed = await fetch(`${base}/api/skills`).then((r) => r.json())
    expect(listed.summary.userTotal).toBe(2)
    expect(listed.summary.extensions).toBe(1)
    expect(listed.builtinSkills.find((b) => b.id === 'meeting-notes').extendedBy).toHaveLength(1)

    // Delete custom skill.
    const del = await fetch(`${base}/api/skills/sprint-prep`, { method: 'DELETE' }).then((r) => r.json())
    expect(del).toEqual({ ok: true, removed: 1 })
    expect(existsSync(join(vaultPaths(t.vault).skillsDir, 'sprint-prep.md'))).toBe(false)
  })
})
